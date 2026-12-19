// Offline integration check. Provide one local portrait. Only a loopback server sees the test still.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { selectedResources, resourcePath } from "../lib/resources.js";
import { ffmpegPath } from "../lib/runtime.js";

assert(process.argv[2], "Pass a local single-person test photo");
const image = resolve(process.argv[2]);
const temp = resolve(tmpdir());
const root = mkdtempSync(join(temp, "drama-casting-render-"));
const runner = resolve(import.meta.dirname, "../lib/runner.js");
const env = { ...process.env, DRAMA_HOME: root, DRAMA_MODEL_BASE: "http://disabled.invalid" };
const body = [];
const server = createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/v1/videos") {
    const chunks = [];
    for await (const data of req) chunks.push(data);
    body.push(JSON.parse(Buffer.concat(chunks)));
    return res.end(JSON.stringify({ id: "local" + body.length }));
  }
  const found = req.url.match(/^\/v1\/videos\/(local(\d+))(\/content)?$/);
  if (!found) return res.writeHead(404).end();
  if (!found[3]) return res.end(JSON.stringify({ id: found[1], status: "completed", progress: 100 }));
  res.end(readFileSync(join(root, body[found[2] - 1].target.duration_seconds + ".mp4")));
});
const instance = "drama0000000000000000";
const video = { instance, model: "MiniMax-H3" };
async function call(action, input) {
  const task = promisify(execFile)(process.execPath, ["--disable-warning=ExperimentalWarning", runner, action],
    { env, timeout: 180000, windowsHide: true });
  task.child.stdin.end(JSON.stringify({ input, video }));
  return JSON.parse((await task).stdout);
}

