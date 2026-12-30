import { closeLips } from "./performance.ts";
import { checklist } from "./preflight.ts";
import { selectStories } from "./revision.ts";
import { concurrency, independentShots, orderFor } from "./shoot.ts";
import { lockPlan, playback, readPlan, writePlan, type Progress, type Series } from "./plans.ts";
import { prepareCasting, selectedCasting } from "./casting.ts";
import { prepareResources } from "./setup.ts";
import { closeVisionModels } from "./visionModels.ts";
import { findTask, getJob } from "./jobStore.ts";
import { enqueue, kick, replaceLost, resume, status, waitForStatus } from "./jobs.ts";
import { episode } from "./spec.ts";
import type { Request, Story } from "./contract.ts";
import { assemble, capture, evaluate, previousFrame, selectTake } from "./edit.ts";
import { publish, screening } from "./dailies.ts";
import { prepareCutPreview } from "./screening.ts";

async function wait(jobId: number, label: string, refresh?: () => void) {
  let job = status(jobId);
  if (job.state === "failed" && !job.shots.some((s) => s.state === "unknown")) job = resume(jobId);
  if (job.state === "done" && job.mode === "export" && !job.video) job = resume(jobId);
  let last = "";
  while (job.state === "waiting" || job.state === "processing") {
    refresh?.();
    const first = job.shots[0];
    const line = label + " · " + (job.detail || first.remoteState || first.state) + " " + first.progress + "%";
    if (line !== last) console.error(line);
    last = line;
    job = await waitForStatus(jobId, false, refresh ? 3 : 20, "progress");
    if (job.state === "waiting" || job.state === "processing") kick();
  }
  if (job.state !== "done") throw Error(label + " 任务 " + jobId + "：" + job.error);
  // 轮询的精简结果省略时间线。只在导出结束后读取完整的逐镜起点。
  return job.mode === "export" ? status(jobId, true) : job;
}

type Checklist = Awaited<ReturnType<typeof checklist>>;

