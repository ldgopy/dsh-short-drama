import { readPlan, lockPlan, playback } from "./plans.ts";
import { dirname } from "node:path";
import { status } from "./jobs.ts";
import { outputPaths } from "./edit.ts";
import { asset } from "./media.ts";
import { canApprove } from "./casting.ts";
import { fileLink } from "./preview.ts";
import { screening, publish } from "./dailies.ts";
import type { Reference } from "./story.ts";

function preview(ref?: Reference) {
  if (!ref) return;
  const file = (id?: string, type = "image") => {
    if (!id) return;
    try { return asset(id, type).file; } catch { return null; }
  };
  return {
    picture: file(ref.picture), voice: file(ref.voice, "audio"),
    angles: Object.fromEntries(Object.entries(ref.angles ?? {}).map(([key, id]) => [key, file(id)])),
    outfits: ref.outfits?.map((o) => ({ ...o, image: file(o.image) })),
  };
}

function progress(jobId: number | undefined, active: boolean) {
  if (!jobId) return {};
  const live = status(jobId);
  const current = live.shots[0];
  const lost = !active && live.state === "failed" && current?.state === "failed" &&
    current.remoteState === "not_found" && current.remoteId;
  return {
    current: { jobId, timing:live.timing, phase: live.detail, shot: current?.state, percent: current?.progress,
      remoteState: current?.remoteState, checkedAt: current?.checkedAt, retryAt: current?.retryAt, error: current?.error },
    replaceLost: lost ? { jobId, remoteId: lost } : undefined,
  };
}

export function summary(id: string) {
  const check = lockPlan(id);
  try {
    return describe(id, !check);
  } finally {
    check?.close();
  }
}

function describe(id: string, active: boolean) {
  const series = readPlan(id);
  return {
    planId: id, title: series.script.title, videoProvider: series.script.videoProvider, videoModel: series.script.videoModel,
    quality: series.script.quality ?? "light", retakes: series.script.retakes, active, phase: series.phase, error: series.error,
    revision: series.revision,
    references: Object.fromEntries(series.refs),
    objects: series.script.objects.map(({ name, look }) => ({ name, look, ...preview(new Map(series.refs).get(name)) })),
    cast: series.script.cast.flatMap((person, i) => {
      const ref = series.refs.find(([who]) => who === person.name)?.[1];
      return ref?.picture || ref?.voice ? [{ who: person.name, actorId: id + "_" + (i + 1), ...preview(ref) }] : [];
    }),
    casting: { mode: series.script.casting ?? "auto", gallery: series.gallery,
      galleryLink: series.gallery && fileLink("打开定妆预览", series.gallery), items: series.casting?.map((c) => ({
      who: c.who, studio: c.studio, revision: c.revision, approved: !!c.approved,
      previewId: c.previewId, canApprove: !c.approved && canApprove(c), problems: c.problems,
      preview: preview(c.candidate), video: c.jobId && status(c.jobId).shots[0]?.file,
      videoRequests: c.videoRequests, ...progress(c.current, active),
    })) ?? [] },
    episodes: series.script.episodes.map((story) => {
      const p = series.episodes[story.number];
      const entry = p?.current ?? p?.exportJob;
      const ordered = p && playback(p);
      const finished = p?.exportJob && p.video ? status(p.exportJob, true) : undefined;
      const video = finished?.video;
      const view = screening(id, series, story, active, video ? finished?.exportInfo : undefined);
      let state = "未制作";
      if (p) state = active ? "制作中" : "待恢复";
      if (video) state = view.priorityShots.length ? "粗剪已导出，仍有质检问题" : p.review?.length ? "已导出，待复核" : "已导出";
      return {
        number: story.number, title: story.title, state, shots: story.shots.length, completed: p?.takes.length ?? 0,
        ...publish(view, story, !active), shotReviews: view.shotReviews.map(s=>{
          const t=s.performance?.timing;
          if(!t)return s;
          return {...s,performance:{...s.performance,timing:{...t,matches:t.matches.length}}};
        }),
        videoRequests: p?.videoRequests, exportSeconds:finished?.timing?.exportSeconds,
        pendingJobs: p?.pendingJobs,
        takes: ordered?.map(({ index, take }) => ({ shot: index + 1, jobId: take.jobId })),
        shootOrder: p?.order?.map((i) => i + 1),
        ...progress(p?.video ? undefined : entry, active),
        video, seconds: p?.duration, ...(p?.exportJob && video ? outputPaths(dirname(video)) : {}),
        edits: ordered?.flatMap(({ take, index }) => take.edits.map((s) => (index + 1) + "镜 " + s)),
        review: p?.review,
        voiceChecks: ordered?.flatMap(({ take, index }) => (take.voiceChecks ?? []).map((s) => ({ shot: index + 1, ...s }))),
        listenAt: view.listenAt,
      };
    }),
  };
}
