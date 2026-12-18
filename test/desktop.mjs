// Run the installed Desktop runtime twice against a disposable profile. No account or H3 service needed.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { resourcePath, selectedResources } from "../lib/resources.js";
import { ffmpegPath } from "../lib/runtime.js";
import { pack, manifest } from "./package.mjs";

const args = process.argv.slice(2);
const download = args.includes("--download");
const render = download || args.includes("--render");
const path = args.find((arg) => !arg.startsWith("--")) || process.env.DSH_DESKTOP_EXE;
assert(path && existsSync(path), "Pass the installed DeepSeek Harness executable path or set DSH_DESKTOP_EXE. Received " + JSON.stringify(args));
const temp = resolve(tmpdir());
const root = mkdtempSync(join(temp, "drama desktop 测试-"));
const data = join(root, "短剧 数据");
const profile = join(root, "Harness");
const env = { ...process.env, DSH_HOME: profile, DRAMA_HOME: data, ELECTRON_RUN_AS_NODE: "1", DSH_TELEMETRY_DISABLED: "1" };
// A deliberately invalid mirror makes any network attempt fail before fetching.
env.DRAMA_MODEL_BASE = "http://example.invalid";
delete env.DRAMA_NODE;
const requests = [];
let video;
const server = createServer(async (req, res) => {
  const key = req.method + " " + req.url;
  requests.push(key);
  if (render && key === "POST /v1/videos") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (body.model === "MiniMax-H3" && body.target.duration_seconds === 4)
      return res.end(JSON.stringify({ id: "fixture" }));
  }
  if (render && key === "GET /v1/videos/fixture")
    return res.end(JSON.stringify({ id: "fixture", status: "completed", progress: 100 }));
  if (render && key === "GET /v1/videos/fixture/content") return res.end(video);
  res.writeHead(400).end();
});

async function launch(phase) {
  const entry = join(import.meta.dirname, "desktop-host.mjs");
  const result = await promisify(execFile)(resolve(path), ["--expose-internals", entry, phase, root], {
    env, cwd: root, windowsHide: true, timeout: 900000,
  }).catch((error) => {
    // The loopback Web Host prints a temporary login URL on stdout.
    throw Error(error.stderr || error.message, { cause: error.code });
  });
  const lines = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("PASS "));
  assert(lines.some((line) => line.startsWith("PASS " + phase)), "Desktop test did not reach " + phase);
  for (const line of lines) console.log(line);
}

try {
  env.DRAMA_TEST_PACKAGE = args.includes("--published") ? manifest.name + "@latest" : pack(root);
  await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  await launch("install");
  const providers = { "drama-test": {
    api: "openai-completions", baseURL: "http://127.0.0.1:" + server.address().port + "/v1", models: [{ id: "MiniMax-H3" }],
  } };
  writeFileSync(join(profile, "profiles", "desktop", "cordis.patch.yml"), JSON.stringify([{ id: "llm-pi-ai", config: { providers } }]));
  await launch("restart");
  assert.deepEqual(requests, []);
  if (render) {
    if (download) {
      delete env.DRAMA_MODEL_BASE;
    } else {
      for (const { name } of selectedResources("light")) {
        const dest = join(data, name.endsWith(".otf") ? "fonts" : "models", name);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(resourcePath(name), dest);
      }
    }
    const clip = join(root, "test.mp4");
    execFileSync(ffmpegPath, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=24",
      "-f", "lavfi", "-i", "sine=frequency=400", "-t", "4", "-c:v", "libx264", "-c:a", "aac", clip], { windowsHide: true });
    video = readFileSync(clip);
    await launch(download ? "download" : "render");
    assert.deepEqual(requests, ["POST /v1/videos", "GET /v1/videos/fixture", "GET /v1/videos/fixture/content"]);
  }
} finally {
  server.close();
  assert.equal(dirname(resolve(root)), temp);
  rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
}
