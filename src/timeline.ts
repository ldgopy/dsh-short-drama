import { asset, cachedProbe, type Media } from "./media.ts";
import { clips, type Episode, type Span } from "./spec.ts";

// 把原音轨区间投影到段内时钟，供字幕与语音质检共用。删音会前移后续声音，静音不会。
export function audioWindows(c: ReturnType<typeof clips>[number], frames: number, audio?: Media, fixes: Span[] = []) {
  const delay = Math.round(c.delay * 1000) / 1000;
  const start = c.audioStart ?? c.start;
  const length = frames / 24 - delay;
  if (length <= 0 || !c.volume) return [];
  const [a, b] = c.removeAudio ?? [start, start];
  const before = Math.min(length, Math.max(0, a - start));
  const later = Math.max(start, b);
  const end = audio?.audioDuration ?? audio?.duration ?? Infinity;
  let windows = [
    { from: start, to: Math.min(start + before, end), offset: delay - start },
    { from: later, to: Math.min(later + length - before, end), offset: delay + before - later },
  ].filter((w) => w.to > w.from);
  for (const [a, b] of [...c.mute, ...fixes]) {
    windows = windows.flatMap((w) => {
      if (b <= w.from || a >= w.to) return [w];
      const parts = [];
      if (a > w.from) parts.push({ ...w, to: a });
      if (b < w.to) parts.push({ ...w, from: b });
      return parts;
    });
  }
  return windows;
}

export async function metadata(plan: Episode, files: Map<string, string>) {
  const result = new Map<string, Media>();
  const seen = new Map<string, Media>();
  for (const shot of plan.shots) {
    const file = files.get(shot.id);
    if (!file) continue;
    const info = seen.get(file) ?? (shot.asset ? asset(shot.asset, "video") : await cachedProbe(file));
    seen.set(file, info);
    result.set(shot.id, info);
  }
  return result;
}

// 以帧数累计偏移，和 24 fps 的实际拼接共用一份时钟。未知镜头不猜测 H3 实际输出长度。
export function layout(plan: Episode, media: Map<string, Media>, fixes?: Map<string, Span[]>) {
  const timeline = clips(plan).map((c) => ({ ...c }));
  const subtitles = [...plan.subtitles];
  const effects = [...plan.effects];
  const segments = [];
  let cursor: number | null = 0;
  let titleAt = 0;
  const titleFrames = Math.round((plan.title?.duration ?? 0) * 24);
  if (plan.title && (!titleFrames || plan.title.after > timeline.length)) throw Error("片头时长或插入位置无效");
  for (let i = 0; i <= timeline.length; i++) {
    if (plan.title?.after === i && cursor !== null) {
      titleAt = cursor / 24;
      cursor += titleFrames;
    }
    if (i === timeline.length) break;
    const clip = timeline[i];
    const info = media.get(clip.shot);
    const audio = media.get(clip.audioShot ?? clip.shot);
    const label = "第 " + (i + 1) + " 段 " + clip.shot;
    const end = clip.end ?? info?.duration;
    if (info && (clip.start >= info.duration || (end != null && end > info.duration + 0.03)))
      throw Error(label + " 超出画面时长");
    // 相邻两段共用同一个取整后的分界帧。分别取整时长会在切口重复或跳过一帧。
    const startFrame = Math.round(clip.start * 24);
    const endFrame = end == null ? null : Math.round(Math.min(end, info?.duration ?? end) * 24);
    const frames = endFrame === null ? null : endFrame - startFrame;
    if (frames !== null && frames < 1) throw Error(label + " 剪辑时长不足一帧");
    clip.start = startFrame / 24;
    if (endFrame !== null) clip.end = endFrame / 24;
    if (
      clip.fadeOut &&
      (Math.round(clip.fadeOut * 24) < 1 || (frames != null && Math.round(clip.fadeOut * 24) >= frames))
    )
      throw Error(label + " 淡出至少一帧且需短于剪辑段");
    if (info && clip.crop) {
      const [x, y, w, h] = clip.crop;
      if (x + w > info.width || y + h > info.height) throw Error(label + " 裁切越界");
    }
    if (clip.volume && audio?.audio && (clip.audioStart ?? clip.start) >= (audio.audioDuration ?? audio.duration))
      throw Error(label + " 音频起点越界");
    const at: number | null = cursor === null ? null : cursor / 24;
    const windows =
      clip.subtitleTime === "source" && frames !== null
        ? audioWindows(clip, frames, audio, fixes?.get(clip.audioShot ?? clip.shot))
        : [];
    for (const s of clip.subtitles ?? []) {
      const base = at ?? 0;
      if (clip.subtitleTime === "source") {
        if (audio?.audio === false) throw Error(label + " 原片字幕需要对应音轨");
        if (frames === null) throw Error(label + " 原片字幕需要 end 或已知片长");
        for (const { from, to, offset } of windows) {
          const start = Math.max(from, s.start);
          const end = Math.min(to, s.end);
          if (end - start >= 0.01) subtitles.push({ ...s, start: base + offset + start, end: base + offset + end });
        }
        continue;
      }
      if (frames !== null && (s.start >= frames / 24 || s.end > frames / 24 + 0.03)) throw Error(label + " 字幕越界");
      subtitles.push({ ...s, start: s.start + base, end: s.end + base });
    }
    for (const e of clip.effects ?? []) {
      if (frames !== null && e.at >= frames / 24) throw Error(label + " 音效起点越界");
      effects.push({ ...e, at: e.at + (at ?? 0) });
    }
    segments.push({ shot: clip.shot, at, frames, sourceFrame: startFrame });
    cursor = cursor === null || frames === null ? null : cursor + frames;
  }
  if (subtitles.length > 3000 || effects.length > 1000) throw Error("整集最多 3000 条字幕和 1000 个音效");
  const duration = cursor === null ? null : cursor / 24;
  if (duration !== null) {
    if (subtitles.some((s) => s.start >= duration || s.end > duration + 0.03)) throw Error("字幕超出时间线");
    if (effects.some((e) => e.at >= duration)) throw Error("音效超出时间线");
  }
  return { timeline, subtitles, effects, titleAt, titleFrames, duration, segments };
}
