import { BlockList, isIP } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Action, Request, Script } from "./contract.ts";
import { hash } from "./content.ts";
import { home } from "./resources.ts";

export type VideoContext = {
  llm: { listConfigurableProviders(): { provider: string; settingsNs: string; settingsPath: string[] }[] };
  settings: { describe(options: { redactSecrets: true }): { ns: string; value: unknown }[] };
  credentials: { resolve(ref: string): Promise<{ value: string } | undefined> };
  fs: {
    resolve(path: string): Promise<unknown>;
    listDir(target: unknown): Promise<{ name: string; type: string }[]>;
    lstat(path: string): Promise<{ type: string } | undefined>;
  };
};
export type Video = { instance: string; host?: string; model?: string; token?: string };

const profile = z.object({
  baseURL: z.string(),
  apiKeyEnv: z.string().optional(),
  models: z.array(z.object({ id: z.string() })),
});
const local = new BlockList();
local.addSubnet("127.0.0.0", 8);
local.addSubnet("10.0.0.0", 8);
local.addSubnet("172.16.0.0", 12);
local.addSubnet("192.168.0.0", 16);
local.addSubnet("100.64.0.0", 10);
local.addAddress("::1", "ipv6");
local.addSubnet("fc00::", 7, "ipv6");

function videoModels(ctx: VideoContext, backend?: Script["backend"]) {
  const settings = new Map(ctx.settings.describe({ redactSecrets: true }).map(({ ns, value }) => [ns, value]));
  const choices = [];
  for (const { provider, settingsNs, settingsPath } of ctx.llm.listConfigurableProviders()) {
    let value = settings.get(settingsNs);
    for (const key of settingsPath) {
      value = value && typeof value === "object" && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
    }
    if (!value) continue;
    const parsed = profile.safeParse(value);
    if (!parsed.success) continue;
    const { baseURL, apiKeyEnv, models } = parsed.data;
    const h3 = models.filter(({ id }) => /^(MiniMaxAI\/)?MiniMax-H3$/i.test(id));
    if (!h3.length) continue;
    const url = URL.parse(baseURL);
    if (!url || url.username || url.password || url.href.includes("?") || url.href.includes("#")) continue;
    const address = url.hostname.replace(/^\[|\]$/g, "");
    const internal = address === "localhost" || local.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
    if (backend && backend !== (internal ? "local" : "cloud")) continue;
    if (url.protocol !== "https:" && (url.protocol !== "http:" || !internal)) continue;
    const host = url.href.replace(/\/+$/, "").replace(/\/v1(\/videos)?$/, "");
    for (const { id: model } of h3) {
      // 沿用旧版实例标识，提供商名称、密钥和地址末尾的 /v1 不影响任务目录。
      const key = hash([!internal, host, model]).slice(0, 16);
      choices.push({ provider, model, host, apiKeyEnv, instance: "drama" + key });
    }
  }
  return choices;
}

export function hasVideoModel(ctx: VideoContext) {
  return videoModels(ctx).length > 0;
}

// 计划号不含目录信息。逐个只读查询本机服务库的主键，兼容旧计划，无需另建索引。
async function* databases(ctx: VideoContext) {
  const root = join(home, "data");
  const entries = await ctx.fs.lstat(root) ? await ctx.fs.listDir(await ctx.fs.resolve(root)) : [];
  for (const { name: instance, type } of entries) {
    if (type !== "directory" || !/^drama[a-f0-9]{16}$/.test(instance)) continue;
    const file = join(root, instance, "jobs.sqlite");
    if ((await ctx.fs.lstat(file))?.type !== "file") continue;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (!db.prepare("select 1 from sqlite_schema where type='table' and name='dramaPlans'").get()) continue;
      yield { db, instance };
    } finally {
      db.close();
    }
  }
}

async function findPlan(ctx: VideoContext, id: string) {
  for await (const { db, instance } of databases(ctx)) {
    const row = db.prepare("select json_extract(state, '$.script.videoProvider') as provider from dramaPlans where id=?").get(id);
    if (row) return { instance, provider: row.provider };
  }
  throw Error("找不到短剧计划 " + id + "，请检查计划号和数据目录");
}

// 直接索引已生效的计划快照，旧剧也能入库。演员号绑定计划和原角色序号，不按同名自动串剧。
export async function listActors(ctx: VideoContext, only?: string) {
  const actors = [];
  for await (const { db, instance } of databases(ctx)) {
    if (only && instance !== only) continue;
    actors.push(...db.prepare(`
      select d.id || '_' || (c.key + 1) actorId, d.id planId,
        json_extract(d.state, '$.script.title') title, json_extract(d.state, '$.script.videoProvider') videoProvider,
        json_extract(d.state, '$.script.backend') backend, json_extract(c.value, '$.name') name,
        coalesce(json_extract(r.value, '$[1].lookOverride'), json_extract(c.value, '$.look')) look,
        json_extract(a.info, '$.file') picture, json_extract(v.info, '$.file') voice
      from dramaPlans d, json_each(d.state, '$.script.cast') c
      join json_each(d.state, '$.refs') r on json_extract(c.value, '$.name') = json_extract(r.value, '$[0]')
      left join assets a on a.name = json_extract(r.value, '$[1].picture')
      left join assets v on v.name = json_extract(r.value, '$[1].voice')
      where a.name is not null or v.name is not null
      order by d.rowid desc, c.key
    `).all());
  }
  return actors;
}

export async function resolveVideo(ctx: VideoContext, action: Action, input: Script | Request): Promise<Video> {
  const planning = "backend" in input;
  const id = planning ? input.continueFrom : input.planId;
  const prior = id ? await findPlan(ctx, id) : undefined;
  if ((action === "dramaStatus" || action === "dramaRehearse" || action === "dramaCleanup") && prior) return { instance: prior.instance };
  const backend = planning ? input.backend : input.planId.startsWith("c") ? "cloud" : "local";
  const choices = videoModels(ctx, backend).filter(({ instance, provider, model }) =>
    (!prior || (instance === prior.instance && (prior.provider == null || prior.provider === provider))) &&
    (!input.videoProvider || provider === input.videoProvider) &&
    (!planning || !input.videoModel || model === input.videoModel),
  );
  if (!choices.length) {
    if (prior) throw Error("请在 Harness 设置 → 模型中恢复原计划的提供商、服务地址和模型，续拍不能切换服务");
    throw Error("请在 Harness 设置 → 模型中配置匹配的" + (backend === "cloud" ? "云端 HTTPS" : "本地或内网") +
      "服务和 MiniMaxAI/MiniMax-H3 模型。仅用户明确选择云端时使用 cloud");
  }
  if (choices.length > 1) {
    throw Error("请让用户选择视频提供商和模型后重试：" +
      choices.map(({ provider, model }) => provider + " / " + model).join("、"));
  }
  const { instance, provider, host, model, apiKeyEnv } = choices[0];
  if (planning) {
    input.videoProvider = provider;
    input.videoModel = model;
    return { instance };
  }
  if (action === "dramaPreflight" || apiKeyEnv === undefined) return { instance, host, model };
  const token = (await ctx.credentials.resolve(apiKeyEnv))?.value.trim();
  if (!token || !/^[\x21-\x7e]+$/.test(token)) throw Error("请在 Harness 设置 → 模型中检查 " + provider + " 的 API 密钥");
  return { instance, host, model, token };
}
