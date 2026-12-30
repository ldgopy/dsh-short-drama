import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const execute = promisify(execFile);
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

// 与实际质检一样，语音、视觉分进程加载，避免两套 ONNX 动态库互相干扰。
export async function requireNative() {
  const groups = [["sherpa-onnx-node"], ["sharp", "onnxruntime-node"]];
  await Promise.all(groups.map(async (modules) => {
    try {
      const paths = modules.map((name) => require.resolve(name === "onnxruntime-node" ? "./ort/dist/index.js" : name));
      await execute(process.execPath, ["-e", "for (const name of process.argv.slice(1)) require(name)", ...paths], {
        cwd: join(import.meta.dirname, ".."), windowsHide: true, timeout: 30000,
      });
    } catch {
      throw Error("无法加载 " + modules.join("、") + "，请检查平台兼容性，并通过 Harness 插件管理器重新安装 dsh-short-drama@latest");
    }
  }));
}

export async function requireMedia() {
  const options = { windowsHide: true, timeout: 15000, encoding: "utf8" } as const;
  try {
    const [, { stdout: filters }, { stdout: encoders }] = await Promise.all([
      execute(ffprobePath, ["-version"], options),
      execute(ffmpegPath, ["-hide_banner", "-filters"], options),
      execute(ffmpegPath, ["-hide_banner", "-encoders"], options),
    ]);
    if (!/\sass\s/.test(filters) || !/\slibx264\s/.test(encoders)) throw Error("需要 ass 和 libx264 支持");
  } catch (error) {
    throw Error("请安装 FFmpeg 和 FFprobe，或指定 DRAMA_FFMPEG、DRAMA_FFPROBE。" + String(error));
  }
}
