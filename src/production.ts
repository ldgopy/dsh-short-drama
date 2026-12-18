import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { data, db, hash } from "./media.ts";
import { host, parameters } from "./h3.ts";
import { requireModels } from "./resources.ts";
import { enqueue, getJob, kick, replaceLost, resume, status, waitForStatus } from "./jobs.ts";
import { episode, type Episode } from "./spec.ts";
import { plan, type Request, type Script, type Story } from "./contract.ts";
import { makeShot, validate, type Reference } from "./story.ts";
import { assemble, capture, evaluate, outputPaths, previousFrame, speechNotes, type Take } from "./edit.ts";

type Progress = {
  takes: Take[];
  attempts: Take[];
  videoRequests?: { queued: number; reused: number; replacements?: number };
  current?: number;
  exportJob?: number;
  video?: string;
  duration?: number;
  review?: string[];
};
type Series = {
  script: Script;
  refs: [string, Reference][];
  episodes: Record<string, Progress>;
  phase: string;
  error?: string;
};
db.exec("create table if not exists dramaPlans (id text primary key, state text not null)");

function read(id: string): Series {
  const row = db.prepare("select state from dramaPlans where id=?").get(id);
  if (!row) throw Error("当前视频服务下找不到计划 " + id + "，请检查计划号和视频服务配置");
  const series: Series = JSON.parse(String(row.state));
  series.script = plan.parse(series.script);
  return series;
}
function write(id: string, series: Series) {
  db.prepare("update dramaPlans set state=? where id=?").run(JSON.stringify(series), id);
}

export function save(script: Script) {
  script.episodes.sort((a, b) => a.number - b.number);
  const notes = validate(script);
  const prior = script.continueFrom ? read(script.continueFrom) : undefined;
  script.quality ??= "light";
  const refs = prior?.refs.filter(([name]) =>
    [script.cast, script.objects].some((list, i) => list.some((r) => r.name === name) &&
      [prior.script.cast, prior.script.objects][i].some((r) => r.name === name))) ?? [];
  const planId = (script.backend === "cloud" ? "c" : "l") + hash([script, refs, process.env.DRAMA_INSTANCE]).slice(0, 24);
  const series: Series = { script, refs, episodes: {}, phase: "已规划" };
  db.prepare("insert or ignore into dramaPlans values (?,?)").run(planId, JSON.stringify(series));
  return {
    planId, title: script.title, backend: script.backend, videoProvider: script.videoProvider, videoModel: script.videoModel,
    quality: script.quality, inherited: refs.map(([name]) => name),
    episodes: script.episodes.map((s) => ({
      number: s.number, title: s.title, shots: s.shots.length,
      secondsBeforeEditing: 2 + s.shots.reduce((sum, shot) => sum + shot.seconds, 0),
      maxVideoRequests: s.shots.length * (1 + script.retakes),
    })),
    notes, submitted: false,
  };
}

// 任务锁由单独的 SQLite 连接持有，退出自动释放，不阻塞渲染进程写入制作库。
function lock(id: string) {
  const file = new DatabaseSync(join(data, id + ".sqlite"));
  try {
    file.exec("begin immediate");
    return file;
  } catch (err) {
    file.close();
    if (!String(err).includes("locked")) throw err;
  }
}

