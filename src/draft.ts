import type { z } from "zod";
import { cachedVision, captionPolicy, compare, readReviews, type DialogueReport } from "./dialogue.ts";
import { getJob } from "./jobs.ts";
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
  const count = Math.ceil(chars.length / 13);
  const size = Math.ceil(chars.length / count);
  const first = times?.[0]?.start ?? s.start;
  const tail = times?.at(-1);
  const last = tail?.end != null && tail.end > tail.start ? tail.end : s.end;
  const begin = Math.max(start, last > first ? first : s.start);
  const end = Math.min(start + duration, last > first ? last : s.end);
  if (end <= begin) return [];
  const boundaries = [begin];
  for (let i = 1; i < count; i++) boundaries.push(times?.[i * size]?.start ?? begin);
  boundaries.push(end);
  const valid = boundaries.every((t, i) => !i || t - boundaries[i - 1] >= 0.04);
  const at = (i: number) => +((valid ? boundaries[i] : begin + (end - begin) * i / count) - start).toFixed(4);
  return Array.from({ length: count }, (_, i) => ({
    start: at(i), end: at(i + 1), text: chars.slice(i * size, (i + 1) * size).join(""),
  }));
}

export async function draftEpisode(input: z.infer<typeof draft>) {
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
        prompt: shot.prompt,
        people: shot.people,
        props: shot.props,
      });
      const { speech, flags, unmatched, autoMute } = compare(shot, report.speech);
      const frames = report.frames.some((f) => f.text.some((line) => line.topRatio == null))
        ? (cachedVision(tasks[index].file, shot)?.frames ?? report.frames)
        : report.frames;
      const { crop, embedded } = captionPolicy(frames, speech, info);
      const kept = ranges(speech, info.duration, input.skipExtras === true);
      const mute =
        input.skipExtras === "mute"
          ? speech
              .filter((s) => !s.mixed && (s.extra || autoMute.some(([start]) => start === s.start)))
              .filter((s) => s.start < info.duration)
              .map((s): Span => [s.start, Math.min(s.end, info.duration)])
          : undefined;
      for (const [start, end] of kept) {
        const duration = Math.round((end - start) * 24) / 24;
        const subtitles = speech.flatMap((s) => {
          if (!s.caption || s.caption.length > 500 || s.start < start || s.start >= end) return [];
          if (embedded.has(s)) return [];
          return timedCaptions(s, start, duration);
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
      if (flags.length || report.flags.length || review.length || unmatched.length || crop)
        notes.push({ id, flags: [...new Set([...report.flags, ...flags])], crop, review, unmatched });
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