async function makeEpisode(id: string, series: Series, story: Story, { prepare, report }: Checklist) {
  const p: Progress = series.episodes[story.number] ??= { takes: [], attempts: [], videoRequests: { queued: 0, reused: 0 } };
  if (p.video && p.exportJob && status(p.exportJob).video) return;
  const refs = new Map(series.refs);
  const order = p.order ??= orderFor(series.script, story, refs, p);
  const prefix = "第" + story.number + "集";
  const name = "drama" + id + "Ep" + story.number;
  const limit = report.referencePolicy === "auto" ? concurrency() : 1;
  const refresh = () => publish(screening(id, series, story, true), story);
  const opening = refresh();
  console.error(opening.reviewLink ?? opening.reviewError);
  async function submit(index: number, attempt: number, anchor?: string) {
    const request = prepare(story.number, index, attempt, refs, anchor);
    if (!request) return;
    const job = await enqueue(episode.parse({ name, shots: [request.shot], mode: "review" }), { reuseOnly: request.reuseOnly });
    if (p.videoRequests) p.videoRequests[job.queued ? "queued" : "reused"]++;
    return job.jobId;
  }
  // 提前提交独立镜头的首拍。每个任务号立即落盘，恢复时沿用，质检和选片仍按拍摄顺序推进。
  async function fillQueue() {
    let free = limit - 1 - Object.keys(p.pendingJobs ?? {}).length;
    if (free <= 0) return;
    for (const i of independentShots(story, order, p.takes.length, refs,series.sound?.[story.number])) {
      if (p.pendingJobs?.[i + 1]) continue;
      const jobId = await submit(i, 0);
      if (!jobId) continue;
      (p.pendingJobs ??= {})[i + 1] = jobId;
      writePlan(id, series);
      if (--free === 0) break;
    }
  }
  while (p.takes.length < story.shots.length) {
    const index = order[p.takes.length];
    const scene = story.shots[index];
    const anchor = scene.followPrevious ? await previousFrame(p.takes[order.indexOf(index - 1)],story.shots[index-1],scene) : undefined;
    const needsPortrait = scene.people.length === 1 && series.script.episodes.some((e) =>
      e.shots.some((s, i) => (e.number > story.number || (e.number === story.number && order.indexOf(i) > p.takes.length)) &&
        s.people.includes(scene.people[0])));
    while (p.attempts.length <= series.script.retakes && p.attempts.every((a) => a.retake ?? a.cost > 0)) {
      series.phase = prefix + " " + (index + 1) + "/" + story.shots.length + " 镜 " +
        (p.attempts.length ? "自动补拍第" + p.attempts.length + "次" : "首拍");
      if (!p.current) {
        p.current = p.pendingJobs?.[index + 1] ?? await submit(index, p.attempts.length, anchor);
        if (!p.current) {
          series.phase = report.referencePolicy === "review" ? "新参考待确认" : "预算外请求待确认";
          return { planId: id, phase: series.phase, episode: story.number, shot: index + 1 };
        }
        if (p.pendingJobs) delete p.pendingJobs[index + 1];
      }
      writePlan(id, series);
      await fillQueue();
      // 并行镜头可能先下载完。轮询时只看在途任务，状态未变就不重读整集质检或重建页面。
      const inFlight = { ...p.pendingJobs, [index + 1]: p.current };
      let lastStates = "";
      await wait(p.current, series.phase, () => {
        const states = Object.entries(inFlight).map(([shot, job]) => findTask(job, "shot" + shot)?.state).join(",");
        if (states !== lastStates) refresh();
        lastStates = states;
      });
      refresh();
      const reviewed = await evaluate(p.current, scene, refs, needsPortrait, series.script.quality,series.sound?.[story.number]?.shots[index]);
      if (reviewed.problems.length) console.error(series.phase + " " + reviewed.problems.join("，"));
      p.attempts.push(reviewed);
      delete p.current;
      writePlan(id, series);
      const page = refresh();
      console.error(prefix + "第" + (index + 1) + "镜 · " + (reviewed.retake ? "重点复核" :
        reviewed.problems.length ? "待复核" : "质检通过") + " " + (page.reviewLink ?? page.reviewError));
    }
    const best = selectTake(p.attempts);
    if (scene.followPrevious && !anchor) best.problems.push("上镜末尾没有干净参考帧，请复核接戏");
    if (p.attempts.length > 1) best.edits.push("比较" + p.attempts.length + "次拍摄，选用任务" + best.jobId);
    await capture(scene, best, refs, series.script);
    series.refs = [...refs];
    p.takes.push(best);
    p.attempts = [];
    writePlan(id, series);
    refresh();
  }
  series.phase = prefix + " 字幕、混音与合成";
  const takes = playback(p).map((entry) => entry.take);
  p.exportJob ??= (await enqueue(await assemble(name, series.script, story, takes,series.sound?.[story.number]), { reuseOnly: true })).jobId;
  writePlan(id, series);
  refresh();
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
  for (const issue of info.speechCheck.issues) p.review.push(issue.at + "秒 " + issue.reason);
  writePlan(id, series);
  await prepareCutPreview(result.video);
  publish(screening(id, series, story, false, info), story);
  console.error(prefix + " 已导出 " + p.video + "，待复核 " + p.review.length + " 处");
}

export async function start(input: Request) {
  const id = input.planId;
  const guard = lockPlan(id);
  if (!guard) throw Error("同一计划正在制作，请用 dramaStatus 查询进度");
  try {
    const series = readPlan(id);
    const checked = await checklist(series, input);
    const { allowed, report } = checked;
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
        const paused = await makeEpisode(id, series, story, checked);
        if (paused) return paused;
      }
      series.phase = "所选集已导出";
    } catch (err) {
      series.error = String(err).slice(0, 1000);
      series.phase = "待恢复";
      throw err;
    } finally {
      writePlan(id, series);
      for (const story of selected) {
        const progress = series.episodes[story.number];
        if (progress && !progress.video) publish(screening(id, series, story, false), story);
      }
    }
    return {
      planId: id,
      episodes: selected.map((story) => {
        const result = series.episodes[story.number];
        const view = screening(id, series, story, false, status(result.exportJob!, true).exportInfo);
        return { number: story.number, video: result.video, needsReview: result.review?.length, ...publish(view, story) };
      }),
    };
  } finally {
    guard.close();
    closeLips();
    await closeVisionModels();
  }
}
