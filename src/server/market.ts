import type { Language } from "../shared/language";
import type { MarketPackSummary, MarketSort, Pack } from "../shared/types";
import { en, type Words } from "../shared/words/en";
import { MAX_PACKS, loadPack } from "./custom";
import { sql } from "./db";
import { moderate, type Review } from "./moderation";
import { PROMPT_COUNTS, summaries, type PromptRow } from "./summaries";

/** The most packs one look at the marketplace lists. */
export const MARKET_LISTED = 50;
/** The marketplace's ids are bigints: anything else would make Postgres refuse the query rather than find nothing. */
export const isMarketId = (id: string) => /^\d{1,18}$/.test(id);

/**
 * Copies the account's own pack to the marketplace as it now stands, in place of what was published of it before, once
 * `moderate` lets it: the problems if not, null if the account has no such pack. `review` stands in for Claude in the tests.
 */
export async function publishPack(accountId: string, packId: string, language: Language, downloadable: boolean, words: Words = en, review?: Review | null): Promise<string[] | null> {
  const pack = await loadPack(accountId, packId);
  if (!pack) return null;
  const problems = await moderate(pack, words, review);
  if (problems.length) return problems;
  await sql`
    insert into market_packs (account_id, pack_id, language, data, downloadable)
    values (${accountId}, ${packId}, ${language}, ${pack}, ${downloadable})
    on conflict (account_id, pack_id) do update
      set language = excluded.language, data = excluded.data, downloadable = excluded.downloadable, published_at = now()`;
  return [];
}

/** An admin takes any pack off the marketplace, as its author would unpublish it. */
export async function takeDown(id: string) {
  if (!isMarketId(id)) return;
  await sql`delete from market_packs where id = ${id}`;
}

/** Takes the account's pack off the marketplace, and so out of the packs of everyone who added it. */
export async function unpublishPack(accountId: string, id: string) {
  if (!isMarketId(id)) return;
  await sql`delete from market_packs where account_id = ${accountId} and id = ${id}`;
}

export type MarketQuery = { language: Language | null; sort: MarketSort; search: string; added: boolean };

/**
 * The marketplace as `viewer` sees it (null for a guest): of one language or all, matching `search` in the pack's name or
 * its author's, or with `added` only the packs the viewer added.
 */
export async function listMarket(viewer: string | null, { language, sort, search, added }: MarketQuery): Promise<MarketPackSummary[]> {
  const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  type Row = PromptRow & { author: string; language: Language; downloadable: boolean; adds: number; added: boolean; mine: boolean; published_at: Date };
  // The packs are chosen and ordered first, so that the limit counts packs and not their prompts.
  const rows = await sql`
    with chosen as (
      select m.id, m.data, m.language, m.downloadable, m.published_at, a.username as author,
        (select count(*)::int from market_adds where market_id = m.id) as adds,
        exists (select from market_adds where market_id = m.id and account_id = ${viewer}) as added,
        coalesce(m.account_id = ${viewer}, false) as mine
      from market_packs m join accounts a on a.id = m.account_id
      where (${language}::text is null or m.language = ${language})
        and (${search} = '' or m.data->>'name' ilike ${pattern} or a.username ilike ${pattern})
    ), listed as (
      select *, row_number() over (order by case when ${sort} = 'used' then adds end desc nulls last, published_at desc, id desc) as place
      from chosen where not ${added} or added
      order by place limit ${MARKET_LISTED}
    )
    select listed.id::text as id, data->>'name' as name, author, language, downloadable, adds, added, mine, published_at, ${PROMPT_COUNTS}
    from listed, jsonb_array_elements(data->'prompts') as prompt
    order by place`;
  return summaries(rows as Row[]).map(({ published_at, ...pack }) => ({ ...pack, published: published_at.toISOString() }));
}

/** The pack as last published, or null if it is not on the marketplace. */
export async function loadMarketPack(id: string): Promise<{ pack: Pack; accountId: string; downloadable: boolean } | null> {
  if (!isMarketId(id)) return null;
  const [row] = await sql`select data, account_id, downloadable from market_packs where id = ${id}`;
  return row ? { pack: row.data, accountId: String(row.account_id), downloadable: row.downloadable } : null;
}

/** The ids of the marketplace packs the account added, which are all still on it. */
export async function addedMarketIds(accountId: string): Promise<string[]> {
  return (await sql`select market_id::text as id from market_adds where account_id = ${accountId}`).map((row: { id: string }) => row.id);
}

/** Those of these marketplace packs that the account added and are still on it, as last published, each under its marketplace id. */
export async function loadAddedPacks(accountId: string, ids: string[]): Promise<Pack[]> {
  const known = ids.filter(isMarketId);
  if (!known.length) return [];
  const rows = await sql`
    select m.id::text as id, m.data from market_adds d join market_packs m on m.id = d.market_id
    where d.account_id = ${accountId} and m.id in ${sql(known)}`;
  return rows.map((row: { id: string; data: Pack }) => ({ ...row.data, id: row.id }));
}

/**
 * Puts a marketplace pack in the account's packs. Refuses one that is gone, one the account published (its author plays
 * their own copy), and more than `MAX_PACKS` of them.
 */
export async function addMarketPack(accountId: string, id: string, words: Words = en): Promise<string[]> {
  const found = await loadMarketPack(id);
  if (!found) return [words.packs.marketGone];
  if (found.accountId === String(accountId)) return [words.packs.ownMarketPack];
  const [{ others }] = await sql`select count(*)::int as others from market_adds where account_id = ${accountId} and market_id <> ${id}`;
  if (others >= MAX_PACKS) return [words.packs.addedTooMany(MAX_PACKS)];
  await sql`insert into market_adds (account_id, market_id) values (${accountId}, ${id}) on conflict do nothing`;
  return [];
}

export async function dropMarketPack(accountId: string, id: string) {
  if (!isMarketId(id)) return;
  await sql`delete from market_adds where account_id = ${accountId} and market_id = ${id}`;
}