export function summary(id: string) {
  const series = read(id);
  const check = lock(id);
  check?.close();
  const active = !check;
  return {
    planId: id, title: series.script.title, videoProvider: series.script.videoProvider, videoModel: series.script.videoModel,
    quality: series.script.quality ?? "light", active, phase: series.phase, error: series.error,
    references: Object.fromEntries(series.refs),
    episodes: series.script.episodes.map((story) => {
      const p = series.episodes[story.number];
      const entry = p?.current ?? p?.exportJob;
      const live = entry && !p.video ? status(entry) : undefined;
      const current = live?.shots[0];
      const lost = !active && live?.state === "failed" && p?.current && current?.state === "failed" &&
        current.remoteState === "not_found" && current.remoteId;
      const finished = p?.exportJob && p.video ? status(p.exportJob, true) : undefined;
      const video = finished?.video;
      let state = "未制作";
      if (p) state = active ? "制作中" : "待恢复";
      if (video) state = p.review?.length ? "已导出，待复核" : "已导出";
      return {
        number: story.number, title: story.title, state, shots: story.shots.length, completed: p?.takes.length ?? 0,
        videoRequests: p?.videoRequests,
        current: live && { jobId: live.jobId, phase: live.detail, shot: current?.state, percent: current?.progress,
          remoteState: current?.remoteState, checkedAt: current?.checkedAt, retryAt: current?.retryAt, error: current?.error },
        replaceLost: lost ? { jobId: entry, remoteId: lost } : undefined,
        video, seconds: p?.duration, ...(p?.exportJob && video ? outputPaths(getJob(p.exportJob).dir) : {}),
        edits: p?.takes.flatMap((t, i) => t.edits.map((s) => (i + 1) + "镜 " + s)),
        review: p?.review,
        voiceChecks: p?.takes.flatMap((take, i) => (take.voiceChecks ?? []).map((s) => ({ shot: i + 1, ...s }))),
        listenAt: finished?.exportInfo && speechNotes(p.takes, finished.exportInfo.segments),
      };
    }),
  };
}

// 老版用计划号派生随机种子。仅在完整生成请求的哈希命中时沿用，包含原参考素材和补拍序号。
function matchRequest(shot: Episode["shots"][number], number: number, index: number, attempt: number) {
  const request = parameters(shot);
  const find = db.prepare("select 1 from shots where key=?");
  if (find.get(hash([host, request]))) return true;
  for (const { id } of db.prepare("select id from dramaPlans").iterate()) {
    const seed = parseInt(hash([id, number, index, attempt]).slice(0, 7), 16);
    if (!find.get(hash([host, { ...request, seed }]))) continue;
    shot.generate!.seed = seed;
    return true;
  }
  return false;
}

async function wait(jobId: number, label: string) {
  let job = status(jobId);
  if (job.state === "failed" && !job.shots.some((s) => s.state === "unknown")) job = resume(jobId);
  if (job.state === "done" && job.mode === "export" && !job.video) job = resume(jobId);
  let last = "";
  while (job.state === "waiting" || job.state === "processing") {
    const first = job.shots[0];
    const line = label + " · " + (job.detail || first.remoteState || first.state) + " " + first.progress + "%";
    if (line !== last) console.error(line);
    last = line;
    job = await waitForStatus(jobId, false, 20, "progress");
    if (job.state === "waiting" || job.state === "processing") kick();
  }
  if (job.state !== "done") throw Error(label + " 任务 " + jobId + "：" + job.error);
  return job;
}

