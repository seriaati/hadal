import { MAX_NAME_LENGTH, MAX_PACK_BYTES, type OwnPackSummary, type Pack } from "../shared/types";
import { en, type Words } from "../shared/words/en";
import { sql } from "./db";
import { validatePack } from "./packs";
import { PROMPT_COUNTS, summaries, type PromptRow } from "./summaries";

export const MAX_PACKS = 100;

export async function listPacks(accountId: string): Promise<OwnPackSummary[]> {
  const listed = summaries<PromptRow & { created_at: Date; updated_at: Date }>(await sql`
    select id, data->>'name' as name, created_at, updated_at, ${PROMPT_COUNTS}
    from packs, jsonb_array_elements(data->'prompts') as prompt where account_id = ${accountId}
    order by lower(data->>'name'), id`);
  return listed.map(({ created_at, updated_at, ...pack }) => ({ ...pack, created: created_at.toISOString(), updated: updated_at.toISOString() }));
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
