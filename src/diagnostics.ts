import { readFileSync,existsSync } from "node:fs";
import { join } from "node:path";
import { resourcePath, selectedResources, verified,lipEnv,lipPython } from "./resources.ts";
import { requireMedia, requireNative } from "./runtime.ts";

// 在独立运行器中检查轻量环境，无需打开制作库或访问视频服务。
export async function diagnose() {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const issues: string[] = [];
  const checks = await Promise.allSettled([requireMedia(), requireNative()]);
  for (const result of checks) {
    if (result.status === "rejected") {
      const error = result.reason;
      issues.push(error instanceof Error ? error.message : String(error));
    }
  }
  const missing: string[] = [];
  for (const item of selectedResources("light")) {
    if (!await verified(resourcePath(item.name), item).catch(() => false)) missing.push(item.name);
  }
  const runtimeReady = issues.length === 0;
  if (missing.length) issues.push("首次制作会自动下载或修复轻量资源，也可以调用 dramaSetup({}) 提前准备");
  return { version, node: process.versions.node, runtimeReady, localReady: !issues.length, missing, issues, submitted: false,
    lipsReady:existsSync(lipPython)&&existsSync(join(lipEnv,"ready")), voiceEngine:process.env.DRAMA_TTS?"adapter":process.platform==="win32"?"Windows":"native" };
}
