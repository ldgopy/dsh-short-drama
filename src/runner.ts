import { plan, produce, setup, status, rehearse, preflight, cleanup } from "./contract.ts";
import { requireMedia, requireNative } from "./runtime.ts";
import type { Video } from "./video.ts";

async function run() {
  // Credentials arrive via stdin. Native dependency checks never need them.
  delete process.env.DRAMA_VIDEO_TOKEN;
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) throw Error("分镜计划超过 8 MiB，请分批规划");
    chunks.push(chunk);
  }
  const { input, video }: { input: unknown; video?: Video } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const action = process.argv[2];
  const planId = action === "dramaStatus" ? status.parse(input).planId : undefined;
  if (action === "dramaStatus" && !planId) return (await import("./diagnostics.ts")).diagnose();
  if (action === "dramaSetup") {
    const { quality, lips } = setup.parse(input);
    await Promise.all([requireMedia(), requireNative()]);
    await (await import("./setup.ts")).prepareResources(quality, { installPython: quality === "high", lips });
    return { quality, lipsReady: lips, localReady: true, submitted: false };
  }
  if (action === "dramaRehearse" && !video) {
    process.env.DRAMA_INSTANCE = "";
    return (await import("./rehearsal.ts")).rehearsal(rehearse.parse(input));
  }
  if (!video?.instance) throw Error("缺少短剧任务目录标识");
  if ((action === "dramaProduce" || action === "dramaPreflight") && (!video.host || !video.model))
    throw Error("缺少 Harness 视频模型配置");
  // 只在本次运行器内设置，后台 worker 沿用启动时的服务快照。
  process.env.DRAMA_INSTANCE = video.instance;
  process.env.DRAMA_VIDEO_URL = video.host ?? "";
  process.env.DRAMA_VIDEO_MODEL = video.model ?? "";
  if (action === "dramaPlan") return (await import("./plans.ts")).save(plan.parse(input));
  if (action === "dramaCleanup") {
    const { olderThanDays, confirmation } = cleanup.parse(input);
    return (await import("./cleanup.ts")).cleanup(olderThanDays, confirmation);
  }
  if (action === "dramaRehearse") return (await import("./rehearsal.ts")).rehearsal(rehearse.parse(input));
  if (action === "dramaPreflight") return (await import("./preflight.ts")).preview(preflight.parse(input));
  if (planId) return (await import("./status.ts")).summary(planId);
  if (action === "dramaProduce") {
    const request = produce.parse(input);
    if (!request.confirmation) return (await import("./preflight.ts")).preview(preflight.parse(input));
    await Promise.all([requireMedia(), requireNative()]);
    process.env.DRAMA_VIDEO_TOKEN = video.token ?? "";
    return (await import("./production.ts")).start(request);
  }
  throw Error("未知短剧操作");
}

try {
  const result = await run();
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message.slice(0, 1600));
  process.exitCode = 1;
}
