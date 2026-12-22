import { statSync } from "node:fs";
import { data, db } from "./storage.ts";
import { cachedProbe, ffmpeg, probe } from "./media.ts";
import { motionFilter, motionScan } from "./motion.ts";
import type { Span } from "./spec.ts";

export const meterFilter = "ebur128=peak=true:framelog=verbose";
export async function measure(args: string[], dir = data, onOutput?: (chunk: string) => void) {
  // 与解码、响度测量共用一次扫描。长片开头的静音记录可能已滚出 stderr 尾部。
  const silence: Span[] = [];
  let log = "", pending = "";
  await ffmpeg(["-loglevel", "info", "-nostats", ...args, "-f", "null", "-"], dir, 3600000, onOutput, (chunk) => {
    log = (log + chunk).slice(-3000);
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      const match = line.match(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/);
      if (match) silence.push([Math.max(0, +(+match[1] - +match[2]).toFixed(4)), +match[1]]);
    }
  });
  const loudness = log.match(/\bI:\s+(-?[\d.]+) LUFS/);
  const peak = log.match(/\bPeak:\s+(-?[\d.]+) dBFS/);
  return { silence, loudnessLufs: loudness ? Number(loudness[1]) : null, truePeakDbfs: peak ? Number(peak[1]) : null };
}

export async function verify(file: string, segments?: Parameters<typeof motionScan>[0], expected?: number) {
  const info = expected == null ? await cachedProbe(file) : await probe(file);
  const skew = info.audioDuration == null ? null : +(info.audioDuration - info.duration).toFixed(4);
  if (!info.width || !info.duration) throw Error("视频缺少画面或有效时长");
  if (
    expected !== undefined &&
    (info.width !== 720 ||
      info.height !== 1280 ||
      !info.audio ||
      (info.frameCount !== undefined && info.frameCount !== Math.round(expected * 24)) ||
      Math.abs(info.duration - expected) > 0.055 ||
      (skew !== null && Math.abs(skew) > 0.08))
  ) {
    throw Error("导出尺寸、帧数、时长或音画长度不符");
  }
  const scan = motionScan(segments);
  const audio = await measure(
    ["-i", file, "-map", "0:v:0", "-map", "0:a:0?", "-vf", motionFilter,
      ...(info.audio ? ["-af", "silencedetect=n=-48dB:d=0.65," + meterFilter] : [])],
    data,
    scan.read,
  );
  const motion = scan.report();
  if (expected !== undefined && (motion.frames !== Math.round(expected * 24) || motion.counts.gap))
    throw Error(
      "导出帧数或 24 帧时间戳异常 " + JSON.stringify(motion.events.find((e) => e.kind === "gap") ?? motion.frames),
    );
  return { ...info, decoded: true, audioDurationDeltaSeconds: skew, ...audio, motion };
}

// 只缓存原片的完整扫描，导出成片仍逐次解码验收。
export async function scanSource(file: string): ReturnType<typeof verify> {
  const { size, mtimeMs } = statSync(file);
  const row = db.prepare("select result from scans where file=? and size=? and mtime=?").get(file, size, mtimeMs);
  if (row) {
    const saved = JSON.parse(String(row.result));
    if (saved.silence) return saved;
  }
  const info = await verify(file);
  db.prepare("insert or replace into scans values (?,?,?,?)").run(file, size, mtimeMs, JSON.stringify(info));
  return info;
}
