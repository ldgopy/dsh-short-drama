import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
function executable(name: "ffmpeg" | "ffprobe", path?: string) {
  if (path) return path;
  const packageName = "@cherrystudio/ffmpeg-" + process.platform + "-" + process.arch;
  try {
    const base = dirname(require.resolve(packageName + "/package.json"));
    const file = process.platform === "win32" ? name + ".exe" : name;
    for (const dir of [base, join(base, "bin")]) {
      const candidate = join(dir, file);
      if (existsSync(candidate)) return candidate;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
  }
  return name;
}

export const ffmpegPath = executable("ffmpeg", process.env.DRAMA_FFMPEG);
export const ffprobePath = executable("ffprobe", process.env.DRAMA_FFPROBE);

export function requireMedia() {
  const options = { windowsHide: true, timeout: 15000, encoding: "utf8" } as const;
  try {
    execFileSync(ffprobePath, ["-version"], options);
    const filters = execFileSync(ffmpegPath, ["-hide_banner", "-filters"], options);
    const encoders = execFileSync(ffmpegPath, ["-hide_banner", "-encoders"], options);
    if (!/\sass\s/.test(filters) || !/\slibx264\s/.test(encoders)) throw Error("需要 ass 和 libx264 支持");
  } catch (error) {
    throw Error("请安装 FFmpeg 和 FFprobe，或指定 DRAMA_FFMPEG、DRAMA_FFPROBE。" + String(error));
  }
}
