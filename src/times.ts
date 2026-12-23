import { db } from "./storage.ts";

type Event =
  | "queued"
  | "submitted"
  | "running"
  | "completed"
  | "downloaded"
  | "reviewStart"
  | "reviewEnd"
  | "exportStart"
  | "exportEnd";
db.exec("create table if not exists productionTimes (id text, event text, stamp integer, primary key(id,event))");
const insert = db.prepare("insert or ignore into productionTimes values (?,?,?)");
const read = db.prepare("select event,stamp from productionTimes where id=? or id=?");
export function stamp(id: number | string, event: Event) {
  insert.run(String(id), event, Date.now());
}
export function times(job: number, key?: string) {
  const rows = read.all(String(job), key ?? "");
  if (!rows.length) return;
  const t = Object.fromEntries(rows.map((r) => [String(r.event), Number(r.stamp)]));
  // A server might jump straight to "completed". Keep queue/inference unknown in that case.
  function elapsed(a: Event, b: Event) {
    return t[b] >= t[a] ? +((t[b] - t[a]) / 1000).toFixed(2) : undefined;
  }
  return {
    queueSeconds: elapsed("queued", "running"),
    generationSeconds: elapsed("running", "completed"),
    remoteSeconds: elapsed("submitted", "completed"),
    downloadSeconds: elapsed("completed", "downloaded"),
    reviewSeconds: elapsed("reviewStart", "reviewEnd"),
    exportSeconds: elapsed("exportStart", "exportEnd"),
  };
}
