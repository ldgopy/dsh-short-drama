import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

const project = dirname(import.meta.dirname);
export const manifest = JSON.parse(readFileSync(join(project, "package.json")));

// All tests use the same published layout, never a link back to the checkout.
export function pack(directory) {
  const result = execFileSync(process.execPath, [
    process.env.npm_execpath, "pack", "--ignore-scripts", "--json", "--pack-destination", directory,
  ], { cwd: project, encoding: "utf8" });
  const [artifact] = JSON.parse(result);
  const files = artifact.files.map((file) => file.path).sort();
  const modules = readdirSync(join(project, "src")).filter((name) => name.endsWith(".ts"))
    .map((name) => "lib/" + name.replace(/\.ts$/, ".js"));
  const runtime = ["darwin/arm64", "linux/arm64", "linux/x64", "win32/arm64", "win32/x64"].flatMap((target) => {
    const folder = "lib/ort/bin/napi-v6/" + target + "/";
    const library = target.startsWith("darwin") ? "libonnxruntime.1.25.1.dylib"
      : target.startsWith("win32") ? "onnxruntime.dll" : "libonnxruntime.so.1";
    return [folder + library, folder + "onnxruntime_binding.node"];
  });
  assert.deepEqual(files, [
    ...modules, "lib/qwenSpeech.py", "lib/lipTrack.py", "package.json", "locale/zh.json", "locale/en.json",
    ...runtime, "lib/ort/package.json", "lib/ort/dist/backend.js", "lib/ort/dist/binding.js",
    "lib/ort/dist/index.js", "lib/ort/dist/version.js",
    "third-party/onnxruntime/LICENSE", "third-party/onnxruntime/ThirdPartyNotices.txt",
    "cordis.yml", "readme.md", "readmeEn.md", "license.txt",
  ].sort());
  assert.equal(artifact.name, manifest.name);
  assert.equal(artifact.version, manifest.version);
  return join(directory, artifact.filename);
}
