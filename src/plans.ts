import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { hash } from "./content.ts";
import { data, db } from "./storage.ts";
import { plan, type Script } from "./contract.ts";
import { validate, type Reference } from "./story.ts";
import type { Take } from "./edit.ts";

export type Progress = {
  takes: Take[];
  attempts: Take[];
  videoRequests?: { queued: number; reused: number; replacements?: number };
  current?: number;
  exportJob?: number;
  video?: string;
  duration?: number;
  review?: string[];
};
export type Series = {
  script: Script;
  refs: [string, Reference][];
  episodes: Record<string, Progress>;
  phase: string;
  error?: string;
};

export function readPlan(id: string): Series {
  const row = db.prepare("select state from dramaPlans where id=?").get(id);
  if (!row) throw Error("当前视频服务下找不到计划 " + id + "，请检查计划号和视频服务配置");
  const series: Series = JSON.parse(String(row.state));
  series.script = plan.parse(series.script);
  return series;
}
export function writePlan(id: string, series: Series) {
  db.prepare("update dramaPlans set state=? where id=?").run(JSON.stringify(series), id);
}

export function save(script: Script) {
  script.episodes.sort((a, b) => a.number - b.number);
  const notes = validate(script);
  const prior = script.continueFrom ? readPlan(script.continueFrom) : undefined;
  script.quality ??= "light";
  const refs = prior?.refs.filter(([name]) =>
    [script.cast, script.objects].some((list, i) => list.some((r) => r.name === name) &&
      [prior.script.cast, prior.script.objects][i].some((r) => r.name === name))) ?? [];
  const planId = (script.backend === "cloud" ? "c" : "l") + hash([script, refs, process.env.DRAMA_INSTANCE]).slice(0, 24);
  const series: Series = { script, refs, episodes: {}, phase: "已规划" };
  db.prepare("insert or ignore into dramaPlans values (?,?)").run(planId, JSON.stringify(series));
  return {
    planId, title: script.title, backend: script.backend, videoProvider: script.videoProvider, videoModel: script.videoModel,
    quality: script.quality, inherited: refs.map(([name]) => name),
    episodes: script.episodes.map((s) => ({
      number: s.number, title: s.title, shots: s.shots.length,
      secondsBeforeEditing: 2 + s.shots.reduce((sum, shot) => sum + shot.seconds, 0),
      maxVideoRequests: s.shots.length * (1 + script.retakes),
    })),
    notes, submitted: false,
  };
}

// 任务锁由单独的 SQLite 连接持有，退出自动释放，不阻塞渲染进程写入制作库。
export function lockPlan(id: string) {
  const file = new DatabaseSync(join(data, id + ".sqlite"));
  try {
    file.exec("begin immediate");
    return file;
  } catch (err) {
    file.close();
    if (!String(err).includes("locked")) throw err;
  }
}
