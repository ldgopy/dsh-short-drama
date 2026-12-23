// Desktop blocks dependency install scripts. The official npm archive already
// contains the CPU libraries, so ship those without the CUDA download hook.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = dirname(import.meta.dirname);
const source = dirname(require.resolve("onnxruntime-node/package.json"));
const destination = join(root, "lib", "ort");
const { version, license } = JSON.parse(readFileSync(join(source, "package.json")));
if (version !== "1.25.1" || version !== require("../package.json").dependencies["onnxruntime-common"])
  throw Error("Update the ONNX runtime files, version and notices together");

function copy(file) {
  const output = join(destination, file);
  mkdirSync(dirname(output), { recursive: true });
  copyFileSync(join(source, file), output);
}

for (const module of ["backend", "binding", "index", "version"]) copy("dist/" + module + ".js");
for (const [platform, library] of Object.entries({
  "darwin/arm64": "libonnxruntime.1.25.1.dylib",
  "linux/x64": "libonnxruntime.so.1",
  "linux/arm64": "libonnxruntime.so.1",
  "win32/x64": "onnxruntime.dll",
  "win32/arm64": "onnxruntime.dll",
})) {
  const folder = "bin/napi-v6/" + platform + "/";
  copy(folder + "onnxruntime_binding.node");
  copy(folder + library);
}
writeFileSync(join(destination, "package.json"), JSON.stringify({ name: "onnxruntime-node", version, license, type: "commonjs", main: "dist/index.js" }) + "\n");
copyFileSync(join(root, "src", "qwenSpeech.py"), join(root, "lib", "qwenSpeech.py"));
copyFileSync(join(root, "src", "lipTrack.py"), join(root, "lib", "lipTrack.py"));
