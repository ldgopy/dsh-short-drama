import { statSync } from "node:fs";
import { cachedProbe, data, db, ffmpeg, probe } from "./media.ts";
import { motionFilter, motionScan } from "./motion.ts";

export const meterFilter = "ebur128=peak=true:framelog=verbose";
export async function measure(args: string[], dir = data, onOutput?: (chunk: string) => void) {
  let log = "";
  await ffmpeg(["-loglevel", "info", "-nostats", ...args, "-f", "null", "-"], dir, 3600000, onOutput, (tail) => {
    log = tail;
  });
  const loudness = log.match(/\bI:\s+(-?[\d.]+) LUFS/);
  const peak = log.match(/\bPeak:\s+(-?[\d.]+) dBFS/);
  return { loudnessLufs: loudness ? Number(loudness[1]) : null, truePeakDbfs: peak ? Number(peak[1]) : null };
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
    ["-i", file, "-map", "0:v:0", "-map", "0:a:0?", "-vf", motionFilter, ...(info.audio ? ["-af", meterFilter] : [])],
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
db.exec("create table if not exists scans(file text primary key, size integer, mtime real, result text)");
export async function scanSource(file: string): ReturnType<typeof verify> {
  const { size, mtimeMs } = statSync(file);
  const row = db.prepare("select result from scans where file=? and size=? and mtime=?").get(file, size, mtimeMs);
  if (row) return JSON.parse(String(row.result));
  const info = await verify(file);
  db.prepare("insert or replace into scans values (?,?,?,?)").run(file, size, mtimeMs, JSON.stringify(info));
  return info;
}
