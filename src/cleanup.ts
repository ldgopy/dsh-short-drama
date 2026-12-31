import { existsSync, readdirSync, rmSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { hash } from "./content.ts";
import { data, db, output } from "./storage.ts";

const DAY = 86400000;
const LOG_LIMIT = 8 * 1024 * 1024;

type Group = {
  name: string;
  label: string;
  path: string;
  files: number;
  bytes: number;
  reclaimable: { files: number; bytes: number };
  samples: string[];
};

// 制作库、素材库和成片缓存里登记的路径一律保留，即使文件已不在原处。
function protectedPaths() {
  const keep = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && (value.startsWith(data) || value.startsWith(output))) keep.add(value);
  };
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value && typeof value === "object") return Object.values(value).forEach(walk);
    add(value);
  };
  for (const row of db.prepare("select file from shots where file is not null").all() as { file: string }[]) add(row.file);
  for (const row of db.prepare("select info from assets").all() as { info: string }[]) {
    try { add(JSON.parse(row.info).file); } catch { /* 旧记录格式异常时按未登记处理 */ }
  }
  for (const row of db.prepare("select file from pictures").all() as { file: string }[]) add(row.file);
  for (const row of db.prepare("select state from dramaPlans").all() as { state: string }[]) {
    try { walk(JSON.parse(row.state)); } catch { /* 计划状态损坏时不据此放宽保护 */ }
  }
  const dirs = new Set<string>();
  for (const row of db.prepare("select id, plan from jobs").all() as { id: number; plan: string }[]) {
    try { dirs.add(join(output, JSON.parse(row.plan).name + "V" + row.id)); } catch { /* 忽略损坏的任务记录 */ }
  }
  return { files: keep, dirs };
}

const size = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;
const mtime = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

// 任务目录按内容累计，避免只算目录项本身。
function bytesOf(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) total += bytesOf(join(path, entry.name));
  return total;
}

function group(name: string, label: string, dir: string, entries: string[], reclaim: (path: string) => boolean): Group {
  const result: Group = { name, label, path: dir, files: 0, bytes: 0, reclaimable: { files: 0, bytes: 0 }, samples: [] };
  for (const path of entries) {
    const bytes = bytesOf(path);
    result.files++;
    result.bytes += bytes;
    if (!reclaim(path)) continue;
    result.reclaimable.files++;
    result.reclaimable.bytes += bytes;
    if (result.samples.length < 5) result.samples.push(path);
  }
  return result;
}

function list(dir: string, filter: (name: string) => boolean) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => filter(entry.name))
    .map((entry) => join(dir, entry.name));
}

function listDirs(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(dir, entry.name));
}

