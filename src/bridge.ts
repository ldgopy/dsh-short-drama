import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Action } from "./contract.ts";
import type { Video } from "./video.ts";

export type Handle = { append(text: string): void; updateProgress(text: string): void };

const runner = fileURLToPath(new URL("./runner.js", import.meta.url));

export function invoke(action: Action, input: object, video: Video | undefined, signal: AbortSignal, job?: Handle) {
  signal.throwIfAborted();
  // Desktop 宿主已在 Electron 的 Node 模式下运行。沿用同一可执行文件，避免依赖桌面启动时的 PATH。
  const executable = process.env.DRAMA_NODE || process.execPath;
  const child = spawn(executable, ["--disable-warning=ExperimentalWarning", runner, action], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), windowsHide: true, stdio: "pipe", signal,
    env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env,
  });
  return new Promise<string>((resolve, reject) => {
    let output = "";
    let error = "";
    child.once("error", (err) => { error = "无法启动短剧运行器，请检查 DRAMA_NODE 和 Node.js 版本。" + err.message; });
    child.stdin.on("error", (err) => { error ||= err.message; });
    child.stdout.setEncoding("utf8").on("data", (s: string) => { output += s; });
    child.stderr.setEncoding("utf8").on("data", (s: string) => {
      error = (error + s).slice(-1600);
      if (job) {
        job.updateProgress(s.trim().slice(-220));
        job.append(s);
      }
    });
    child.once("close", (code) => {
      if (signal.aborted) return reject(signal.reason);
      if (code !== 0 || !output.trim()) return reject(Error(error.trim() || "短剧制作进程未返回结果"));
      resolve(output.trim());
    });
    child.stdin.end(JSON.stringify({ input, video }));
  });
}
