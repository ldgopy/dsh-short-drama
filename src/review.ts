import { join } from "node:path";
import { statSync } from "node:fs";
import { getJob, mark } from "./jobStore.ts";
import { modelWorker, writeAtomic } from "./media.ts";
import { scanSource } from "./inspect.ts";
import { cachedSpeech, cachedVision, framePath, readReviews, compare, type Segment } from "./dialogue.ts";
import type { Shot } from "./spec.ts";

// 语音与画面仍在不同进程，避免 Windows 混用两套 ONNX DLL。
let speech: ReturnType<typeof modelWorker> | undefined;
export function closeSpeech() {
  speech?.close();
  speech = undefined;
}

async function reviewFrames(file: string, shot: Shot) {
  const saved = cachedVision(file, shot, true);
  if (saved && !saved.frames.some((f) => f.text.some((line) => line.topRatio == null))) return saved;
  const { analyzeFrames } = await import("./vision.ts");
  const vision = await analyzeFrames(file, shot);
  writeAtomic(framePath(file, shot), JSON.stringify(vision));
  return vision;
}

async function reviewSpeech(id: number, index: number, file: string, shot: Shot) {
  const saved = cachedSpeech(file, shot, true);
  if (saved) return saved;
  speech ??= modelWorker(process.execPath, [join(import.meta.dirname, "speech.js")], 1800000);
  try {
    const [lines] = await speech.request<Segment[][]>({ id, indexes: [index] });
    return lines;
  } catch (error) {
    closeSpeech();
    throw error;
  }
}

export async function review(id: number, { tasks, plan, dir }: ReturnType<typeof getJob>) {
  const reportPath = join(dir, "review.json");
  const existing = new Map(readReviews(dir)?.map((r) => [r.id, r]));
  const written = statSync(reportPath, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  for (const [i, task] of tasks.entries()) {
    const shot = plan.shots[i];
    if (task.state !== "ready" || (existing.has(shot.id) && statSync(task.file).mtimeMs <= written)) continue;
    mark(id, "processing", null, "音画质检 " + (i + 1) + "/" + tasks.length);
    const [audio, pictures, scan] = await Promise.allSettled([
      reviewSpeech(id, i, task.file, shot),
      reviewFrames(task.file, shot),
      scanSource(task.file),
    ]);
    if (audio.status === "rejected") throw audio.reason;
    if (pictures.status === "rejected") throw pictures.reason;
    if (scan.status === "rejected") throw scan.reason;
    const dialogue = compare(shot, audio.value);
    const { frames, flags } = pictures.value;
    existing.set(shot.id, { id: shot.id, ...dialogue, frames, flags: [...dialogue.flags, ...flags] });
  }
  const reports = plan.shots.flatMap((s) => existing.get(s.id) ?? []);
  writeAtomic(reportPath, JSON.stringify(reports, null, 2));
  return reports;
}
