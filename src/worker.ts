import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { data, db } from "./storage.ts";
import { writeAtomic } from "./media.ts";
import { closeSpeech, review } from "./review.ts";
import { getJob, kick, mark, type Task } from "./jobs.ts";
import { download, poll, submit } from "./h3.ts";
import { concurrency } from "./shoot.ts";
import { render } from "./render.ts";
import { closeVisionModels } from "./visionModels.ts";
import type { Span } from "./spec.ts";
import { stamp } from "./times.ts";

// ACT: 独占独立 SQLite 文件的写锁，进程退出时自动释放。每台电脑只跑一条本地合成流水线。
const lock = new DatabaseSync(join(data, "worker.sqlite"));
try {
  lock.exec("begin immediate");
} catch (error) {
  if (String(error).includes("locked")) process.exit(0);
  throw error;
}
console.error("worker started", process.pid);
db.exec(
  "update shots set state='unknown',error='提交时被中断，请补录远端任务号' where state='submitting';" +
    "update jobs set state='waiting' where state='processing'",
);
const limit = concurrency();
async function advance(task: Task) {
  if (task.state === "queued") {
    db.prepare("update shots set state='submitting' where key=?").run(task.key);
    try {
      const id = await submit(JSON.parse(task.spec));
      stamp(task.key,"submitted");
      db.prepare("update shots set state='polling',remote=?,remoteState='submitted',checkedAt=? where key=?").run(
        id,
        Date.now(),
        task.key,
      );
    } catch (error) {
      db.prepare("update shots set state='unknown',error=? where key=?").run(String(error), task.key);
    }
    return;
  }
  try {
    if (task.state === "downloading") {
      await download(task.remote!, task.file);
      stamp(task.key,"downloaded");
      db.prepare(
        "update shots set state='ready',progress=100,remoteState='completed',error=null,attempts=0,due=0 where key=?",
      ).run(task.key);
      return;
    }
    const result = await poll(task.remote!);
    if (["failed", "canceled", "cancelled", "expired"].includes(result.status)) {
      db.prepare("update shots set state='failed',error=?,remoteState=?,checkedAt=? where key=?").run(
        JSON.stringify(result.error ?? result.status),
        result.status,
        Date.now(),
        task.key,
      );
      return;
    }
    const ready = result.status === "completed";
    if (ready) stamp(task.key,"completed");
    else if (["running","processing","in_progress"].includes(result.status)) stamp(task.key,"running");
    db.prepare(
      "update shots set state=?,progress=?,due=?,attempts=0,error=null,remoteState=?,checkedAt=? where key=?",
    ).run(
      ready ? "downloading" : "polling",
      Number(result.progress) || 0,
      ready ? 0 : Date.now() + 5000,
      result.status,
      Date.now(),
      task.key,
    );
  } catch (error) {
    if (task.state === "polling" && (error as { status?: number })?.status === 404 && task.attempts >= 3) {
      db.prepare("update shots set state='failed',remoteState='not_found',checkedAt=?,error=? where key=?").run(
        Date.now(), "远端任务查询返回 404。请核实服务和任务号，确认丢失后才可授权重新生成此镜。", task.key,
      );
      return;
    }
    db.prepare("update shots set state=?,error=?,attempts=attempts+1,due=? where key=?").run(
      task.attempts >= 7 ? "failed" : task.state,
      String(error),
      Date.now() + Math.min(60000, 2000 * 2 ** task.attempts),
      task.key,
    );
  }
}
let finished = false;
let polled = false;
// 下载独立串行执行，上一条传输时，下一条即可进入 H3 队列。
async function downloads() {
  for (;;) {
    const task = db.prepare("select * from shots where state='downloading' order by due,rowid limit 1").get() as
      | Task
      | undefined;
    if (!task && polled) return;
    if (task && task.due <= Date.now()) await advance(task);
    else await sleep(200);
  }
}
async function queue() {
  for (;;) {
    const active = db.prepare("select * from shots where state='polling' order by due").all() as Task[];
    const pending = db
      .prepare("select * from shots where state='queued' order by rowid limit ?")
      .all(Math.max(0, limit - active.length)) as Task[];
    if (finished && !active.length && !pending.length) {
      polled = true;
      break;
    }
    const batch = [...active.filter((t) => t.due <= Date.now()), ...pending].slice(0, limit);
    if (batch.length) await Promise.all(batch.map(advance));
    else await sleep(active.length ? 500 : 200);
  }
}
async function finish(id: number, job: ReturnType<typeof getJob>, complete: boolean) {
  const { plan, dir, tasks } = job;
  const files = new Map(plan.shots.map((s, i) => [s.id, tasks[i].file]));
  const fixes = new Map<string, Span[]>();
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, "plan.json"), JSON.stringify(plan, null, 2));
  if (plan.mode === "review" || plan.mode === "repair") {
    mark(id, "processing", null, "分析声音和画面");
    stamp(id,"reviewStart");
    const reports = await review(id, job);
    if (!complete) {
      mark(id, "waiting");
      return;
    }
    stamp(id,"reviewEnd");
    for (const report of reports) fixes.set(report.id, report.autoMute);
  }
  if (plan.mode === "export" || plan.mode === "repair") {
    mark(id, "processing", null, "合成 MP4");
    stamp(id,"exportStart");
    await render(plan, files, dir, fixes, (detail) => mark(id, "processing", null, detail));
    stamp(id,"exportEnd");
  }
  mark(id, "done");
}
async function local() {
  const reviewed = new Map<number, number>();
  let keepUntil = 0;
  for (;;) {
    const rows = db.prepare("select id from jobs where state='waiting' order by id").all();
    if (!rows.length && Date.now() >= keepUntil) break;
    let changed = false;
    for (const { id } of rows) {
      const job = getJob(Number(id));
      const { tasks, plan } = job;
      const ready = tasks.filter((t) => t.state === "ready").length;
      const complete = ready === tasks.length;
      const partial = (plan.mode === "review" || plan.mode === "repair") && ready > (reviewed.get(Number(id)) ?? 0);
      const bad = tasks.find((t) => ["failed", "unknown"].includes(t.state));
      if (bad) {
        mark(Number(id), "failed", bad.error);
        changed = true;
      } else if (complete || partial) {
        try {
          await finish(Number(id), job, complete);
          if (complete) reviewed.delete(Number(id));
          else reviewed.set(Number(id), ready);
          // 给选片、提取参考和下一镜入队留时间。制作停止后释放模型。
          keepUntil = Date.now() + 8000;
        } catch (error) {
          mark(Number(id), "failed", String(error));
        }
        changed = true;
      }
    }
    if (!changed) await sleep(200);
  }
}
// 等待本地导出时也继续轮询远端。
await Promise.all([
  queue(),
  downloads(),
  local().then(() => {
    finished = true;
  }),
]);
closeSpeech();
await closeVisionModels();
lock.close();
kick();
db.close();
