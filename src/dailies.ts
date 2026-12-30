import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Scene, Story } from "./contract.ts";
import { closeReading } from "./dialogue.ts";
import { source, speechNotes, type Take } from "./edit.ts";
import { findTask } from "./jobStore.ts";
import { playback, type Series } from "./plans.ts";
import { fileLink } from "./preview.ts";
import { writeScreening } from "./screening.ts";
import { db, output } from "./storage.ts";
import { soundLabel } from "./soundtrack.ts";
import { times } from "./times.ts";
import { asset } from "./media.ts";

type Issue = { shot: string; at: number; reason: string };
type ExportInfo = {
  segments: { shot: string; at: number; frames: number; sourceFrame: number }[];
  visualCheck: { issues: Issue[] };
  speechCheck: { issues: Issue[] };
};

// 沿当前分支编号。相同修改重试仍指向同一计划，分支由计划号区分。
function edition(series: Series) {
  const seen = new Set<string>();
  let parent = series.revision?.parent;
  let previousVideo: string | undefined;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const row = db.prepare("select json_extract(state,'$.revision.parent') parent,json_extract(state,?) video from dramaPlans where id=?")
      .get("$.episodes." + series.revision!.episode + ".video", parent);
    if (seen.size === 1 && typeof row?.video === "string" && existsSync(row.video)) previousVideo = row.video;
    parent = typeof row?.parent === "string" ? row.parent : undefined;
  }
  return { version: seen.size + 1, previousVideo };
}

// 旧计划曾把整句近音也算作重拍。只在能核实是纯识别差异时降为复听，不改历史选片和计费记录。
function mayNeedRetake(take: Take, scene: Scene, light: boolean) {
  if (!(take.retake ?? take.cost > 0)) return false;
  if (take.soundRisk != null) return true;
  if (light && take.problems.some((s) => s.startsWith("未对齐台词")) &&
      take.problems.every((s) => /^(未对齐台词|有待听辨|疑似错读|同音字)/.test(s))) {
    try {
      const { speech } = source(take.jobId).report;
      if (!speech.some((s) => s.suspected || s.mixed) &&
          closeReading(scene.lines.map((l) => l.text).join(""), speech.map((s) => s.text).join(""))) return false;
    } catch { /* 缺少旧质检记录时沿用原判断 */ }
  }
  return true;
}

function shotState(take: Take | undefined, priority: boolean, problems: string[], edits: string[], exported: boolean,
  task: string | undefined, ready: boolean, active: boolean) {
  if (take) {
    if (!ready) return "原片缺失";
    if (priority) return "重点复核";
    if (problems.length) return "待复核";
    if (edits.length) return exported ? "已剪修" : "待剪修";
    return "通过";
  }
  if (ready) return active ? "质检中" : "待质检";
  if (!task) return "待拍";
  if (!active || task === "failed" || task === "unknown") return "待恢复";
  return "生成中";
}

