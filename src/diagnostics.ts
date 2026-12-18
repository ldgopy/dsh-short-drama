import { readFileSync } from "node:fs";
import { resourcePath, selectedResources, verified } from "./resources.ts";
import { requireMedia, requireNative } from "./runtime.ts";

// 在独立运行器中检查轻量环境，无需打开制作库或访问视频服务。
export async function diagnose() {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const issues: string[] = [];
  for (const check of [requireMedia, requireNative]) {
    try {
      check();
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }
  }
  const missing: string[] = [];
  for (const item of selectedResources("light")) {
    if (!await verified(resourcePath(item.name), item).catch(() => false)) missing.push(item.name);
  }
  if (missing.length) issues.push("轻量资源缺失或损坏，请在插件目录执行 npm run setup");
  return { version, node: process.versions.node, localReady: !issues.length, missing, issues, submitted: false };
}
