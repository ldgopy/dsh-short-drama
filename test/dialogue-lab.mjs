// Offline replay of an H3 experiment folder. Use a dedicated DRAMA_HOME with the QC resources.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

assert(process.env.DRAMA_HOME && process.argv[2], "Specify a test DRAMA_HOME and experiment folder");
const dir = resolve(process.argv[2]);
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
process.env.DRAMA_INSTANCE =
  "drama" +
  createHash("sha256")
    .update("offline-" + dir)
    .digest("hex")
    .slice(0, 16);
delete process.env.DRAMA_VIDEO_TOKEN;
delete process.env.DRAMA_VIDEO_URL;
const { enqueue, waitForStatus } = await import("../lib/jobs.js");
const { episode } = await import("../lib/spec.js");
const { register } = await import("../lib/media.js");
const { evaluate } = await import("../lib/edit.js");
const { closeLips } = await import("../lib/performance.js");
const { output } = await import("../lib/storage.js");
const jobs = [];
for (const [name, m] of Object.entries(manifest)) {
  const file = await register(undefined, join(dir, name + ".mp4"));
  const audio = m.ref && (await register(undefined, join(dir, m.ref + ".wav")));
  const people = name.startsWith("pair") ? ["左", "右"] : ["主角"];
  const lines = m.shot.dialogue.map((text, i) => ({ who: people[i] ?? people[0], text }));
  const scene = {
    people,
    lines,
    visual: name.startsWith("cry") ? "哭泣" : name.startsWith("anger") ? "争吵" : "同框近景",
    objects: [],
    seconds: 6,
  };
  const shot = {
    id: name,
    asset: file.name,
    prompt: m.shot.prompt,
    dialogue: m.shot.dialogue,
    speakers: lines.map((l) => ({ who: l.who, voices: audio && people.length === 1 ? [audio.name] : [] })),
  };
  const job = await enqueue(episode.parse({ name: "offlineLab", mode: "review", shots: [shot] }), { reuseOnly: true });
  jobs.push({ name, id: job.jobId, scene, track: audio ? { mode: "drive", speech: audio.name } : { mode: "native" } });
}
const results = {};
for (const j of jobs) {
  const status = await waitForStatus(j.id, false, 1200, "done");
  assert.equal(status.state, "done", status.error);
  const t = await evaluate(j.id, j.scene, new Map(), false, "light", j.track);
  results[j.name] = t;
  console.log(j.name, t.retake, t.performance?.method, t.performance?.timing?.drift, t.problems.join(" / "));
  writeFileSync(join(output, "regression.json"), JSON.stringify(results, null, 2));
}
closeLips();
if (results.soloEarly && results.soloShifted) {
  assert(Math.abs(results.soloEarly.performance.timing.drift - 1.9) < 0.05);
  assert(results.soloShifted.performance.timing.drift < 0.05);
  assert.equal(results.soloShifted.retake, false);
  assert.equal(results.angerDriveText.retake, false);
  assert.equal(results.pairStructured.retake, false);
  for (const n of ["soloDrive", "angerDrive", "cryDrive", "pairDriveText", "pairFrame"])
    assert.equal(results[n].retake, true, n);
}
console.log("OK", jobs.length, output);
