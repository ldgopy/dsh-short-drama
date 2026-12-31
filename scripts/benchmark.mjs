// Run after npm run build. All rows and PCM are synthetic, with no network or user data.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "drama-bench-"));
process.env.DRAMA_HOME = root;
process.env.DRAMA_INSTANCE = "drama0123456789abcdef";
process.env.DRAMA_VIDEO_URL = "http://127.0.0.1:1";
process.env.DRAMA_VIDEO_MODEL = "MiniMax-H3";
delete process.env.DRAMA_VIDEO_TOKEN;
const { db, transaction } = await import("../lib/storage.js");
const { plan } = await import("../lib/contract.js");
const { save, readPlan } = await import("../lib/plans.js");
const { checklist } = await import("../lib/preflight.js");
const { matchRecording } = await import("../lib/performance.js");

// 上限按当前基线的数倍设定，只拦截数量级回归，不用于版本间精确比较。
const budgets = {
  "Preflight (100 shots, 500 previous plans, 5000 previous shots)": 2000,
  "Waveform alignment (15 s at 2 kHz)": 3000,
};

async function measure(label, run) {
  await run();
  const times = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    await run();
    times.push(performance.now() - start);
  }
  const median = times.sort((a, b) => a - b)[2];
  console.log(label, "median", median.toFixed(2), "ms");
  const budget = budgets[label];
  if (budget && median > budget) throw Error(`${label} 超出回归上限 ${budget} ms，实测 ${median.toFixed(2)} ms`);
}

try {
  const shots = Array.from({ length: 100 }, (_, i) => ({ seconds: 4, visual: "夜景 " + i }));
  const { planId } = await save(plan.parse({
    title: "性能测试", style: "写实", cast: [], episodes: [{ number: 1, title: "一", shots }],
  }));
  const series = readPlan(planId);
  const reference = await checklist(series, { planId });
  assert.equal(reference.report.maxVideoRequests, 200);
  transaction(() => {
    const addPlan = db.prepare("insert into dramaPlans values (?,?)");
    const addShot = db.prepare("insert into shots(key,spec,state) values (?,?,'ready')");
    for (let i = 0; i < 500; i++) addPlan.run("l" + i.toString(16).padStart(24, "0"), "{}");
    for (let i = 0; i < 5000; i++) {
      addShot.run(String(i), JSON.stringify({ id: "shot1", prompt: "旧镜头 " + i, generate: { seed: i } }));
    }
  });
  await measure("Preflight (100 shots, 500 previous plans, 5000 previous shots)", async () => {
    const { report } = await checklist(series, { planId });
    assert.equal(report.confirmation, reference.report.confirmation);
  });

  let seed = 17;
  const x = Int16Array.from({ length: 30000 }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return (seed >>> 17) - 16384;
  });
  const y = new Int16Array(x.length);
  y.set(x.subarray(0, -400), 400);
  await measure("Waveform alignment (15 s at 2 kHz)", () => {
    const result = matchRecording(x, y);
    assert.equal(result.drift, 0.2);
    assert.equal(result.matches.length, 73);
  });
} finally {
  db.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