async function makeEpisode(id: string, series: Series, story: Story) {
  const p: Progress = series.episodes[story.number] ??= { takes: [], attempts: [], videoRequests: { queued: 0, reused: 0 } };
  if (p.video && p.exportJob && status(p.exportJob).video) return;
  const refs = new Map(series.refs);
  const prefix = "第" + story.number + "集";
  const name = "drama" + id + "Ep" + story.number;
  while (p.takes.length < story.shots.length) {
    const index = p.takes.length;
    const scene = story.shots[index];
    const anchor = scene.followPrevious ? await previousFrame(p.takes[index - 1]) : undefined;
    const needsPortrait = scene.people.length === 1 && series.script.episodes.some((e) =>
      e.shots.some((s, i) => (e.number > story.number || (e.number === story.number && i > index)) &&
        s.people.includes(scene.people[0])));
    while (p.attempts.length <= series.script.retakes && p.attempts.every((a) => a.retake ?? a.cost > 0)) {
      series.phase = prefix + " " + (index + 1) + "/" + story.shots.length + " 镜 第" + (p.attempts.length + 1) + "次";
      if (!p.current) {
        const { request: shot, legacyPrompt } = makeShot(series.script, story, index, p.attempts.length, refs, anchor);
        if (!matchRequest(shot, story.number, index, p.attempts.length) && shot.prompt !== legacyPrompt) {
          const prior = { ...shot, prompt: legacyPrompt };
          if (matchRequest(prior, story.number, index, p.attempts.length)) shot.prompt = legacyPrompt;
        }
        const job = await enqueue(episode.parse({ name, shots: [shot], mode: "review" }));
        p.current = job.jobId;
        if (p.videoRequests) p.videoRequests[job.queued ? "queued" : "reused"]++;
      }
      write(id, series);
      await wait(p.current, series.phase);
      const reviewed = await evaluate(p.current, scene, refs, needsPortrait);
      if (reviewed.problems.length) console.error(series.phase + " " + reviewed.problems.join("，"));
      p.attempts.push(reviewed);
      delete p.current;
      write(id, series);
    }
    const best = p.attempts.find((a) => a.retake === false) ?? p.attempts.reduce((a, b) => a.cost <= b.cost ? a : b);
    if (scene.followPrevious && !anchor) best.problems.push("上镜末尾没有干净参考帧，请复核接戏");
    if (p.attempts.length > 1) best.edits.push("比较" + p.attempts.length + "次拍摄，选用任务" + best.jobId);
    await capture(scene, best, refs, series.script.quality);
    series.refs = [...refs];
    p.takes.push(best);
    p.attempts = [];
    write(id, series);
  }
  series.phase = prefix + " 字幕、混音与合成";
  p.exportJob ??= (await enqueue(await assemble(name, series.script, story, p.takes), { reuseOnly: true })).jobId;
  write(id, series);
  const result = await wait(p.exportJob, series.phase);
  const info = result.exportInfo;
  if (!result.video || !info?.decoded) throw Error(prefix + " 导出未通过解码验收");
  p.video = result.video;
  p.duration = info.duration;
  p.review = p.takes.flatMap((take, i) => take.problems.map((s) => (i + 1) + "镜 " + s));
  for (const issue of info.visualCheck.issues) {
    const range = issue.until > issue.at ? issue.at + "–" + issue.until : issue.at;
    p.review.push(range + "秒 " + issue.reason);
  }
  if (info.visualCheck.truncated) p.review.push("画面告警超过 40 组，请查看各镜原始质检记录");
  for (const issue of info.speechCheck.issues) p.review.push(issue.at + "秒 请复听对白");
  write(id, series);
  console.error(prefix + " 已导出 " + p.video + "，待复核 " + p.review.length + " 处");
}

export async function start(input: Request) {
  const id = input.planId;
  read(id);
  const guard = lock(id);
  if (!guard) throw Error("同一计划正在制作，请用 dramaStatus 查询进度");
  try {
    const series = read(id);
    const selected = series.script.episodes.filter((s) => !input.episodes || input.episodes.includes(s.number));
    if (input.episodes && selected.length !== input.episodes.length) throw Error("集号重复或不存在");
    requireModels(series.script.quality);
    if (input.replaceLost) {
      if (input.attach) throw Error("补录任务号和重新生成不能同时使用");
      const { jobId, remoteId } = input.replaceLost;
      const progress = selected.map((s) => series.episodes[s.number]).find((p) => p?.current === jobId);
      if (!progress) throw Error("只能重新生成本次选中集里已丢失的当前任务");
      if (await replaceLost(jobId, remoteId) && progress.videoRequests) {
        progress.videoRequests.queued++;
        progress.videoRequests.replacements = (progress.videoRequests.replacements ?? 0) + 1;
        write(id, series);
      }
    }
    if (input.attach) {
      const jobId = input.attach.jobId;
      if (!selected.some((s) => series.episodes[s.number]?.current === jobId)) throw Error("只能补录本次选中集的当前任务");
      resume(jobId, { shot: getJob(jobId).plan.shots[0].id, remoteId: input.attach.remoteId });
    }
    delete series.error;
    try {
      for (const story of selected) await makeEpisode(id, series, story);
      series.phase = "所选集已导出";
    } catch (err) {
      series.error = String(err).slice(0, 1000);
      series.phase = "待恢复";
      throw err;
    } finally {
      write(id, series);
    }
    return {
      planId: id,
      episodes: selected.map((story) => {
        const result = series.episodes[story.number];
        return { number: story.number, video: result.video, needsReview: result.review?.length };
      }),
    };
  } finally {
    guard.close();
  }
}
