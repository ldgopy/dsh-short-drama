import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parse } from "yaml";
import { pack } from "./package.mjs";

const root = mkdtempSync(join(tmpdir(), "短剧 test #50% (预览)-"));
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
  assert.deepEqual([...tools.keys()].sort(), ["dramaCleanup", "dramaPlan", "dramaPreflight", "dramaProduce", "dramaRehearse", "dramaSetup", "dramaStatus"]);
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
  const legacy = { ...story, retakes: 1 };
  const plan = await call("dramaPlan", legacy);
  assert.equal(plan.planId, "le68afda09e84b2795a970710"); // Same input and provider on 0.3.2.
  assert.equal(plan.episodes[0].maxVideoRequests, 2);
  assert.equal(plan.submitted, false);
  assert.deepEqual(await call("dramaPlan", legacy), plan);
  const input = { planId: plan.planId };
  const pre = await call("dramaPreflight", input);
  assert.equal(pre.videoModel, "MiniMax-H3");
  assert.equal(pre.videoProvider, "drama-test");
  assert.equal(pre.maxVideoRequests, 2);
  assert.equal(pre.maxVideoSeconds, 8);
  assert.equal(pre.submitted, false);
  assert.match(readFileSync(pre.sheet, "utf8"), /落叶/);
  assert.deepEqual(await call("dramaProduce", input), pre);
  assert.notEqual((await call("dramaPreflight", { ...input, stage: "casting" })).confirmation, pre.confirmation);
  await assert.rejects(call("dramaPreflight", { ...input, episodes: [2] }), /集号/);
  await assert.rejects(call("dramaPreflight", { ...input, revision: { episode: 1, shots: [{ shot: 1 }] } }), /完整导出/);
  const table = await harness().call("dramaRehearse", input);
  assert.equal(table.seconds, 4);
  assert.equal(table.maxVideoRequests, 0);
  const progress = await harness().call("dramaStatus", input);
  assert.equal(progress.phase, "已规划");
  assert.equal(progress.active, false);
  assert.equal(progress.episodes[0].state, "未制作");
  assert.equal(progress.episodes[0].reviewLink, pre.reviews[0].reviewLink);
  assert.equal(progress.episodes[0].shotReviews[0].state, "待拍");
  await assert.rejects(harness().call("dramaProduce", { planId: plan.planId }), /恢复原计划/);
});

test("Harness links round-trip local paths and every selected scene is readable without scripts", async () => {
  const { call } = harness({ local });
  const role = (name) => ({ name, look: "长发", voice: "温和" });
  const line = { who: "旁白", text: "月出<东山>&远方。" };
  const script = { ...story, cast: [role("客"), role("旁白")], episodes: [...story.episodes, {
    number: 3, title: "江上", shots: [
      { seconds: 4, visual: "江水", lines: [line] },
      { seconds: 6, visual: "转身<script>bad()</script>", people: ["客"], portrait: true, followPrevious: true },
    ],
  }] };
  const { planId, notes } = await call("dramaPlan", script);
  const preflight = await call("dramaPreflight", { planId });
  assert.equal(preflight.retakes, 1);
  assert.equal(preflight.maxVideoRequests, 6);
  assert.equal(preflight.maxVideoSeconds, 28);
  assert.match(preflight.note, /最多 1 次自动补拍/);
  assert.deepEqual(preflight.reviews.map((r) => r.number), [1, 3]);
  const review = readFileSync(preflight.reviews[1].reviewPage, "utf8");
  assert.match(review, /转身&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(review, /<script>bad\(\)/);
  assert(notes.some((n) => n.startsWith("第3集第2镜") && n.includes("已取消提前定妆")));
  const scope = { planId, episodes: [3] };
  const pre = await call("dramaPreflight", scope);
  const board = await call("dramaRehearse", scope);
  assert.deepEqual(pre.shots[0].lines, [line]);
  assert.deepEqual(pre.shots[1].people, ["客"]);
  assert.equal(pre.shots[1].followPrevious, true);
  for (const [link, file] of [[pre.sheetLink, pre.sheet], [board.pageLink, board.page]]) {
    const [, path] = /^\[.+?\]\(<([^<>#?\s\\]+)>\)$/.exec(link);
    assert.doesNotMatch(path, /^file:/i);
    assert.equal(decodeURIComponent(path), file.replaceAll("\\", "/"));
    const html = readFileSync(file, "utf8").replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
    assert.match(html, /第 3 集 · 第 1 镜/);
    assert.match(html, /旁白（画外音）.*月出&lt;东山&gt;&amp;远方。/);
    assert.match(html, /第 3 集 · 第 2 镜/);
    assert.match(html, /转身&lt;script&gt;bad\(\)&lt;\/script&gt;/);
    assert.match(html, /出镜　客.*接上镜/);
    assert.doesNotMatch(html, /落叶|第 1 集/);
  }
  assert.deepEqual(await call("dramaProduce", scope), pre);
});

test("a long preflight reports the whole scope even when the detailed list is truncated", async () => {
  const { call } = harness({ "drama-test": local });
  const episode = { ...story.episodes[0], shots: Array.from({ length: 22 }, (_, i) => ({ seconds: 5, visual: "叶子 " + i })) };
  const { planId } = await call("dramaPlan", { ...story, episodes: [episode], retakes: 0 });
  const info = await call("dramaPreflight", { planId });
  assert.equal(info.maxVideoRequests, 22);
  assert.equal(info.shots.length, 20);
  assert.equal(info.truncated, true);
  assert.equal(info.episodes[0].pending.length, 22);
  const html = readFileSync(info.sheet, "utf8");
  const links = [...html.matchAll(/href="#(ep\d+-shot\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(links, episode.shots.map((_, i) => "ep1-shot" + (i + 1)));
  assert.deepEqual([...html.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1]), links);
  assert.match(html, /第 22 镜/);
});

test("offline table read needs no provider, never executes script text and flags overlong dialogue", async () => {
  const { call } = harness();
  const line = { who: "程", text: "一句很长很长很长很长很长很长很长的台词。" };
  const script = { title: "雨巷", style: "夜晚", cast: [{ name: "程", look: "戴帽", voice: "低沉" }],
    episodes: [{ number: 3, title: "等雨", shots: [{ visual: "</script><script>bad()</script>", seconds: 4, lines: [line] }] }] };
  const result = await call("dramaRehearse", { script, music: "suspense" });
  const html = readFileSync(result.page, "utf8");
  assert.equal(result.overrun[0].episode, 3);
  assert.equal(result.submitted, false);
  assert.match(html, /localService/);
  assert.doesNotMatch(html, /<script>bad/);
  assert.match(html, /value="suspense" selected/);
  await assert.rejects(call("dramaRehearse", {}), /二选一/);
  await assert.rejects(call("dramaRehearse", { script, stills: [{ episode: 3, shot: 1, image: "../local.png" }] }), /绝对路径/);
  await assert.rejects(call("dramaRehearse", { script, episodes: [1] }), /集号/);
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
