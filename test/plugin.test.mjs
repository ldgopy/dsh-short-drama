import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parse } from "yaml";
import { pack } from "./package.mjs";

const root = mkdtempSync(join(tmpdir(), "短剧 test-"));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.DRAMA_HOME = root;
delete process.env.DRAMA_NODE;
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const plugin = await import(new URL("../" + manifest.main, import.meta.url));
const story = { title: "测试", style: "竖屏", cast: [], episodes: [{ number: 1, title: "空镜", shots: [{ seconds: 4, visual: "落叶" }] }] };
const local = { baseURL: "http://127.0.0.1:1/v1", models: [{ id: "MiniMax-H3" }], apiKeyEnv: "fixture" };

function harness(providers = {}) {
  const tools = new Map();
  const ctx = {
    tools: { register(tool) { assert(!tools.has(tool.name)); tools.set(tool.name, tool); } },
    llm: { listConfigurableProviders: () => Object.keys(providers).map((provider) =>
      ({ provider, settingsNs: "fixture", settingsPath: ["providers", provider] })) },
    settings: { describe(options) {
      assert.deepEqual(options, { redactSecrets: true });
      return [{ ns: "fixture", value: { providers } }];
    } },
    credentials: { resolve() { assert.fail("Unexpected credential access"); } },
    jobs: { start() { assert.fail("Unexpected job"); } },
    fs: {
      resolve: (path) => path,
      lstat(path) {
        const info = statSync(path, { throwIfNoEntry: false });
        return info && { type: info.isDirectory() ? "directory" : "file" };
      },
      listDir: (path) => readdirSync(path, { withFileTypes: true }).map((entry) =>
        ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" })),
    },
  };
  plugin.apply(ctx);
  const call = async (name, args, signal = AbortSignal.timeout(60000)) =>
    JSON.parse(await tools.get(name).execute(args, { signal, agent: { id: "test" } }));
  return { tools, call };
}

test("bundle patch resolves the compiled plugin and serializable input schemas", () => {
  const patch = parse(readFileSync(new URL("../" + manifest.dsh.bundle.patch, import.meta.url), "utf8"));
  assert.deepEqual(patch, [{ insert: [{ id: plugin.name, name: manifest.name }] }]);
  const { tools } = harness();
  assert.deepEqual([...tools.keys()].sort(), ["dramaPlan", "dramaProduce", "dramaSetup", "dramaStatus"]);
  for (const tool of tools.values()) {
    assert.deepEqual(tool.parameters, JSON.parse(JSON.stringify(tool.parameters)));
    assert.equal(tool.parameters.type, "object");
  }
});

test("the npm artifact includes all runtime files and no user data or source checkout", () => {
  assert(!manifest.private);
  assert.equal(manifest.publishConfig.access, "public");
  assert.equal(manifest.scripts.postinstall, undefined);
  assert(existsSync(pack(root)));
});

test("self-test works before setup without configuration, keys or production data", async () => {
  const result = await harness().call("dramaStatus", {});
  assert.equal(result.version, manifest.version);
  assert.equal(result.runtimeReady, true);
  assert.equal(result.localReady, false);
  assert.equal(result.h3Configured, false);
  assert.equal(result.submitted, false);
  assert(result.missing.includes("senseVoice.onnx"));
  // Only the absent models should need attention. FFmpeg, FFprobe and native modules must work.
  assert.equal(result.issues.length, 1, result.issues.join("\n"));
  assert.equal(existsSync(join(root, "data")), false);
  assert.equal(existsSync(join(root, "models")), false);
});

test("resource preparation rejects untrusted mirrors and releases the lock without using the video service", async (t) => {
  const previous = process.env.DRAMA_MODEL_BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.DRAMA_MODEL_BASE;
    else process.env.DRAMA_MODEL_BASE = previous;
  });
  process.env.DRAMA_MODEL_BASE = "http://example.invalid";
  const { prepareResources } = await import("../lib/setup.js");
  await assert.rejects(prepareResources(), /HTTPS/);
  await assert.rejects(prepareResources("high"), /dramaSetup/);
  assert.equal(existsSync(join(root, "qwenEnv")), false);
  assert.equal(existsSync(join(root, "data")), false);
});

test("a GUI with no Node on PATH can save and reopen a legacy-compatible plan without a key", async (t) => {
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; });
  process.env.PATH = root;
  const { call } = harness({ "drama-test": local });
  const plan = await call("dramaPlan", story);
  assert.equal(plan.planId, "le68afda09e84b2795a970710"); // Same input and provider on 0.3.2.
  assert.equal(plan.episodes[0].maxVideoRequests, 2);
  assert.equal(plan.submitted, false);
  assert.deepEqual(await call("dramaPlan", story), plan);
  const progress = await harness().call("dramaStatus", { planId: plan.planId });
  assert.equal(progress.phase, "已规划");
  assert.equal(progress.active, false);
  assert.equal(progress.episodes[0].state, "未制作");
  await assert.rejects(harness().call("dramaProduce", { planId: plan.planId }), /恢复原计划/);
});

test("missing, ambiguous and insecure providers cannot trigger a generation", async () => {
  await assert.rejects(harness().call("dramaPlan", story), /MiniMax/);
  await assert.rejects(harness({ a: local, b: local }).call("dramaPlan", story), /选择视频提供商/);
  const cloud = { ...local, baseURL: "https://example.invalid/v1" };
  const { call } = harness({ cloud });
  await assert.rejects(call("dramaPlan", story), /本地/);
  assert.match((await call("dramaPlan", { ...story, backend: "cloud" })).planId, /^c/);
  const insecure = { ...local, baseURL: "http://example.invalid/v1" };
  await assert.rejects(harness({ insecure }).call("dramaPlan", { ...story, backend: "cloud" }), /HTTPS/);
});

test("validation and cancellation stop before launching a runner or job", async () => {
  const { call } = harness({ local });
  await assert.rejects(call("dramaStatus", { planId: "../jobs.sqlite" }));
  await assert.rejects(call("dramaPlan", story, AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(call("dramaPlan", { ...story, episodes: [...story.episodes, ...story.episodes] }), /重复/);
});
