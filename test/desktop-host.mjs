// Mirror Desktop's profile template, ASAR installation anchor and package manager.
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [, , phase, root] = process.argv;
assert(process.versions.electron && process.cwd() === root && process.env.DSH_HOME === join(root, "Harness"));
const resources = join(dirname(process.execPath), "resources");
const runtime = join(resources, "runtime");
const require = createRequire(join(resources, "app.asar", "dsh", "package.json"));
const installAnchor = require.resolve("@deepseek-ai/dsh/package.json");
const { initProfile, loadLayeredEnv, loadProfileDirectory } = require("@deepseek-ai/dsh-app-boot");
const { PROFILE_TEMPLATES } = require("@deepseek-ai/dsh-official-bundles");
const { runProfile } = require("@deepseek-ai/dsh/profile-boot");
const dir = join(process.env.DSH_HOME, "profiles", "desktop");
const plugin = dirname(import.meta.dirname);
const manifest = JSON.parse(readFileSync(join(plugin, "package.json")));
process.env.DSH_PRIMARY_RUNTIME = join(runtime, "primary-runtime");
process.env.DSH_CLIENT_VERSION = require(installAnchor).version;
mkdirSync(dir, { recursive: true });
initProfile(dir, [...PROFILE_TEMPLATES.web.bundles, "@deepseek-ai/dsh-desktop-host"]);
if (phase === "install") writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n");
const profile = loadProfileDirectory("dsh", dir, installAnchor);
const { ctx, shutdown } = await runProfile({
  environment: loadLayeredEnv("dsh"), profile: "desktop", resolvedProfile: { profile, installAnchor },
  patchFiles: [], args: ["--no-open", "--host", "127.0.0.1", "--port", "0"],
  packageManager: {
    command: process.execPath,
    args: ["--expose-internals", join(process.env.DSH_PRIMARY_RUNTIME, "dependencies", "pnpm", "bin", "pnpm.mjs")],
    env: { ELECTRON_RUN_AS_NODE: "1", DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
      PATH: join(runtime, "bin") + delimiter + process.env.PATH },
  },
});

