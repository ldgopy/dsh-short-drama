import { readPlan, lockPlan } from "./plans.ts";
import { status, getJob } from "./jobs.ts";
import { outputPaths, speechNotes } from "./edit.ts";

export function summary(id: string) {
  const series = readPlan(id);
  const check = lockPlan(id);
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
