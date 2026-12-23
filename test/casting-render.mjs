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
const env = { ...process.env, DRAMA_HOME: root, DRAMA_MODEL_BASE: "http://disabled.invalid", H3_CONCURRENCY: "2" };
const body = [];
let completedFirst = false, overlap = false, polledFirst = false;
const server = createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/v1/videos") {
    const chunks = [];
    for await (const data of req) chunks.push(data);
    body.push(JSON.parse(Buffer.concat(chunks)));
    if (body.length === 6) overlap = !completedFirst;
    return res.end(JSON.stringify({ id: "local" + body.length }));
  }
  const found = req.url.match(/^\/v1\/videos\/(local(\d+))(\/content)?$/);
  if (!found) return res.writeHead(404).end();
  if (!found[3]) {
    if (found[1] === "local5") {
      if (!polledFirst) {
        polledFirst = true;
        return res.end(JSON.stringify({ id: found[1], status: "processing", progress: 20 }));
      }
      completedFirst = true;
    }
    return res.end(JSON.stringify({ id: found[1], status: "completed", progress: 100 }));
  }
  const take = body[found[2] - 1];
  const fixture = take.prompt.includes("流动的星云") ?
    (take.prompt.includes("完全没有人声") ? "moving.mp4" : "silent.mp4") : (take.target.duration_seconds ?? 4) + ".mp4";
  res.end(readFileSync(join(root, fixture)));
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
  const plan = (cast, shots, casting, extra = []) => call("dramaPlan", { title: "试镜", style: "写实", casting, cast, retakes: 0,
    episodes: [{ title: "测试", number: 1, shots }, ...extra] });
  const audit = ({ planId }, opts = {}) => call("dramaPreflight", { planId, ...opts });
  const run = async (plan, opts = {}) => {
    const before = body.length;
    const pre = await audit(plan, opts);
    assert.equal(body.length, before);
    const result = await call("dramaProduce", pre.produceArgs);
    assert(body.length - before <= pre.maxVideoRequests);
    assert.notEqual(result.phase, "新参考待确认");
    assert.notEqual(result.phase, "预算外请求待确认");
    return result;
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
  assert.equal(approved.referencePolicy, "auto");
  await assert.rejects(call("dramaProduce", { ...approved.produceArgs, referencePolicy: "review" }), /失效/);
  await assert.rejects(call("dramaProduce", { ...approved.produceArgs, episodes: [2] }), /失效/);
  assert.equal(approved.maxVideoRequests, 4);
  const making = run(auto, firstOnly);
  let live;
  for (let n = 0; n < 60; n++) {
    await delay(500);
    if (body.length < 6) continue;
    const html = readFileSync(approved.reviews[0].reviewPage, "utf8");
    if (!html.includes("data:video/mp4;base64,")) continue;
    live = (await status(auto)).episodes[0];
    break;
  }
  const made = await making;
  assert(live && live.completed < 4);
  assert(live.shotReviews.some((s) => s.videoLink));
  assert.equal(live.cutLink, undefined);
  await assert.rejects(call("dramaProduce", approved.produceArgs), /失效/);
  const ep = (await status(auto)).episodes[0];
  assert.equal(overlap, true, "the two independent portrait shots should overlap");
  assert.equal(ep.videoRequests.queued, 4);
  assert.equal(ep.completed, 4);
  assert.equal(ep.version, 1);
  assert.equal(made.episodes[0].cutLink, ep.cutLink);
  assert.equal(ep.reviewPage, approved.reviews[0].reviewPage);
  assert.deepEqual(ep.shotReviews.map((s) => s.at), [0, 6, 10, 14]);
  assert(ep.shotReviews.every((s) => s.videoLink && existsSync(s.video)));
  assert(ep.priorityShots.length > 0, "the fixture is intentionally motionless");
  const firstPage = readFileSync(ep.reviewPage, "utf8");
  assert.match(firstPage, /可能需要重拍/);
  assert.equal(firstPage.match(/data:video\/mp4;base64,/g).length, 5);
  assert.deepEqual(ep.shootOrder, [2, 3, 1, 4]);
  assert.deepEqual(body.slice(4).map((v) => v.conditions.length), [0, 0, 2, 3]);
  const final = JSON.parse(readFileSync(ep.report));
  assert.deepEqual(final.segments.map((s) => s.shot), ["shot1", "shot2", "shot3", "shot4"]);
  assert.deepEqual(final.segments.map((s) => s.at), [0, 6, 10, 14]);
  assert.equal(final.decoded, true);
  await run(auto, firstOnly);
  assert.equal(body.length, 8);
  console.log("PASS auto, playback order, anchor and restart");
  const revision = { episode: 1, retakes: 0, shots: [{ shot: 3, lines: [{ who: "乙", text: "只要九块九" }] }] };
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
  assert.equal(updated.version, 2);
  assert.notEqual(updated.reviewPage, ep.reviewPage);
  assert.match(updated.previousCutLink, /V1/);
  assert.match(updated.cutLink, /V2/);
  assert.equal(updated.shotReviews[2].lines[0].text, "只要九块九");
  assert.equal(updated.shotReviews[2].change, "重拍");
  assert.deepEqual(updated.shotReviews.map((s) => s.change), ["沿用", "沿用", "重拍", "沿用"]);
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
  const edit = (fields) => audit(patch, { revision: { episode: 1, shots: [{ shot: 2, ...fields }] } });
  await assert.rejects(edit({ trimStart: 4 }), /至少保留一帧/);
  await assert.rejects(edit({ trimStart: 1, visual: "更近" }), /不能与重拍/);
  const trim = await edit({ trimStart: 0.5, trimEnd: 0.25 });
  assert.equal(trim.maxVideoRequests, 0);
  assert.deepEqual(trim.revision.remake, []);
  assert.equal(trim.reviews[0].version, 3);
  const pendingTrim = (await status(trim)).episodes[0].shotReviews[1];
  assert(pendingTrim.plannedEdits.some((s) => s.includes("开头 0.5")));
  assert.equal(pendingTrim.appliedEdits.length, 0);
  await call("dramaProduce", trim.produceArgs);
  const recut = (await status(trim)).episodes[0];
  assert.equal(recut.version, 3);
  assert.deepEqual(recut.takes, updated.takes);
  assert.match(recut.previousCutLink, /V2/);
  assert.equal(recut.shotReviews[1].change, "本地剪辑");
  assert(recut.shotReviews[1].appliedEdits.some((s) => s.includes("开头 0.5")));
  assert.equal(recut.seconds, updated.seconds - 0.75);
  assert.equal(recut.shotReviews[2].at, 9.25);
  assert.equal((await edit({ trimStart: 0.5, trimEnd: 0.25 })).planId, trim.planId);
  assert.equal(readFileSync(ep.reviewPage, "utf8") === firstPage, true);
  assert.equal(body.length, 9);
  console.log("PASS V3 local trim, updated timeline, no extra generation or overwrite");
  const strict = await plan([], [shot([], "江水初亮"), { ...shot([], "接续江水"), followPrevious: true }], "auto");
  const review = await audit(strict, { referencePolicy: "review" });
  const paused = await call("dramaProduce", review.produceArgs);
  assert.equal(paused.phase, "新参考待确认");
  assert.equal(body.length, 10);
  await run(strict);
  assert.equal(body.length, 11);
  assert.equal((await status(strict)).episodes[0].completed, 2);
  console.log("PASS opt-in review, then resume without duplicating a finished shot");
  for (const [file, audio] of [["silent", "anullsrc"], ["moving", "sine=frequency=500"]]) {
    execFileSync(ffmpegPath, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=24",
      "-f", "lavfi", "-i", audio, "-t", "4", "-c:v", "libx264", "-c:a", "aac", join(root, file + ".mp4")],
      { windowsHide: true });
  }
  const quality = await call("dramaPlan", { title: "自动补拍", style: "写实", cast: [],
    episodes: [{ title: "测试", number: 1, shots: [shot([], "流动的星云"), shot([], "冻结的湖水")] }] });
  const approvedQC = await audit(quality);
  assert.equal(approvedQC.maxVideoRequests, 4);
  await call("dramaProduce", approvedQC.produceArgs);
  const qc = (await status(quality)).episodes[0];
  assert.equal(body.length, 15);
  assert.equal(qc.videoRequests.queued, 4);
  const [fixed, failed] = qc.shotReviews;
  assert.equal(fixed.attempts.length, 2);
  assert(fixed.attempts[0].problems.some((p) => p.includes("环境声")));
  assert.equal(fixed.attempts[1].selected, true);
  assert.equal(fixed.jobId, fixed.attempts[1].jobId);
  assert.equal(fixed.priority, false);
  assert.equal(failed.attempts.length, 2);
  assert.deepEqual(qc.unresolvedShots, [2]);
  assert.match(readFileSync(qc.reviewPage, "utf8"), /补拍与选片记录/);
  assert.deepEqual(JSON.parse(readFileSync(qc.report)).speechCheck.issues, []);
  const fresh = await audit(quality, { revision: { episode: 1, shots: [{ shot: 2 }] } });
  assert.equal(fresh.maxVideoRequests, 2);
  await run(quality);
  assert.equal(body.length, 15);
  console.log("PASS default retakes, silent-track recovery, exhausted budget and idempotent replay");
} catch (err) {
  console.error(err);
  throw err;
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
