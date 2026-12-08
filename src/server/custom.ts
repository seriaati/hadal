import type { Language } from "../shared/language";
import { MAX_NAME_LENGTH, MAX_PACK_BYTES, type OwnPackSummary, type Pack } from "../shared/types";
import { en, type Words } from "../shared/words/en";
import { sql } from "./db";
import { validatePack } from "./packs";
import { PROMPT_COUNTS, summaries, type PromptRow } from "./summaries";

export const MAX_PACKS = 100;

export async function listPacks(accountId: string): Promise<OwnPackSummary[]> {
  const listed = summaries<PromptRow & { created_at: Date; updated_at: Date; market: string | null; published_at: Date | null; language: Language | null; downloadable: boolean | null }>(await sql`
    select p.id, p.data->>'name' as name, p.created_at, p.updated_at, m.id::text as market, m.published_at, m.language, m.downloadable, ${PROMPT_COUNTS}
    from packs p left join market_packs m on m.account_id = p.account_id and m.pack_id = p.id, jsonb_array_elements(p.data->'prompts') as prompt
    where p.account_id = ${accountId}
    order by lower(p.data->>'name'), p.id`);
  return listed.map(({ created_at, updated_at, market, published_at, language, downloadable, ...pack }) => ({
    ...pack,
    created: created_at.toISOString(),
    updated: updated_at.toISOString(),
    market: market && published_at && language ? { id: market, published: published_at.toISOString(), language, downloadable: !!downloadable } : null,
  }));
}

/** A pack with the id of one the account already has takes its place: that is how a pack is edited. */
export async function savePack(accountId: string, file: string, words: Words = en): Promise<string[]> {
  if (Buffer.byteLength(file) > MAX_PACK_BYTES) return [words.packs.tooBig(MAX_PACK_BYTES / 1_000_000)];
  let pack: unknown;
  try {
    pack = JSON.parse(file);
  } catch (error) {
    return [words.packs.notJson((error as Error).message)];
  }
  const problems = validatePack(pack, words);
  if (problems.length) return problems;
  const { id } = pack as Pack;
  const [{ others }] = await sql`select count(*)::int as others from packs where account_id = ${accountId} and id <> ${id}`;
  if (others >= MAX_PACKS) return [words.packs.tooMany(MAX_PACKS)];
  await sql`
    insert into packs (account_id, id, data) values (${accountId}, ${id}, ${pack})
    on conflict (account_id, id) do update set data = excluded.data`;
  return [];
}

export async function renamePack(accountId: string, id: string, name: string, words: Words = en): Promise<string[]> {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_NAME_LENGTH) return [words.check.text(words.check.name, MAX_NAME_LENGTH)];
  await sql`update packs set data = jsonb_set(data, '{name}', to_jsonb(${trimmed}::text)) where account_id = ${accountId} and id = ${id}`;
  return [];
}

export async function loadPack(accountId: string, id: string): Promise<Pack | null> {
  const [row] = await sql`select data from packs where account_id = ${accountId} and id = ${id}`;
  return row?.data ?? null;
}

export async function removePack(accountId: string, id: string) {
  await sql`delete from packs where account_id = ${accountId} and id = ${id}`;
}
