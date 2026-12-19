import { checklist } from "./preflight.ts";
import { selectStories } from "./revision.ts";
import { hash } from "./content.ts";
import { parameters } from "./h3.ts";
import { cached, orderFor, prepareShot } from "./shoot.ts";
import { lockPlan, playback, readPlan, writePlan, type Progress, type Series } from "./plans.ts";
import { prepareCasting, selectedCasting } from "./casting.ts";
import { prepareResources } from "./setup.ts";
import { closeVisionModels } from "./visionModels.ts";
import { enqueue, getJob, kick, replaceLost, resume, status, waitForStatus } from "./jobs.ts";
import { episode } from "./spec.ts";
import type { Request, Story } from "./contract.ts";
import { assemble, capture, evaluate, previousFrame } from "./edit.ts";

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

async function makeEpisode(id: string, series: Series, story: Story, allowed: Set<string>) {
  const p: Progress = series.episodes[story.number] ??= { takes: [], attempts: [], videoRequests: { queued: 0, reused: 0 } };
  if (p.video && p.exportJob && status(p.exportJob).video) return;
  const refs = new Map(series.refs);
  const order = p.order ??= orderFor(series.script, story, refs, p);
  const prefix = "第" + story.number + "集";
  const name = "drama" + id + "Ep" + story.number;
  while (p.takes.length < story.shots.length) {
    const index = order[p.takes.length];
    const scene = story.shots[index];
    const anchor = scene.followPrevious ? await previousFrame(p.takes[order.indexOf(index - 1)]) : undefined;
    const needsPortrait = scene.people.length === 1 && series.script.episodes.some((e) =>
      e.shots.some((s, i) => (e.number > story.number || (e.number === story.number && order.indexOf(i) > p.takes.length)) &&
        s.people.includes(scene.people[0])));
    while (p.attempts.length <= series.script.retakes && p.attempts.every((a) => a.retake ?? a.cost > 0)) {
      series.phase = prefix + " " + (index + 1) + "/" + story.shots.length + " 镜 第" + (p.attempts.length + 1) + "次";
      if (!p.current) {
        const shot = prepareShot(id, series, story, index, p.attempts.length, refs, anchor);
        const reuseOnly = !allowed.has(hash(parameters(shot)));
        if (reuseOnly && !cached(shot)) {
          series.phase = "新参考待确认";
          return { planId: id, phase: series.phase, episode: story.number, shot: index + 1 };
        }
        const job = await enqueue(episode.parse({ name, shots: [shot], mode: "review" }), { reuseOnly });
        p.current = job.jobId;
        if (p.videoRequests) p.videoRequests[job.queued ? "queued" : "reused"]++;
      }
      writePlan(id, series);
      await wait(p.current, series.phase);
      const reviewed = await evaluate(p.current, scene, refs, needsPortrait);
      if (reviewed.problems.length) console.error(series.phase + " " + reviewed.problems.join("，"));
      p.attempts.push(reviewed);
      delete p.current;
      writePlan(id, series);
    }
    const best = p.attempts.find((a) => a.retake === false) ?? p.attempts.reduce((a, b) => a.cost <= b.cost ? a : b);
    if (scene.followPrevious && !anchor) best.problems.push("上镜末尾没有干净参考帧，请复核接戏");
    if (p.attempts.length > 1) best.edits.push("比较" + p.attempts.length + "次拍摄，选用任务" + best.jobId);
    await capture(scene, best, refs, series.script);
    series.refs = [...refs];
    p.takes.push(best);
    p.attempts = [];
    writePlan(id, series);
  }
  series.phase = prefix + " 字幕、混音与合成";
  const takes = playback(p).map((entry) => entry.take);
  p.exportJob ??= (await enqueue(await assemble(name, series.script, story, takes), { reuseOnly: true })).jobId;
  writePlan(id, series);
  const result = await wait(p.exportJob, series.phase);
  const info = result.exportInfo;
  if (!result.video || !info?.decoded) throw Error(prefix + " 导出未通过解码验收");
  p.video = result.video;
  p.duration = info.duration;
  p.review = takes.flatMap((take, i) => take.problems.map((s) => (i + 1) + "镜 " + s));
  for (const issue of info.visualCheck.issues) {
    const range = issue.until > issue.at ? issue.at + "–" + issue.until : issue.at;
    p.review.push(range + "秒 " + issue.reason);
  }
  if (info.visualCheck.truncated) p.review.push("画面告警超过 40 组，请查看各镜原始质检记录");
  for (const issue of info.speechCheck.issues) p.review.push(issue.at + "秒 请复听对白");
  writePlan(id, series);
  console.error(prefix + " 已导出 " + p.video + "，待复核 " + p.review.length + " 处");
}

export async function start(input: Request) {
  const id = input.planId;
  const guard = lockPlan(id);
  if (!guard) throw Error("同一计划正在制作，请用 dramaStatus 查询进度");
  try {
    const series = readPlan(id);
    const { allowed, report } = await checklist(series, input);
    if (!input.confirmation || input.confirmation !== report.confirmation)
      throw Error("拍摄清单已失效或未确认，请重新调用 dramaPreflight 后确认");
    const selected = selectStories(series.script, input.episodes);
    const casting = selectedCasting(series, selected);
    const recoverable = input.stage === "casting" ? casting : [...casting, ...selected.map((s) => series.episodes[s.number])];
    if ((input.attach || input.replaceLost) && (input.approveCasting || input.redoCasting))
      throw Error("恢复任务和定妆确认或重拍必须分开进行");
    await prepareResources(series.script.quality);
    if (input.replaceLost) {
      if (input.attach) throw Error("补录任务号和重新生成不能同时使用");
      const { jobId, remoteId } = input.replaceLost;
      const progress = recoverable.find((p) => p?.current === jobId);
      if (!progress) throw Error("只能重新生成本次选中集里已丢失的当前任务");
      if (await replaceLost(jobId, remoteId) && progress.videoRequests) {
        progress.videoRequests.queued++;
        progress.videoRequests.replacements = (progress.videoRequests.replacements ?? 0) + 1;
        writePlan(id, series);
      }
    }
    if (input.attach) {
      const jobId = input.attach.jobId;
      if (!recoverable.some((p) => p?.current === jobId)) throw Error("只能补录本次选中集的当前任务");
      resume(jobId, { shot: getJob(jobId).plan.shots[0].id, remoteId: input.attach.remoteId });
    }
    delete series.error;
    try {
      const preview = await prepareCasting(id, series, casting, input, wait, allowed);
      if (preview) return preview;
      for (const story of selected) {
        const paused = await makeEpisode(id, series, story, allowed);
        if (paused) return paused;
      }
      series.phase = "所选集已导出";
    } catch (err) {
      series.error = String(err).slice(0, 1000);
      series.phase = "待恢复";
      throw err;
    } finally {
      writePlan(id, series);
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
    await closeVisionModels();
  }
}