export function screening(id: string, series: Series, story: Story, active: boolean, info?: ExportInfo) {
  const p = series.episodes[story.number];
  const video = p?.video && existsSync(p.video) ? p.video : undefined;
  const { version, previousVideo } = edition(series);
  const selected = new Map(p && playback(p).map(({ index, take }) => [index, take]));
  const next = p && (p.order?.[p.takes.length] ?? p.takes.length);
  const alerts = [...info?.visualCheck?.issues ?? [], ...info?.speechCheck?.issues ?? []];
  const shotReviews = story.shots.map((scene, i) => {
    const shot = i + 1;
    const name = "shot" + shot;
    const current = i === next ? p?.current : undefined;
    const prior = i === next ? p?.attempts : undefined;
    const take = selected.get(i) ?? (!current ? prior?.at(-1) : undefined);
    const attempts = take?.attempts ?? prior?.map((a) => ({ jobId: a.jobId, problems: a.problems, selected: false }));
    const jobId = take?.jobId ?? current ?? p?.pendingJobs?.[shot];
    const task = jobId ? findTask(jobId, name) : undefined;
    const track=series.sound?.[story.number]?.shots[i];
    const timing=jobId?times(jobId,task?.key):undefined;
    if(timing && take?.qualitySeconds) timing.reviewSeconds=+((timing.reviewSeconds??0)+take.qualitySeconds).toFixed(2);
    let recording:string|undefined;
    if(track?.speech)try {recording=asset(track.speech,"audio").file;}catch{ /* allow review of archived cuts */ }
    const raw = task?.state === "ready" && existsSync(task.file) ? task.file : undefined;
    const segments = info?.segments?.filter((s) => s.shot === name);
    const warnings = alerts.filter((a) => a.shot === name);
    const problems = [...take?.problems ?? [], ...warnings.map((a) => `粗剪 ${a.at} 秒 · ${a.reason}`)];
    const priority = !!take && (mayNeedRetake(take, scene, series.script.quality !== "high") ||
      warnings.some((w) => /相似度低|混读|读出提示词|剧本外语音|连续静音|旁白未识别到|旁白与原文/.test(w.reason)));
    const edits = take?.edits?.filter((s) => !s.startsWith("比较")) ?? [];
    const state = current && prior?.length && active ? "自动补拍中" :
      shotState(take, priority, problems, edits, !!video, task?.state, !!raw, active);
    return {
      timing, sound:soundLabel(track), performance:take?.performance,recording,
      recordingLink:recording && fileLink("第 "+shot+" 镜录音",recording),
      shot, state, priority, problems, attempts, jobId, video: raw, videoLink: raw && fileLink(`第 ${story.number} 集第 ${shot} 镜原片`, raw),
      at: segments?.length ? +segments[0].at.toFixed(3) : undefined,
      cutSeconds: segments?.length ? +(segments.reduce((n, s) => n + s.frames, 0) / 24).toFixed(2) : undefined,
      appliedEdits: video ? edits : [], plannedEdits: video ? [] : edits,
      ...scene,
      change: series.revision && (series.revision.remake.includes(shot) ? "重拍" :
        series.revision.requested.includes(shot) ? "本地剪辑" : "沿用"),
    };
  });
  return {
    id, episode: story.number, title: series.script.title, chapter: story.title, version, video, previousVideo,
    seconds: video ? p?.duration : undefined, active: active && !video, retakes: series.script.retakes,
    shotReviews, priorityShots: shotReviews.filter((s) => s.priority).map((s) => s.shot),
    listenAt: video && info?.segments ? speechNotes([...selected.values()], info.segments) : undefined,
    reviewPage: join(output, "review-" + id + "-ep" + story.number + ".html"),
  };
}

export type Screening = ReturnType<typeof screening>;

export function publish(view: Screening, story: Story, write = true) {
  const { version, episode, reviewPage, video, previousVideo, priorityShots } = view;
  // 状态查询与拍摄可以并发，只有持有计划锁的一方更新页面。预览磁盘错误不能使拍摄重试。
  let reviewError: string | undefined;
  if (write) {
    try { writeScreening(view, story); }
    catch (err) { reviewError = "逐镜预览写入失败，可用单镜链接查看。" + String(err).slice(0, 200); }
  }
  const ready = !reviewError && existsSync(reviewPage);
  return {
    version, priorityShots, reviewError, reviewPage: ready ? reviewPage : undefined,
    unresolvedShots: video ? priorityShots : undefined,
    reviewLink: ready ? fileLink(`第 ${episode} 集 · V${version} 逐镜预览与质检`, reviewPage) : undefined,
    cutLink: video && fileLink(`第 ${episode} 集 · V${version} 粗剪合集`, video),
    previousCutLink: previousVideo && fileLink(`第 ${episode} 集 · V${version - 1} 上一版`, previousVideo),
  };
}
