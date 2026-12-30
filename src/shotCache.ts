import { hash } from "./content.ts";
import { host, parameters } from "./h3.ts";
import type { Shot } from "./spec.ts";
import { db, promptLength } from "./storage.ts";

const byKey = db.prepare("select 1 from shots where key=?");
const candidates = db.prepare(`
  select key, json_extract(spec,'$.generate.seed') seed from shots
  where ${promptLength}=length(?) and json_extract(spec,'$.prompt')=?
`);
const incomplete = db.prepare(`select 1 from shots where ${promptLength} is null limit 1`);
const plans = db.prepare("select id from dramaPlans order by id");

// Before stable visual seeds, each plan had its own seed. The length index keeps
// long prompts out of the index. It only narrows the search, never authorizes reuse.
function legacySeed(request: ReturnType<typeof parameters>, episode: number, index: number, attempt: number) {
  const seeds = new Set<number>();
  for (const { key, seed } of candidates.iterate(request.prompt, request.prompt)) {
    if (typeof seed === "number" && hash([host, { ...request, seed }]) === key) seeds.add(seed);
  }
  // Very old or incomplete rows may only have a key. Keep the original exact lookup for them.
  const fallback = !!incomplete.get();
  if (!seeds.size && !fallback) return;
  for (const { id } of plans.iterate()) {
    const seed = parseInt(hash([id, episode, index, attempt]).slice(0, 7), 16);
    if (seeds.has(seed) || (fallback && byKey.get(hash([host, { ...request, seed }])))) return seed;
  }
}

// Build the wire description once for this check. Submission still revalidates
// files and their checksums, and enqueue checks the exact key in the live database.
export function resolveShot(shot: Shot, legacy?: [episode: number, index: number, attempt: number]) {
  const request = parameters(shot);
  if (byKey.get(hash([host, request]))) return { shot, request, cached: true };
  const seed = legacy && legacySeed(request, ...legacy);
  if (seed === undefined) return { shot, request, cached: false };
  shot.generate!.seed = request.seed = seed;
  return { shot, request, cached: true };
}

export type ResolvedShot = ReturnType<typeof resolveShot>;
