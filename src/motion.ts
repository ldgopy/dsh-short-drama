import type { layout } from "./timeline.ts";

type Segments = ReturnType<typeof layout>["segments"];
type Event = {
  kind: "gap" | "cut" | "still";
  frame: number;
  at: number;
  index?: number;
  shot?: string;
  duration?: number;
  difference?: number;
};

// 复用完整解码，直接读取每帧的显示时间和亮度变化。滤镜前不能加 fps，否则会掩盖丢帧。
export const motionFilter =
  "scale=72:128,format=yuv420p,settb=expr=1/24000,signalstats,metadata=mode=print:key=lavfi.signalstats.YDIF:file=-";

export function motionScan(segments?: Segments) {
  const pts: number[] = [];
  const changes: number[] = [];
  let tail = "";
  function read(chunk: string) {
    const lines = (tail + chunk).split("\n");
    tail = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("frame:")) pts.push(Number(line.match(/\bpts:\s*(-?\d+)/)?.[1]));
      if (line.startsWith("lavfi.signalstats.YDIF=")) changes.push(Number(line.slice(line.indexOf("=") + 1)));
    }
  }

  function report() {
    read("\n");
    if (!pts.length || pts.length !== changes.length || !pts.every(Number.isFinite) || !changes.every(Number.isFinite))
      throw Error("未能完整读取逐帧时间戳和亮度变化");
    const steps = pts
      .slice(1, 241)
      .map((v, i) => v - pts[i])
      .sort((a, b) => a - b);
    const step = segments ? 1000 : steps[Math.floor(steps.length / 2)] || 1000;
    const counts = { gap: 0, cut: 0, still: 0 };
    const events: Event[] = [];
    let index = -1;
    let still = 0;
    let repeats = 0;
    const add = (kind: Event["kind"], frame: number, details: Partial<Event>) => {
      counts[kind]++;
      if (events.length >= 40) return;
      const segment = segments?.[index];
      events.push({
        kind,
        frame,
        at: +((pts[frame] - pts[0]) / 24000).toFixed(4),
        ...(segment ? { index: index + 1, shot: segment.shot } : {}),
        ...details,
      });
    };
    const flush = (end: number) => {
      if (still) {
        const duration = (pts[end - 1] - pts[still - 1]) / 24000;
        if (duration >= 0.5) add("still", still, { duration: +duration.toFixed(4) });
        still = 0;
      }
    };
    for (let i = 0; i < pts.length; i++) {
      const diff = pts[i] - pts[i - 1];
      if (i && (diff <= 0 || Math.abs(diff - step) > (segments ? 1 : Math.abs(step) * 0.1)))
        add("gap", i, { duration: +(diff / 24000).toFixed(5) });
      const next = segments?.[index + 1];
      if (next && i === Math.round(next.at! * 24)) {
        flush(i);
        index++;
        continue;
      }
      if (!i) continue;
      // 剪辑段之间的空白是片头。检查时间戳，但不把标题、预定切点算成卡顿或跳切。
      if (segments) {
        const segment = segments[index];
        if (!segment || i >= Math.round(segment.at! * 24) + segment.frames!) {
          flush(i);
          continue;
        }
      }
      const d = changes[i];
      if (d < 0.011) repeats++;
      if (d < 0.16) still ||= i;
      else flush(i);
      if (d <= 9) continue;
      const near = changes.slice(Math.max(1, i - 5), i + 6).sort((a, b) => a - b);
      if (d > 27 || d > near[Math.floor(near.length / 2)] * 4.5) add("cut", i, { difference: +d.toFixed(2) });
    }
    flush(pts.length);
    return {
      frames: pts.length,
      repeats,
      counts,
      events,
      truncated: counts.gap + counts.cut + counts.still > events.length,
    };
  }
  return { read, report };
}
