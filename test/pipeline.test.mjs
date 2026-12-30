import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "drama-pipeline-"));
process.env.DRAMA_HOME = root;
process.env.DRAMA_INSTANCE = "drama0123456789abcdef";
process.env.DRAMA_VIDEO_URL = "http://127.0.0.1:1";
process.env.DRAMA_VIDEO_MODEL = "MiniMax-H3";
delete process.env.DRAMA_VIDEO_TOKEN;
const { db, data } = await import("../lib/storage.js");
const { dispatch } = await import("../lib/dispatch.js");
const { jobRevision } = await import("../lib/jobStore.js");
const { resolveShot } = await import("../lib/shotCache.js");
const { hash } = await import("../lib/content.js");
const { host, parameters } = await import("../lib/h3.js");
const { matchRecording } = await import("../lib/performance.js");
after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test("job revision sees writes from both the worker and a second connection", () => {
  const other = new DatabaseSync(join(data, "jobs.sqlite"));
  try {
    const start = jobRevision();
    db.exec("insert into jobs(state) values ('done')");
    const local = jobRevision();
    assert.notEqual(local, start);
    assert.equal(jobRevision(), local);
    other.exec("insert into jobs(state) values ('done')");
    assert.notEqual(jobRevision(), local);
  } finally {
    other.close();
  }
});

test("a stalled poll cannot block the next submission or start a duplicate", { timeout: 5000 }, async () => {
  const state = db.prepare("update shots set state=? where key=?");
  db.exec("insert into shots(key,state) values ('slow','polling'),('a','queued'),('b','queued')");
  const gate = Promise.withResolvers();
  const events = [];
  await dispatch(2, async ({ key, state: phase }) => {
    events.push([key, phase]);
    if (phase === "queued") state.run("submitting", key);
    const count = db.prepare("select count(*) n from shots where state in ('submitting','polling')").get().n;
    assert(count <= 2);
    if (key === "slow") await gate.promise;
    if (key === "b" && phase === "polling") gate.resolve();
    state.run(phase === "queued" ? "polling" : "ready", key);
  }, () => true);
  assert.deepEqual(events, [
    ["slow", "polling"], ["a", "queued"], ["a", "polling"], ["b", "queued"], ["b", "polling"],
  ]);
  db.exec("delete from shots");
});

test("legacy seed lookup checks the entire request, attempt and plan, including key-only rows", () => {
  const id = "l" + "1".repeat(24);
  const seed = parseInt(hash([id, 1, 0, 0]).slice(0, 7), 16);
  const shot = { id: "shot1", prompt: "晨光🌅", generate: { images: [], voices: [], seed, duration: 4, steps: 32 } };
  const key = hash([host, parameters(shot)]);
  const lookup = (changes = {}, attempt = 0) => resolveShot({
    ...shot, generate: { ...shot.generate, seed: 42, ...changes },
  }, [1, 0, attempt]);
  db.prepare("insert into shots(key,spec,state) values (?,?,'ready')").run(key, JSON.stringify(shot));
  assert.equal(lookup().cached, false);
  db.prepare("insert into dramaPlans values (?, '{}')").run(id);
  assert.equal(lookup({ duration: 5 }).cached, false);
  assert.equal(lookup({}, 1).cached, false);
  const found = lookup();
  assert.equal(found.cached, true);
  assert.equal(found.shot.generate.seed, seed);
  assert.deepEqual(found.request, parameters(shot));
  assert.equal(resolveShot({ ...shot, generate: { ...shot.generate, seed: 42 } }).cached, false);
  db.prepare("update shots set spec=null where key=?").run(key);
  assert.equal(lookup().cached, true);
});

// Deliberately exhaustive oracle for small clips. It includes weak competing
// peaks that fall below the acceptance threshold but still invalidate a match.
function exhaustive(x, y, rate) {
  const size = Math.round(rate * 0.3), step = Math.round(rate * 0.2);
  const matches = [];
  const round = (v) => +v.toFixed(3);
  function center(s) {
    const mean = s.reduce((a, b) => a + b, 0) / size;
    const values = Array.from(s, (n) => n - mean);
    return { values, power: values.reduce((a, b) => a + b ** 2, 0) };
  }
  for (let i = 0; i + size <= x.length; i += step) {
    const a = center(x.subarray(i, i + size));
    if (a.power < size * 90 ** 2) continue;
    const scores = [];
    for (let j = Math.max(0, i - rate * 3); j <= i + rate * 3 && j + size <= y.length; j++) {
      const b = center(y.subarray(j, j + size));
      if (b.power < size * 50 ** 2) continue;
      const dot = a.values.reduce((sum, n, k) => sum + n * b.values[k], 0);
      scores.push({ j, v: Math.abs(dot) / Math.sqrt(a.power * b.power) });
    }
    const best = scores.sort((a, b) => b.v - a.v)[0];
    if (!best || best.v < 0.83 || scores.some(({ v, j }) =>
      v >= best.v - 0.025 && Math.abs(j - best.j) > 0.08 * rate)) continue;
    matches.push({ at: round((i + size / 2) / rate), offset: round((best.j - i) / rate), correlation: round(best.v) });
  }
  return matches;
}

test("bounded correlation agrees with exhaustive search on offsets, polarity, noise, ties and silence", () => {
  for (const rate of [100, 127]) {
    const x = Int16Array.from({ length: rate * 2 }, (_, i) => Math.sin(i * i * 0.128) * 12000);
    const shifted = new Int16Array(rate * 3);
    shifted.set(x.map((v, i) => 5000 - v + Math.cos(i) * 3500), 27);
    for (const y of [shifted, Int16Array.from([...x, ...x]), x.subarray(21), new Int16Array(120)]) {
      assert.deepEqual(matchRecording(x, y, rate).matches, exhaustive(x, y, rate));
    }
  }
  assert.throws(() => matchRecording(new Int16Array(), new Int16Array(), 0), /采样率/);
});
