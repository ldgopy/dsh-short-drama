import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { home } from "./resources.ts";

export const root = home;
const instance = process.env.DRAMA_INSTANCE ?? "";
if (instance && !/^drama[a-f0-9]{16}$/.test(instance)) throw Error("制作实例标识无效");
export const data = join(root, "data", instance);
export const output = join(root, "output", instance);
for (const dir of [data, output, join(data, "assets"), join(data, "shots"), join(data, "reviews")])
  mkdirSync(dir, { recursive: true });
export const db = new DatabaseSync(join(data, "jobs.sqlite"));
export const promptLength = "case when json_valid(spec) then length(json_extract(spec,'$.prompt')) end";
db.exec("pragma busy_timeout=10000; pragma journal_mode=WAL; pragma synchronous=FULL;");
db.exec(`
  create table if not exists shots (key text primary key, spec text, file text, state text, remote text, remoteState text, checkedAt integer, progress real default 0, error text, attempts integer default 0, due integer default 0);
  create table if not exists jobs (id integer primary key, signature text unique, plan text, keys text, state text, error text, detail text, created text default current_timestamp);
  create table if not exists assets (name text primary key, info text not null);
  create table if not exists mediaInfo(file text primary key, size integer, mtime real, info text);
  create table if not exists scans(file text primary key, size integer, mtime real, result text);
  create table if not exists pictures (key text primary key,file text,size integer,mtime real);
  create table if not exists dramaPlans (id text primary key, state text not null);
  create table if not exists productionTimes (id text, event text, stamp integer, primary key(id,event));
  create index if not exists jobsByState on jobs(state);
  create index if not exists shotsByStateDue on shots(state,due);
  create index if not exists shotsByPromptLength on shots(${promptLength});
`);

export function transaction<T>(fn: () => T) {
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