try {
  for (const { name } of selectedResources("light")) {
    const dest = join(root, name.endsWith(".otf") ? "fonts" : "models", name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(resourcePath(name), dest);
  }
  // The public demo still has burnt-in subtitles. Keep them out of the simulated source footage.
  const crop = image === resolve(import.meta.dirname, "../docs/demo/the-postmark.jpg") ? "crop=iw:ih*0.72:0:0," : "";
  for (const [seconds, crf, file] of [[4, 23, "import.mp4"], [4, 16, "4.mp4"], [6, 16, "6.mp4"]]) {
    execFileSync(ffmpegPath, ["-v", "error", "-loop", "1", "-i", image, "-f", "lavfi", "-i", "sine=frequency=500",
      "-vf", crop + "scale=540:960:force_original_aspect_ratio=decrease,pad=540:960:(ow-iw)/2:(oh-ih)/2", "-t", String(seconds),
      "-r", "24", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-crf", String(crf), "-c:a", "aac", join(root, file)], { windowsHide: true });
  }
  await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  video.host = "http://127.0.0.1:" + server.address().port;
  const names = ["甲", "乙"];
  const cast = names.map((name) => ({ name, look: "短发", voice: "平静" }));
  const shot = (people, visual) => ({ people, visual, seconds: 4 });
  const plan = (cast, shots, casting, extra = []) => call("dramaPlan", { title: "试镜", style: "写实", retakes: 0, casting, cast,
    episodes: [{ title: "测试", number: 1, shots }, ...extra] });
  const audit = ({ planId }, opts = {}) => call("dramaPreflight", { planId, ...opts });
  const run = async (plan, opts = {}) => {
    for (let i = 0; i < 6; i++) {
      const before = body.length;
      const pre = await audit(plan, i ? { episodes: opts.episodes } : opts);
      assert.equal(body.length, before);
      const result = await call("dramaProduce", pre.produceArgs);
      assert(body.length - before <= pre.maxVideoRequests);
      if (result.phase !== "新参考待确认") return result;
      assert.equal(body.length - before, i ? 1 : 2);
      assert.equal(pre.planId, plan.planId);
    }
    assert.fail("Too many interruptions");
  };
  const status = ({ planId }) => call("dramaStatus", { planId });
  const imported = await plan([{ ...cast[0], source: image }, { ...cast[1], source: join(root, "import.mp4") }],
    [shot(names, "对话")], "reuse");
  assert.equal((await run(imported)).phase, "定妆待确认");
  const pending = (await status(imported)).casting.items;
  assert(pending.every((v) => v.canApprove && existsSync(v.preview.picture)));
  await run(imported, { stage: "casting", approveCasting: pending.map((v) => v.previewId) });
  assert.equal((await status(imported)).cast.length, 2);
  assert.equal(body.length, 0);
  console.log("PASS photo and video imports without H3");

  const studio = await plan(cast, [shot(names, "两人碰面")], "studio");
  await run(studio);
  const initial = (await status(studio)).casting.items;
  const sheet = (await status(studio)).casting.gallery;
  assert.match(readFileSync(sheet, "utf8"), /<video controls/);
  assert.equal(body.length, 2);
  assert(initial.every((v) => v.canApprove && existsSync(v.preview.picture) && existsSync(v.video)));
  await run(studio);
  assert.equal(body.length, 2);
  await run(studio, { redoCasting: { previewId: initial[0].previewId, look: "长发" } });
  const revised = (await status(studio)).casting.items;
  assert.notEqual(sheet, (await status(studio)).casting.gallery);
  assert.notEqual(initial[0].previewId, revised[0].previewId);
  assert.equal(initial[1].previewId, revised[1].previewId);
  await assert.rejects(run(studio, { approveCasting: [initial[0].previewId] }), /失效/);
  assert.equal(body.length, 3);
  await run(studio, { approveCasting: revised.map((v) => v.previewId) });
  assert.match(body[3].prompt, /长发/);
  assert.equal(body[3].conditions.length, 2);
  assert(existsSync((await status(studio)).episodes[0].video));
  console.log("PASS studio, confirmation, single-role retake and export");

  const auto = await plan(cast, [shot(names, "握手"), shot(["甲"], "甲正面近景"), shot(["乙"], "乙正面近景"),
    { ...shot(names, "再见"), followPrevious: true }], "auto",
    [{ title: "次日", number: 2, shots: [shot(["乙"], "再次见面")] }]);
  const firstOnly = { episodes: [1] };
  const approved = await audit(auto, firstOnly);
  await assert.rejects(call("dramaProduce", { ...approved.produceArgs, episodes: [2] }), /失效/);
  await run(auto, firstOnly);
  await assert.rejects(call("dramaProduce", approved.produceArgs), /失效/);
  const ep = (await status(auto)).episodes[0];
  assert.deepEqual(ep.shootOrder, [2, 3, 1, 4]);
  assert.deepEqual(body.slice(4).map((v) => v.conditions.length), [0, 0, 2, 3]);
  const final = JSON.parse(readFileSync(ep.report));
  assert.deepEqual(final.segments.map((s) => s.shot), ["shot1", "shot2", "shot3", "shot4"]);
  assert.deepEqual(final.segments.map((s) => s.at), [0, 6, 10, 14]);
  assert.equal(final.decoded, true);
  await run(auto, firstOnly);
  assert.equal(body.length, 8);
  console.log("PASS auto, playback order, anchor and restart");
  const revision = { episode: 1, shots: [{ shot: 3, lines: [{ who: "乙", text: "只要九块九" }] }] };
  const cascade = await audit(auto, { revision: { ...revision, cascade: true } });
  assert.equal(cascade.maxVideoRequests, 2);
  const patch = await audit(auto, { revision });
  assert.equal(patch.maxVideoRequests, 1);
  assert.deepEqual(patch.episodes[0].pending, [3]);
  assert.deepEqual(patch.revision.changes[0].before.lines, []);
  assert.equal(patch.revision.changes[0].after.lines[0].text, "只要九块九");
  assert.match(readFileSync(patch.sheet, "utf8"), /乙「只要九块九」/);
  assert.deepEqual(patch.revision.continuity, [4]);
  assert.deepEqual(patch.revision.retained, [1, 2, 4]);
  assert.deepEqual(patch.revision.remake, [3]);
  assert.deepEqual(patch.revision.review.find((r) => r.episode === 2), { episode: 2, shots: [1], shared: ["乙"] });
  assert.notEqual(patch.planId, auto.planId);
  assert.notEqual(patch.planId, cascade.planId);
  assert.equal(body.length, 8);
  await assert.rejects(call("dramaProduce", { ...patch.produceArgs, confirmation: cascade.confirmation }), /失效/);
  assert.equal(body.length, 8);
  const old = readFileSync(ep.video);
  await call("dramaProduce", patch.produceArgs);
  assert.equal(body.length, 9);
  assert.equal((await status(auto)).episodes[1].completed, 0);
  assert.match(body[8].prompt, /只要九块九/);
  assert.equal(body[8].model, patch.videoModel);
  assert.equal(body[8].seed, patch.shots[2].attempts[0].seed);
  assert.deepEqual(body[8].conditions.map((c) => c.uri.split(",")[1]),
    patch.shots[2].references.map((r) => readFileSync(r.file).toString("base64")));
  const updated = (await status(patch)).episodes[0];
  assert.notEqual(updated.video, ep.video);
  assert.deepEqual(old, readFileSync(ep.video));
  assert.deepEqual((await status(auto)).episodes[0].takes, ep.takes);
  assert.deepEqual(updated.takes.filter((t) => t.shot !== 3), ep.takes.filter((t) => t.shot !== 3));
  assert.notEqual(updated.takes[2].jobId, ep.takes[2].jobId);
  assert(JSON.parse(readFileSync(updated.report)).decoded);
  assert.equal((await audit(auto, { revision })).maxVideoRequests, 0);
  await run(patch);
  assert.equal(body.length, 9);
  console.log("PASS shot 3 revision, 1 incremental POST, other jobs and the original video preserved");
} finally {
  server.close();
  const log = join(root, "data", instance, "worker.log");
  if (existsSync(log)) {
    const pids = [...readFileSync(log, "utf8").matchAll(/worker started (\d+)/g)].map((m) => Number(m[1]));
    const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 120 && pids.some(running); i++) await delay(250);
    assert(!pids.some(running), "Worker did not exit");
  }
  assert.equal(dirname(resolve(root)), temp);
  rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
}