async function verify() {
  if (phase === "install") {
    assert.equal(ctx.tools.get("dramaPlan"), undefined);
    const result = await ctx.pluginManager.installBundle(process.env.DRAMA_TEST_PACKAGE, { enabled: true });
    assert.equal(result.application, "applied", JSON.stringify(result.error) + " " + result.packageResult?.output?.slice(-1800));
  }
  const installed = join(dir, "node_modules", manifest.name);
  assert.notEqual(realpathSync(installed), realpathSync(plugin));
  assert.equal(JSON.parse(readFileSync(join(installed, "package.json"))).version, manifest.version);
  const bundle = (await ctx.pluginManager.listBundles()).find((b) => b.name === manifest.name);
  assert(bundle?.installed && bundle.enabled && !bundle.error && bundle.rows.some((row) => row.entryId), JSON.stringify(bundle));
  assert.equal(bundle.version, manifest.version);
  assert.equal(bundle.meta?.title.zh, "短剧制作");
  assert.equal(bundle.meta?.title.en, "Short Drama");
  // Simulate launching Desktop from the start menu without Node in its search path.
  process.env.PATH = process.platform === "win32" ? join(process.env.SystemRoot, "System32") : root;
  const { id: agentPreset } = await ctx.agentPresets.resolve();
  const { agent } = await ctx.agents.create({
    sessionId: "test-" + phase, meta: { cwd: root, agentPreset },
    agentOptions: { provider: "offline-test", model: "offline-test" },
    setup: async (scope) => { await ctx.agentPresets.mount(scope, agentPreset); },
  });
  const visible = ctx.tools.getAll(agent).map((tool) => tool.name);
  for (const name of ["dramaPlan", "dramaPreflight", "dramaProduce", "dramaRehearse", "dramaStatus", "dramaSetup"]) assert(visible.includes(name), name);
  const timeout = phase === "download" ? 840000 : 150000;
  const exec = { agent, signal: AbortSignal.timeout(timeout + 30000), callId: "test-call", rootCallId: "test-root" };
  const call = async (name, args) => JSON.parse(await ctx.tools.get(name, agent).execute(args, exec));
  const check = await call("dramaStatus", {});
  assert.equal(check.version, manifest.version);
  assert.equal(check.runtimeReady, true, JSON.stringify(check));
  assert.equal(check.h3Configured, phase !== "install");
  assert.equal(check.localReady, phase === "render", JSON.stringify(check));
  assert.equal(check.issues.length, phase === "render" ? 0 : 1, JSON.stringify(check));
  assert.equal(check.submitted, false);
  if (phase === "install") {
    const setup = await call("dramaSetup", {});
    assert.equal(setup.submitted, false);
    const result = await ctx.jobs.wait(setup.jobId, 30000, agent.id);
    assert.equal(result.status, "failed");
    assert.match(result.detail, /HTTPS/);
    return;
  }
  const saved = await call("dramaPlan", { title: "安装验证", style: "竖屏", cast: [], retakes: 0,
    episodes: [{ number: 1, title: "空镜", shots: [{ seconds: 4, visual: "树叶飘落" }] }] });
  assert.equal(saved.submitted, false);
  assert.equal(saved.videoProvider, "drama-test");
  const args = { planId: saved.planId };
  const status = await call("dramaStatus", args);
  assert.equal(status.phase, "已规划");
  assert.deepEqual((await call("dramaStatus", { library: true })).actors, []);
  const cast = ["甲", "乙"].map((name) => ({ name, look: "短发", voice: "平静" }));
  const scene = (people) => ({ seconds: 4, people, visual: "正面近景" });
  const drama = { title: "定妆测试", style: "写实", cast, retakes: 0, episodes: [{ number: 1, title: "测试",
    shots: [scene(["甲", "乙"]), scene(["甲"]), scene(["乙"])] }] };
  assert.deepEqual((await call("dramaPlan", drama)).episodes[0].shootOrder, [2, 3, 1]);
  assert.equal((await call("dramaPlan", { ...drama, casting: "studio" })).maxVideoRequests, 5);
  if (phase === "render") {
    const imported = await call("dramaPlan", { ...drama, cast: [{ ...cast[0], source: join(root, "test.mp4") }, cast[1]] });
    assert.deepEqual(imported.casting.requiresApproval, ["甲"]);
    assert.equal(imported.submitted, false);
  }
  const rehearsal = await call("dramaRehearse", args);
  assert.match(readFileSync(rehearsal.page, "utf8"), /树叶飘落/);
  const checkList = await call("dramaPreflight", args);
  assert.equal(checkList.maxVideoRequests, 1);
  assert.equal((await call("dramaProduce", args)).confirmation, checkList.confirmation);
  const job = await call("dramaProduce", checkList.produceArgs);
  assert.deepEqual(job.reviewLinks, [checkList.reviews[0].reviewLink]);
  const outcome = await ctx.jobs.wait(job.jobId, timeout, agent.id);
  if (phase === "restart") {
    assert.equal(outcome.status, "failed");
    assert.match(outcome.detail, /HTTPS/);
    return;
  }
  assert.equal(outcome.status, "completed", outcome.detail);
  const setup = await call("dramaSetup", {});
  assert.equal((await ctx.jobs.wait(setup.jobId, 30000, agent.id)).status, "completed");
  assert.equal((await call("dramaStatus", {})).localReady, true);
  const { episodes: [episode] } = await call("dramaStatus", args);
  const report = JSON.parse(readFileSync(episode.report));
  assert.equal(report.decoded, true);
  assert.deepEqual([report.width, report.height, report.frameCount], [720, 1280, 144]);
  assert.equal(episode.videoRequests.queued, 1);
  assert.equal(episode.version, 1);
  assert.match(episode.cutLink, /粗剪合集/);
  assert.equal(episode.reviewLink, job.reviewLinks[0]);
  assert.equal(episode.shotReviews[0].at, 2);
  assert.match(readFileSync(episode.reviewPage, "utf8"), /data:video\/mp4;base64,/);
  const done = await call("dramaPreflight", args);
  assert.equal(done.maxVideoRequests, 0);
  const replay = await call("dramaProduce", done.produceArgs);
  assert.equal((await ctx.jobs.wait(replay.jobId, 30000, agent.id)).status, "completed");
  // Check actual worker exit after the idle grace period, including release of Windows handles.
  const data = join(process.env.DRAMA_HOME, "data");
  const log = readFileSync(join(data, readdirSync(data)[0], "worker.log"), "utf8");
  const workers = [...log.matchAll(/worker started (\d+)/g)].map((match) => Number(match[1]));
  assert(workers.length, "No worker started");
  const running = (pid) => {
    try { return process.kill(pid, 0); }
    catch (error) { if (error.code !== "ESRCH") throw error; return false; }
  };
  const deadline = Date.now() + 30000;
  while (workers.some(running) && Date.now() < deadline) await sleep(250);
  assert.deepEqual(workers.filter(running), [], "Idle worker did not exit");
}

try {
  await verify();
  console.log("PASS", phase, "Desktop", process.env.DSH_CLIENT_VERSION, manifest.name, manifest.version);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await shutdown.shutdown(process.exitCode || 0);
  process.exit();
}
