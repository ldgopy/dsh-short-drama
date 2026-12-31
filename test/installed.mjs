// Exercise only the dependencies installed from the release archive.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { manifest } from "./package.mjs";

const project = resolve(process.argv[2]);
const plugin = join(project, "node_modules", manifest.name);
const metadata = JSON.parse(readFileSync(join(plugin, "package.json")));
assert.equal(metadata.version, manifest.version);
assert(!existsSync(join(plugin, "src")));
assert(!existsSync(join(project, "node_modules", "onnxruntime-node")));
const { apply } = await import(pathToFileURL(join(plugin, metadata.main)));
const tools = new Map();
apply({ tools: { register(definition) { tools.set(definition.name, definition); } } });
assert.deepEqual([...tools.keys()].sort(), ["dramaCleanup", "dramaPlan", "dramaPreflight", "dramaProduce", "dramaRehearse", "dramaSetup", "dramaStatus"]);
const result = JSON.parse(execFileSync(process.execPath, [join(plugin, "lib", "runner.js"), "dramaStatus"], {
  cwd: project, input: '{"input":{}}', encoding: "utf8",
  env: { ...process.env, DRAMA_HOME: join(project, "data") },
}));
assert.equal(result.runtimeReady, true, JSON.stringify(result));
assert.equal(result.version, manifest.version);
assert.equal(result.submitted, false);
// Cross-platform smoke test of the built runner without any H3 connection or model download.
const invoke = (action, input, video) => JSON.parse(execFileSync(process.execPath,
  [join(plugin, "lib", "runner.js"), action], {
    cwd: project, input: JSON.stringify({ input, video }), encoding: "utf8",
    env: { ...process.env, DRAMA_HOME: join(project, "data") },
  }));
const script = { title: "试演", style: "夜色", cast: [], retakes: 0,
  episodes: [{ number: 1, title: "测试", shots: [{ seconds: 4, visual: "月光" }] }] };
const video = { instance: "drama0123456789abcdef", host: "http://127.0.0.1:1", model: "MiniMax-H3" };
const board = invoke("dramaRehearse", { script });
assert.match(readFileSync(board.page, "utf8"), /月光/);
const { planId } = invoke("dramaPlan", script, video);
const pre = invoke("dramaPreflight", { planId }, video);
assert.equal(pre.maxVideoRequests, 1);
assert.equal(pre.submitted, false);
assert.match(readFileSync(pre.sheet, "utf8"), /月光/);
assert.deepEqual(invoke("dramaProduce", { planId }, video), pre);
// 回收动作默认只统计，不带确认码不得删除任何文件。
const sweep = invoke("dramaCleanup", { planId, olderThanDays: 7 }, video);
assert.equal(sweep.deleted, false);
assert.equal(sweep.submitted, false);
assert.match(sweep.confirmation, /^ok[0-9a-f]{32}$/);
console.log("PASS", manifest.name, manifest.version, process.platform, process.arch);
