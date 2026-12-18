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
assert.deepEqual([...tools.keys()].sort(), ["dramaPlan", "dramaProduce", "dramaSetup", "dramaStatus"]);
const result = JSON.parse(execFileSync(process.execPath, [join(plugin, "lib", "runner.js"), "dramaStatus"], {
  cwd: project, input: '{"input":{}}', encoding: "utf8",
  env: { ...process.env, DRAMA_HOME: join(project, "data") },
}));
assert.equal(result.runtimeReady, true, JSON.stringify(result));
assert.equal(result.version, manifest.version);
assert.equal(result.submitted, false);
console.log("PASS", manifest.name, manifest.version, process.platform, process.arch);
