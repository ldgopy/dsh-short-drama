// Replay a real shot with audible speech. Never submit a generation request.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
assert(process.env.DRAMA_HOME && process.argv[2], "Specify a DRAMA_HOME with light models and the experiment folder");
const dir = resolve(process.argv[2]);
process.env.DRAMA_VIDEO_URL = "http://127.0.0.1:1";
process.env.DRAMA_VIDEO_MODEL = "mock";
delete process.env.DRAMA_VIDEO_TOKEN;
process.env.DRAMA_INSTANCE =
  "drama" +
  createHash("sha256")
    .update("narration-" + dir)
    .digest("hex")
    .slice(0, 16);
const { register, asset } = await import("../lib/media.js");
const { save, readPlan, writePlan } = await import("../lib/plans.js");
const { plan } = await import("../lib/contract.js");
const { episode } = await import("../lib/spec.js");
const { evaluate, assemble } = await import("../lib/edit.js");
const { enqueue, waitForStatus, status } = await import("../lib/jobs.js");
const { fork } = await import("../lib/revision.js");
const { checklist } = await import("../lib/preflight.js");
const { start } = await import("../lib/production.js");
const { waveform } = await import("../lib/performance.js");
const { planId } = await save(
  plan.parse({
    title: "试配",
    style: "电影",
    cast: [{ name: "旁白", look: "画外", voice: "男声" }],
    episodes: [
      {
        number: 1,
        title: "录音",
        shots: [
          {
            seconds: 7,
            visual: "室内人物抬头，闭口",
            people: [],
            lines: [{ who: "旁白", text: "我就想听他说一句，小陈，你干得不错。" }],
            dialogueAudio: join(dir, "Solo.wav"),
          },
        ],
      },
    ],
  }),
);
const series = readPlan(planId),
  story = series.script.episodes[0];
const src = await register(undefined, join(dir, "angerNative.mp4"));
const job = await enqueue(
  episode.parse({ name: "dub", mode: "review", shots: [{ id: "shot1", asset: src.name, dialogue: [] }] }),
  { reuseOnly: true },
);
const ready = await waitForStatus(job.jobId, false, 600, "done");
assert.equal(ready.state, "done", ready.error);
const track = series.sound[1].shots[0];
const take = await evaluate(job.jobId, story.shots[0], new Map(), false, "light", track);
assert.equal(take.volume, 0);
assert(!take.problems.some((p) => /语音|台词|混读/.test(p)));
const spec = await assemble("dub", series.script, story, [take], series.sound[1]);
assert(spec.timeline[0].speechWindows.length);
const cut = await enqueue(spec, { reuseOnly: true });
await waitForStatus(cut.jobId, false, 600, "done");
const exported = status(cut.jobId, true);
assert.equal(exported.state, "done", exported.error);
const match = await waveform(exported.video, asset(track.speech, "audio").file);
assert(match.coverage > 0.8 && Math.abs(match.drift - 2) < 0.05, JSON.stringify(match));
console.log("PASS clean dub and timing", match.coverage, exported.exportInfo.speechCheck.issues);
series.episodes[1] = { order: [0], takes: [take], attempts: [], exportJob: cut.jobId, video: exported.video };
writePlan(planId, series);
const before = readFileSync(exported.video);
const patch = {
  episode: 1,
  shots: [
    {
      shot: 1,
      dialogueAudio: join(dir, "Anger.wav"),
      lines: [{ who: "旁白", text: "你凭什么替我做决定？我说过，我不走！" }],
    },
  ],
};
const child = await fork(planId, series, patch);
const revised = readPlan(child);
const { report } = await checklist(revised, { planId: child });
assert.equal(report.maxVideoRequests, 0);
assert.deepEqual(revised.revision.remake, []);
assert.notEqual(revised.sound[1].shots[0].speech, track.speech);
await start(report.produceArgs);
const after = readPlan(child).episodes[1];
assert(existsSync(after.video));
assert.equal(after.takes[0].jobId, take.jobId);
assert.notEqual(after.video, exported.video);
assert.deepEqual(readFileSync(exported.video), before);
const changed = await waveform(after.video, join(dir, "Anger.wav"));
assert(changed.coverage > 0.8);
console.log("PASS V2 local narration, no H3, V1 preserved", after.video);
