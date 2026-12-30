import type { z } from "zod";
import { cachedVision, captionPolicy, compare, readReviews, restoreCaptions, type DialogueReport } from "./dialogue.ts";
import { getJob } from "./jobStore.ts";
import { cachedProbe, type Media } from "./media.ts";
import { draft, episode, unique, type Span } from "./spec.ts";
import { layout } from "./timeline.ts";

// 只排除与可信对白分开的连续额外语音。保留未识别的单字、疑似错词和纯动作镜头。
function ranges(speech: DialogueReport["speech"], duration: number, skip: boolean) {
  const keep: Span[] = [];
  let start = 0;
  if (skip && speech.some((s) => s.caption)) {
    for (let i = 0; i < speech.length; i++) {
      if (!speech[i].extra) continue;
      const first = i;
      while (speech[i + 1]?.extra) i++;
      const left = speech[first - 1],
        right = speech[i + 1];
      const end = Math.floor((speech[first].start - 0.12) * 24) / 24;
      const next = Math.ceil((speech[i].end + 0.12) * 24) / 24;
      if ((left && end < left.end + 0.04) || (right && next > right.start - 0.04)) continue;
      if (left) keep.push([start, end]);
      start = right ? next : duration;
    }
  }
  if (duration - start >= 1 / 24) keep.push([start, duration]);
  return keep;
}

function timedCaptions(s: DialogueReport["speech"][number], start: number, duration: number) {
  const chars = [...s.caption!];
  const times = s.words?.length === chars.length ? s.words : undefined;
  const first = times?.[0]?.start ?? s.start;
  const tail = times?.at(-1);
  const last = tail?.end != null && tail.end > tail.start ? tail.end : s.end;
  const begin = Math.max(start, last > first ? first : s.start);
  const end = Math.min(start + duration, last > first ? last : s.end);
  if (end <= begin) return [];
  const offsets = [0];
  let cursor = 0;
  while (chars.length - cursor > 13) {
    const left = chars.length - cursor;
    const target = cursor + Math.ceil(left / Math.ceil(left / 13));
    const choices = s.breaks.filter((i) => i >= cursor + 4 && i <= cursor + 13 && chars.length - i >= 3);
    cursor = choices.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0] ?? target;
    offsets.push(cursor);
  }
  offsets.push(chars.length);
  const boundaries = offsets.map((n, i) => !i ? begin : n === chars.length ? end : times?.[n]?.start ?? begin);
  const valid = boundaries.every((t, i) => !i || t - boundaries[i - 1] >= 0.04);
  const at = (i: number) => +((valid ? boundaries[i] : begin + (end - begin) * offsets[i] / chars.length) - start).toFixed(4);
  return offsets.slice(1).map((n, i) => ({
    start: at(i), end: at(i + 1), text: chars.slice(offsets[i], n).join(""),
  }));
}

export async function draftEpisode(input: z.infer<typeof draft>, approvedMute = new Map<number, Span[]>()) {
  const shots = [],
    timeline = [],
    notes = [];
  const media = new Map<string, Media>();
  for (const source of input.sources) {
    const { dir, plan, tasks } = getJob(source.jobId);
    const reviews = new Map(readReviews(dir)?.map((r) => [r.id, r]));
    for (const id of source.shots ?? plan.shots.map((s) => s.id)) {
      const index = plan.shots.findIndex((s) => s.id === id);
      const report = reviews.get(id);
      if (!report || tasks[index]?.state !== "ready") throw Error(source.jobId + " 镜头不存在或质检尚未完成 " + id);
      if (shots.length >= 200) throw Error("粗剪最多使用 200 个镜头");
      const shot = plan.shots[index];
      const info = await cachedProbe(tasks[index].file);
      media.set(id, info);
      shots.push({
        id,
        from: { jobId: source.jobId, shot: id },
        dialogue: shot.dialogue,
        quality: shot.quality,
        anchor: shot.anchor,
        speakers: shot.speakers,
        faceRefs: shot.faceRefs,
        costumes: shot.costumes,
        portrait: shot.portrait,
        prompt: shot.prompt,
        people: shot.people,
        props: shot.props,
      });
      const { speech, flags, unmatched, autoMute } = compare(shot, report.speech);
      const missing = speech.filter((part) => !part.caption);
      restoreCaptions(shot, speech);
      const restored = missing.filter((part) => part.caption).length;
      const frames = report.frames.some((f) => f.text.some((line) => line.topRatio == null))
        ? (cachedVision(tasks[index].file, shot)?.frames ?? report.frames)
        : report.frames;
      const { crop, embedded } = captionPolicy(frames, speech, info);
      const kept = ranges(speech, info.duration, input.skipExtras === true);
      // 新选片直接用质检确认过的静音范围（包括空列表）。沿用旧版镜头才保留其原剪辑策略。
      const mute = approvedMute.get(source.jobId) ?? (
        input.skipExtras === "mute"
          ? speech
              .filter((s) => !s.mixed && (s.extra || autoMute.some(([start]) => start === s.start)))
              .filter((s) => s.start < info.duration)
              .map((s): Span => [s.start, Math.min(s.end, info.duration)])
          : undefined);
      for (const [start, end] of kept) {
        const duration = Math.round((end - start) * 24) / 24;
        const subtitles = speech.flatMap((s) => {
          if (!s.caption || s.caption.length > 500 || s.start < start || s.start >= end) return [];
          if (embedded.has(s)) return [];
          const parts = timedCaptions(s, start, duration);
          if (input.cropText && crop) return parts;
          // OCR 只覆盖下半屏。避免在模型自带的文字上再次压字，保留原画供复核。
          const occupied = frames.filter((f) => f.at >= s.start - 0.35 && f.at <= s.end + 0.35)
            .flatMap((f) => f.text.map((line) => line.topRatio));
          const free = (y: number) => occupied.every((top) => top > y / 1280 + 0.035 || top + 0.10 < y / 1280 - 0.035);
          if (free(1010)) return parts;
          const centerY = [1130, 850, 730].find(free);
          return parts.map((part) => ({ ...part, centerY }));
        });
        timeline.push({ shot: id, start, end, crop: input.cropText ? crop : undefined, subtitles, mute });
      }
      const review = speech
        .filter((s) => !s.caption)
        .map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
          skipped: !kept.some(([a, b]) => s.end > a && s.start < b),
          suspected: s.suspected,
          mixed: s.mixed,
          muted: mute?.some(([start]) => start === s.start),
          extra: s.extra,
        }));
      if (flags.length || report.flags.length || review.length || unmatched.length || crop || restored)
        notes.push({ id, flags: [...new Set([...report.flags, ...flags])], crop, review, unmatched, restored });
    }
  }
  unique(shots, (s) => s.id);
  const submission = { name: input.name, shots, timeline };
  const timing = layout(episode.parse(submission), media);
  return {
    duration: timing.duration,
    subtitles: timing.subtitles.length,
    notes,
    submission: { ...submission, reuseOnly: true },
  };
}
