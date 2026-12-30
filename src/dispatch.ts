import { setTimeout as sleep } from "node:timers/promises";
import { db } from "./storage.ts";
import type { Task } from "./jobStore.ts";

const due = db.prepare("select * from shots where state='polling' and due<=? order by due,rowid limit ?");
const active = db.prepare("select count(*) n from shots where state in ('polling','submitting')");
const queued = db.prepare("select * from shots where state='queued' order by rowid limit 1");

// The worker holds the exclusive worker lock. Claim a submission synchronously
// before yielding, and keep each poll exclusive until its HTTP request settles.
// A slow request occupies only its own slot. Downloads use a separate queue.
export async function dispatch(limit: number, advance: (task: Task) => Promise<void>, finished: () => boolean) {
  const busy = new Set<string>();
  async function run() {
    for (;;) {
      const polls = due.all(Date.now(), limit) as Task[];
      let task = polls.find((t) => !busy.has(t.key));
      const count = Number(active.get()!.n);
      if (!task && count < limit) task = queued.get() as Task | undefined;
      if (!task) {
        if (finished() && !count) return;
        await sleep(200);
        continue;
      }
      busy.add(task.key);
      try {
        await advance(task);
      } finally {
        busy.delete(task.key);
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, run));
}