// 只统计，不改动任何文件。删除清单由同一份扫描结果生成，确认码随之失效。
export function survey(olderThanDays: number) {
  const cutoff = Date.now() - olderThanDays * DAY;
  const stale = (path: string) => mtime(path) < cutoff;
  const keep = protectedPaths();
  const groups: Group[] = [];
  const reclaimable: string[] = [];

  const pages = (name: string, label: string, pattern: RegExp) => {
    const dir = output;
    const entries = list(dir, (entry) => pattern.test(entry));
    const result = group(name, label, dir, entries, (path) => stale(path) && !keep.files.has(path));
    groups.push(result);
    reclaimable.push(...entries.filter((path) => stale(path) && !keep.files.has(path)));
  };
  pages("preflight", "拍前清单页", /^preflight-.*\.html$/);
  pages("rehearsal", "离线试演页", /^rehearsal-.*\.html$/);
  pages("casting", "定妆预览页", /^casting-.*\.html$/);
  pages("review", "逐镜预览页", /^review-.*\.html$/);

  // 任务目录整体保留，只要制作库还有对应任务或成片缓存指向它。
  const orphanDirs = listDirs(output).filter((path) => !keep.dirs.has(path));
  const dirResult = group("jobs", "导出任务目录", output, orphanDirs, () => true);
  groups.push(dirResult);
  reclaimable.push(...orphanDirs);

  for (const [name, label, dir] of [
    ["shots", "逐镜原片缓存", join(data, "shots")],
    ["assets", "素材库文件", join(data, "assets")],
  ] as const) {
    const entries = list(dir, (entry) => !entry.startsWith("tmp"));
    const result = group(name, label, dir, entries, (path) => !keep.files.has(path));
    groups.push(result);
    reclaimable.push(...entries.filter((path) => !keep.files.has(path)));
  }

  // 语音与抽帧缓存按内容哈希命名，无法反查原片。只回收超过时间窗的条目，缺失时自动重算。
  const reviews = join(data, "reviews");
  const cached = list(reviews, (entry) => entry.endsWith(".json"));
  groups.push(group("reviews", "语音与抽帧缓存", reviews, cached, stale));
  reclaimable.push(...cached.filter(stale));

  const log = join(data, "worker.log");
  const logBytes = size(log);
  groups.push({
    name: "workerLog", label: "后台任务日志", path: log, files: logBytes ? 1 : 0, bytes: logBytes,
    reclaimable: { files: logBytes > LOG_LIMIT ? 1 : 0, bytes: logBytes > LOG_LIMIT ? logBytes - LOG_LIMIT : 0 },
    samples: logBytes > LOG_LIMIT ? [log] : [],
  });

  const rows = {
    productionTimes: (db.prepare(
      "select count(*) n from productionTimes where id not in (select key from shots) and id not in (select cast(id as text) from jobs)",
    ).get() as { n: number }).n,
    scans: 0,
    mediaInfo: 0,
    pictures: 0,
  };
  for (const table of ["scans", "mediaInfo", "pictures"] as const) {
    let missing = 0;
    for (const row of db.prepare(`select file from ${table}`).all() as { file: string }[]) if (!existsSync(row.file)) missing++;
    rows[table] = missing;
  }

  const total = groups.reduce((sum, g) => ({ files: sum.files + g.files, bytes: sum.bytes + g.bytes }), { files: 0, bytes: 0 });
  const freed = groups.reduce((sum, g) => sum + g.reclaimable.bytes, 0);
  const confirmation = "ok" + hash([
    process.env.DRAMA_INSTANCE ?? "", olderThanDays, [...reclaimable].sort(), rows, logBytes > LOG_LIMIT,
  ]).slice(0, 32);
  return { groups, rows, total, freedBytes: freed, reclaimable: [...reclaimable].sort(), logOverLimit: logBytes > LOG_LIMIT, confirmation };
}

// 有任务在途时一律拒绝，避免删掉正在写入的原片或导出目录。
function assertIdle() {
  const busy = db.prepare(
    "select 1 from jobs where state in ('waiting','processing') union all " +
    "select 1 from shots where state in ('queued','submitting','polling','downloading') limit 1",
  ).get();
  if (busy) throw Error("仍有任务在制作或下载，请等制作结束后再清理");
}

export function cleanup(olderThanDays: number, confirmation?: string) {
  assertIdle();
  const report = survey(olderThanDays);
  if (!confirmation) {
    return {
      ...report, deleted: false, submitted: false,
      note: "仅统计，未删除任何文件。确认无误后把 confirmation 原样传回才会回收；清单变化后旧确认码自动失效。",
    };
  }
  if (confirmation !== report.confirmation) throw Error("清理清单已变化，请重新查询后再确认");
  let freed = 0;
  for (const path of report.reclaimable) {
    const bytes = bytesOf(path);
    try {
      rmSync(path, { recursive: true, force: true });
      freed += bytes;
    } catch (error) {
      console.error("暂时无法删除 " + path + "：" + String(error).slice(0, 120));
    }
  }
  const log = join(data, "worker.log");
  if (report.logOverLimit) {
    try { truncateSync(log, LOG_LIMIT); } catch (error) { console.error("日志截断失败：" + String(error).slice(0, 120)); }
  }
  db.exec(
    "delete from productionTimes where id not in (select key from shots) and id not in (select cast(id as text) from jobs)",
  );
  for (const table of ["scans", "mediaInfo", "pictures"] as const) {
    const drop = db.prepare(`delete from ${table} where file=?`);
    for (const row of db.prepare(`select file from ${table}`).all() as { file: string }[])
      if (!existsSync(row.file)) drop.run(row.file);
  }
  return {
    ...report, deleted: true, submitted: false, freedBytes: freed,
    note: "已回收未被引用的预览页、任务目录、缓存和日志。制作库、素材库和成片登记过的文件一律保留。",
  };
}
