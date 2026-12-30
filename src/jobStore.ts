import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Episode } from "./spec.ts";
import { db, output } from "./storage.ts";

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

const jobById = db.prepare("select * from jobs where id=?");
const jobTasks = db.prepare("select s.* from json_each(?) k join shots s on s.key=k.value order by k.key");
const updateJob = db.prepare("update jobs set state=?,error=?,detail=? where id=?");
const taskById = db.prepare(`
  select s.* from jobs j join json_each(j.plan,'$.shots') c
    join shots s on s.key=json_extract(j.keys,'$['||c.key||']')
  where j.id=? and json_extract(c.value,'$.id')=?
`);
// data_version covers other connections, total_changes includes the current worker.
const revision = db.prepare("select data_version || '/' || total_changes() as value from pragma_data_version");
export function jobRevision() {
  return revision.get()!.value;
}

export function getJob(id: number) {
  const row = jobById.get(id) as Job | undefined;
  if (!row) throw Error("任务不存在");
  const plan: Episode = JSON.parse(row.plan);
  for (const shot of plan.shots) {
    shot.quality ??= "light";
    shot.speakers ??= [];
    shot.faceRefs ??= {};
  }
  const tasks = jobTasks.all(row.keys) as Task[];
  if (tasks.length !== plan.shots.length) throw Error("任务缺少镜头记录 " + id);
  const dir = join(output, plan.name + "V" + id);
  return { row, plan, tasks, dir };
}

export function mark(id: number, state: string, error: string | null = null, detail: string | null = null) {
  updateJob.run(state, error, detail, id);
}

export function findTask(job: number, shot: string) {
  return taskById.get(job, shot) as Task | undefined;
}
export function sourceTask(job: number, shot: string) {
  const task = findTask(job, shot);
  if (task?.state !== "ready" || !existsSync(task.file)) throw Error("镜头不存在、缺失或尚未就绪 " + shot);
  return task;
}
