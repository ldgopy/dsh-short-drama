import { existsSync, openSync, closeSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { asset, data, db, hash, output, root } from "./media.ts";
import { host, parameters, poll, workerEnvironment } from "./h3.ts";
import { clips, unique, type Episode, type SubmitOptions } from "./spec.ts";
import { readReviews } from "./dialogue.ts";
import { captions } from "./render.ts";
import { layout, metadata } from "./timeline.ts";

db.exec(
  "create table if not exists shots (key text primary key, spec text, file text, state text, remote text, remoteState text, checkedAt integer, progress real default 0, error text, attempts integer default 0, due integer default 0);" +
    "create table if not exists jobs (id integer primary key, signature text unique, plan text, keys text, state text, error text, detail text, created text default current_timestamp)",
);
export type Task = {
  remoteState: string | null;
  checkedAt: number | null;
  key: string;
  spec: string;
  file: string;
  state: string;
  remote: string | null;
  progress: number;
  error: string | null;
  attempts: number;
  due: number;
};
type Job = {
  id: number;
  plan: string;
  keys: string;
  state: string;
  error: string | null;
  detail: string | null;
  created: string;
};
export function getJob(id: number) {
  const row = db.prepare("select * from jobs where id=?").get(id) as Job | undefined;
  if (!row) throw Error("任务不存在");
  const plan: Episode = JSON.parse(row.plan);
  for (const shot of plan.shots) {
    shot.quality ??= "light";
    shot.speakers ??= [];
    shot.faceRefs ??= {};
  }
  const tasks = db
    .prepare("select s.* from json_each(?) k join shots s on s.key=k.value order by k.key")
    .all(row.keys) as Task[];
  if (tasks.length !== plan.shots.length) throw Error("任务缺少镜头记录 " + id);
  const dir = join(output, plan.name + "V" + id);
  return { row, plan, tasks, dir };
}
export async function waitForStatus(
  id: number,
  detail: boolean,
  seconds: number,
  waitFor: "progress" | "ready" | "review" | "done",
) {
  const until = Date.now() + seconds * 1000;
  const initial = status(id, detail);
  let latest = initial;
  const changed = (value: typeof initial) => {
    if (waitFor === "done") return "";
    if (waitFor === "ready") return value.ready;
    if (waitFor === "review") return value.reviewed;
    return JSON.stringify([
      value.state,
      value.detail,
      value.reviewed,
      value.shots.map((s) => [s.state, s.remoteState, s.progress, s.error]),
    ]);
  };
  if (
    (waitFor === "ready" && initial.ready === initial.total) ||
    (waitFor === "review" && initial.reviewed === initial.total)
  )
    return initial;
  const previous = changed(initial);
  while (Date.now() < until && ["waiting", "processing"].includes(latest.state)) {
    const remote = latest.shots.some((s) => s.state === "polling");
    await sleep(Math.min(remote ? 1000 : 200, until - Date.now()));
    latest = status(id, detail);
    if (changed(latest) !== previous) break;
  }
  return latest;
}
export function status(id: number, detail = false) {
  const { row, plan, tasks, dir } = getJob(id);
  const report = join(dir, "review.json");
  const exportPath = join(dir, "export.json");
  const summary = existsSync(exportPath) ? JSON.parse(readFileSync(exportPath, "utf8")) : undefined;
  if (summary && !detail) delete summary.segments;
  const video = join(dir, "final.mp4");
  const review = readReviews(dir);
  const byId = new Map(review?.map((r) => [r.id, r]));
  const readyFiles = tasks.map((t) => (t.state === "ready" && existsSync(t.file) ? t.file : undefined));
  return {
    jobId: id,
    name: plan.name,
    mode: plan.mode,
    ready: readyFiles.filter(Boolean).length,
    total: tasks.length,
    reviewed: byId.size,
    state: row.state,
    error: row.error,
    detail: row.detail,
    created: row.created,
    exportInfo: summary,
    video: existsSync(video) ? video : undefined,
    report: existsSync(report) ? report : undefined,
    review: detail ? review : undefined,
    plan: detail ? plan : undefined,
    shots: tasks.map((t, i) => ({
      id: plan.shots[i].id,
      state: t.state,
      remoteId: t.remote ?? undefined,
      progress: t.progress,
      remoteState: t.remoteState ?? undefined,
      checkedAt: t.checkedAt ? new Date(t.checkedAt).toISOString() : undefined,
      retryAt: t.attempts && ["downloading", "polling"].includes(t.state) ? new Date(t.due).toISOString() : undefined,
      error: t.error ?? undefined,
      flags: byId.get(plan.shots[i].id)?.flags,
      autoMute: byId.get(plan.shots[i].id)?.autoMute,
      file: readyFiles[i],
    })),
  };
}
function validate(plan: Episode) {
  unique(plan.shots, (s) => s.id);
  const ids = new Set(plan.shots.map((s) => s.id));
  const timeline = clips(plan);
  for (const c of timeline) {
    if (!ids.has(c.shot) || (c.audioShot && !ids.has(c.audioShot))) throw Error("时间线引用了不存在的镜头 " + c.shot);
  }
  for (const s of plan.shots) {
    for (const person of s.people) asset(person, "image");
    for (const prop of s.props) asset(prop.image, "image");
  }
}

function transaction<T>(fn: () => T) {
  db.exec("begin immediate");
  try {
    const result = fn();
    db.exec("commit");
    return result;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}
export async function enqueue(plan: Episode, options: SubmitOptions = {}) {
  validate(plan);
  const files = new Map<string, string>();
  const lookup = db.prepare("select * from shots where key=?");
  const entries = plan.shots.map((s) => {
    const local = s.asset ? asset(s.asset, "video").file : undefined;
    const source = s.from && sourceTask(s.from.jobId, s.from.shot);
    const key = source?.key ?? hash(local ?? [host, s.remoteId ?? parameters(s)]);
    const task = source ?? (lookup.get(key) as Task | undefined);
    const file = task?.file ?? local ?? join(data, "shots", "shot" + key + ".mp4");
    let action = "reuse";
    if (task?.state === "ready" && !existsSync(file)) {
      if (!task.remote) throw Error("缺少本地文件 " + s.id);
      action = "download";
    } else if (task && task.state !== "ready") {
      action = task.state;
    } else if (!task && !local) {
      action = s.remoteId ? "download" : "generate";
    }
    if (action === "reuse") files.set(s.id, file);
    return { key, s, local, file, action };
  });
  const media = await metadata(plan, files);
  const timing = layout(plan, media);
  for (const audio of new Set(timing.effects.map((e) => e.audio))) if (audio) asset(audio, "audio");
  captions({ ...plan, subtitles: timing.subtitles }, timing.titleAt);
  const keys = entries.map((e) => e.key);
  const changedCut = plan.timeline?.some(
    (c, i) => c.start !== timing.timeline[i].start || (c.end != null && c.end !== timing.timeline[i].end),
  );
  // 新规则重新评估旧素材。视频缓存键保持不变，已有成片不覆盖。
  const signature = hash(plan.mode === "review" ? [plan, keys, "review2"] : changedCut ? [plan, keys, "edit2"] : [plan, keys]);
  const pending = entries.filter((e) => e.action === "generate");
  const newRequests = new Set(pending.map((e) => e.key)).size;
  if (options.reuseOnly && newRequests)
    throw Error("只复用模式禁止提交 H3，新镜头 " + pending.map((e) => e.s.id).join("、"));
  let queued = 0;
  const id = transaction(() => {
    for (const { key, s, file, local, action } of entries) {
      if (s.from) continue;
      if (local || action === "generate" || s.remoteId) {
        const inserted = db.prepare("insert or ignore into shots(key,spec,file,state,remote,progress) values (?,?,?,?,?,?)").run(
          key,
          JSON.stringify(s),
          file,
          local ? "ready" : s.remoteId ? "polling" : "queued",
          s.remoteId ?? null,
          local ? 100 : 0,
        );
        if (action === "generate" && inserted.changes) queued++;
      }
      if (action === "download" && !existsSync(file))
        db.prepare("update shots set state='downloading',due=0 where key=? and state='ready'").run(key);
    }
    db.prepare("insert or ignore into jobs(signature,plan,keys,state) values (?,?,?,'waiting')").run(
      signature,
      JSON.stringify(plan),
      JSON.stringify(keys),
    );
    const row = db.prepare("select id,state from jobs where signature=?").get(signature)!;
    const jobId = Number(row.id);
    if (row.state === "done" && plan.mode === "review" && entries.some((e) => e.action !== "reuse"))
      mark(jobId, "waiting");
    return jobId;
  });
  kick();
  return { ...status(id), queued };
}
export function mark(id: number, state: string, error: string | null = null, detail: string | null = null) {
  db.prepare("update jobs set state=?,error=?,detail=? where id=?").run(state, error, detail, id);
}
// 仅显式授权的单镜调用此入口。远端已恢复时交给普通续作，超时和鉴权错误均不能重发。
export async function replaceLost(id: number, remoteId: string) {
  const { tasks, row, plan } = getJob(id);
  const task = tasks[0];
  if (row.state !== "failed" || tasks.length !== 1 || !plan.shots[0].generate ||
      task.state !== "failed" || task.remoteState !== "not_found" || task.remote !== remoteId || existsSync(task.file))
    throw Error("当前镜头不符合重发条件，请重新查询制作进度");
  try {
    await poll(remoteId);
    return false;
  } catch (error) {
    if ((error as { status?: number })?.status !== 404) throw error;
  }
  transaction(() => {
    const result = db.prepare(
      "update shots set state='queued',remote=null,remoteState=null,checkedAt=null,progress=0,attempts=0,due=0,error=null " +
      "where key=? and remote=? and state='failed' and remoteState='not_found'",
    ).run(task.key, remoteId);
    if (!result.changes) throw Error("镜头状态已改变，未重复提交");
    mark(id, "waiting");
  });
  kick();
  return true;
}
export function resume(id: number, attach?: { shot: string; remoteId: string }) {
  transaction(() => {
    const { tasks, plan, row, dir } = getJob(id);
    if (attach) {
      const task = tasks[plan.shots.findIndex((s) => s.id === attach.shot)];
      if (task?.state !== "unknown") throw Error("只可为提交结果未知的镜头补录 H3 任务号");
      db.prepare("update shots set remote=?,state='polling',due=0,error=null where key=?").run(
        attach.remoteId,
        task.key,
      );
    }
    for (const t of tasks) {
      if (t.state === "failed" && t.remote)
        db.prepare("update shots set state='polling',attempts=0,due=0,error=null where key=?").run(t.key);
      if (t.state === "ready" && !existsSync(t.file) && t.remote)
        db.prepare("update shots set state='downloading',attempts=0,due=0 where key=?").run(t.key);
    }
    if (
      row.state === "failed" ||
      (row.state === "done" && ["export", "repair"].includes(plan.mode) && !existsSync(join(dir, "final.mp4")))
    )
      mark(id, "waiting");
  });
  kick();
  return status(id);
}
export function sourceTask(job: number, shot: string) {
  const task = db
    .prepare(
      "select s.* from jobs j join json_each(j.plan,'$.shots') c join shots s on s.key=json_extract(j.keys,'$['||c.key||']') where j.id=? and json_extract(c.value,'$.id')=?",
    )
    .get(job, shot) as Task | undefined;
  if (task?.state !== "ready" || !existsSync(task.file)) throw Error("镜头不存在、缺失或尚未就绪 " + shot);
  return task;
}
export function kick() {
  if (
    !db
      .prepare(
        "select 1 from jobs where state in ('waiting','processing') union all select 1 from shots where state in ('queued','submitting','polling','downloading') limit 1",
      )
      .get()
  )
    return;
  const lock = new DatabaseSync(join(data, "worker.sqlite"));
  try {
    lock.exec("begin immediate");
  } catch (error) {
    if (String(error).includes("locked")) return;
    throw error;
  } finally {
    lock.close();
  }
  const log = openSync(join(data, "worker.log"), "a");
  try {
    const child = spawn(process.execPath, [join(import.meta.dirname, "worker.js")], {
      cwd: root,
      env: workerEnvironment(),
      windowsHide: true,
      detached: true,
      stdio: ["ignore", log, log],
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}
