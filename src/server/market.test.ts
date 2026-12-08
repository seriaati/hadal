import { afterAll, expect, test } from "bun:test";
import { accountIdOf, signUp } from "./accounts";
import { MAX_PACKS, listPacks, removePack, savePack } from "./custom";
import { en } from "../shared/words/en";
import { migrate, sql } from "./db";
import { addMarketPack, dropMarketPack, listMarket, loadMarketPack, publishPack, takeDown, unpublishPack, type MarketQuery } from "./market";

// These tests need the database (`docker compose up -d db`). Their accounts, and so their packs, are removed afterwards.
await migrate();
const made: string[] = [];
const account = async () => {
  const name = `test${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  made.push(name);
  const entry = await signUp(name, "correct horse");
  if ("error" in entry) throw new Error(entry.error);
  return { id: (await accountIdOf(entry.token))!, name };
};
const file = (id: string, name: string, answer = "Nile") =>
  JSON.stringify({
    id,
    name,
    prompts: [{ id: "africa", text: "Name a river in Africa", answers: [{ text: answer, tier: "common" }, { text: "Okavango", tier: "gem" }] }],
  });
const everything: MarketQuery = { language: null, sort: "new", search: "", added: false };
/**
 * Other tests' packs share the marketplace, so each test looks only at the packs of its own authors, and searches for the
 * first one's name unless it searches for something else, so that others' packs cannot push its own past one look's limit.
 */
const listedBy = async (authors: string[], viewer: string | null = null, query: Partial<MarketQuery> = {}) =>
  (await listMarket(viewer, { ...everything, search: query.search ?? authors[0]!, ...query })).filter((pack) => authors.includes(pack.author));

afterAll(async () => {
  await sql`delete from accounts where username in ${sql(made)}`;
});

test("a published pack is listed as it stood when published, until it is published again", async () => {
  const author = await account();
  await savePack(author.id, file("rivers", "Rivers"));
  expect(await publishPack(author.id, "rivers", "en", true, en, null)).toEqual([]);
  await savePack(author.id, file("rivers", "Great rivers", "Congo"));
  const [listed] = await listedBy([author.name]);
  expect(listed).toMatchObject({ name: "Rivers", author: author.name, language: "en", downloadable: true, adds: 0, prompts: 1 });
  expect((await loadMarketPack(listed!.id))!.pack.prompts[0]!.answers[0]!.text).toBe("Nile");

  expect(await publishPack(author.id, "rivers", "en", false, en, null)).toEqual([]);
  expect(await listedBy([author.name])).toMatchObject([{ id: listed!.id, name: "Great rivers", downloadable: false }]);
  expect((await loadMarketPack(listed!.id))!.pack.prompts[0]!.answers[0]!.text).toBe("Congo");
});

test("only a pack of the player's own can be published", async () => {
  const author = await account();
  expect(await publishPack(author.id, "rivers", "en", true, en, null)).toBeNull();
  expect(await listedBy([author.name])).toEqual([]);
});

test("a pack added by others leaves their packs when its author takes it off the marketplace", async () => {
  const author = await account();
  const player = await account();
  await savePack(author.id, file("rivers", "Rivers"));
  await publishPack(author.id, "rivers", "en", true, en, null);
  const { id } = (await listedBy([author.name]))[0]!;
  expect(await addMarketPack(player.id, id)).toEqual([]);
  expect(await listedBy([author.name], player.id, { added: true })).toMatchObject([{ id, added: true, mine: false, adds: 1 }]);
  expect(await listedBy([author.name], author.id)).toMatchObject([{ id, added: false, mine: true, adds: 1 }]);

  await unpublishPack(player.id, id);
  expect(await listedBy([author.name])).toHaveLength(1);
  await unpublishPack(author.id, id);
  expect(await listedBy([author.name], player.id, { added: true })).toEqual([]);
  expect(await loadMarketPack(id)).toBeNull();
  expect(await addMarketPack(player.id, id)).toEqual(["that pack is no longer among the community packs"]);
});

test("a pack the checks refuse is not published, nor is a refused update", async () => {
  const author = await account();
  await savePack(author.id, file("rivers", "Hentai rivers"));
  expect(await publishPack(author.id, "rivers", "en", true, en, null)).toEqual(["the pack holds words community packs may not hold: hentai"]);
  expect(await listedBy([author.name])).toEqual([]);

  await savePack(author.id, file("rivers", "Rivers"));
  expect(await publishPack(author.id, "rivers", "en", true, en, null)).toEqual([]);
  await savePack(author.id, file("rivers", "Rivers", "Unfit"));
  const unfit = async () => "it is unfit";
  expect(await publishPack(author.id, "rivers", "en", true, en, unfit)).toEqual(["Claude found it unfit as a community pack: it is unfit"]);
  const [listed] = await listedBy([author.name]);
  expect((await loadMarketPack(listed!.id))!.pack.prompts[0]!.answers[0]!.text).toBe("Nile");
});

test("an admin takes any pack off the marketplace", async () => {
  const author = await account();
  const player = await account();
  await savePack(author.id, file("rivers", "Rivers"));
  await publishPack(author.id, "rivers", "en", true, en, null);
  const { id } = (await listedBy([author.name]))[0]!;
  await addMarketPack(player.id, id);
  await takeDown(id);
  expect(await listedBy([author.name])).toEqual([]);
  expect(await listedBy([author.name], player.id, { added: true })).toEqual([]);
});

test("an author cannot add a pack they published to their packs", async () => {
  const author = await account();
  await savePack(author.id, file("rivers", "Rivers"));
  await publishPack(author.id, "rivers", "en", true, en, null);
  const { id } = (await listedBy([author.name]))[0]!;
  expect(await addMarketPack(author.id, id)).toEqual(["you published that pack: play it from your own packs"]);
  expect(await listedBy([author.name], author.id, { added: true })).toEqual([]);
});

test("removing the own pack leaves its published copy on the marketplace", async () => {
  const author = await account();
  await savePack(author.id, file("rivers", "Rivers"));
  await publishPack(author.id, "rivers", "en", true, en, null);
  await removePack(author.id, "rivers");
  expect(await listedBy([author.name])).toMatchObject([{ name: "Rivers" }]);
});

test("the author's packs say whether and when each was published", async () => {
  const author = await account();
  await savePack(author.id, file("rivers", "Rivers"));
  await savePack(author.id, file("lakes", "Lakes"));
  await publishPack(author.id, "rivers", "en", true, en, null);
  const [{ id }] = await sql`select id::text from market_packs where account_id = ${author.id}`;
  const packs = await listPacks(author.id);
  expect(packs.find((pack) => pack.id === "rivers")!.market).toMatchObject({ id });
  expect(packs.find((pack) => pack.id === "lakes")!.market).toBeNull();
});

test("a player takes an added pack out again, and adds only so many", async () => {
  const author = await account();
  const another = await account();
  const player = await account();
  for (let i = 0; i < MAX_PACKS; i++) {
    await savePack(author.id, file(`pack-${i}`, `Pack ${i}`));
    await publishPack(author.id, `pack-${i}`, "en", true, en, null);
  }
  // An author keeps only so many packs of their own, so the one too many is another's.
  await savePack(another.id, file("rivers", "Rivers"));
  await publishPack(another.id, "rivers", "en", true, en, null);
  // More than one look at the marketplace lists, so the ids come from the database.
  const ids = (await sql`select id::text from market_packs where account_id in (${author.id}, ${another.id}) order by id`).map((row: { id: string }) => row.id);
  for (const id of ids.slice(0, MAX_PACKS)) expect(await addMarketPack(player.id, id)).toEqual([]);
  expect(await addMarketPack(player.id, ids.at(-1)!)).toEqual([`an account adds at most ${MAX_PACKS} community packs: remove one first`]);
  // Adding one again is no new pack.
  expect(await addMarketPack(player.id, ids[0]!)).toEqual([]);
  await dropMarketPack(player.id, ids[0]!);
  expect(await addMarketPack(player.id, ids.at(-1)!)).toEqual([]);
});

test("the marketplace is listed by language, newest or most added first, and searched by name or author", async () => {
  const author = await account();
  const fan = await account();
  await savePack(author.id, file("rivers", "Rivers"));
  await savePack(author.id, file("lakes", "Lakes"));
  await savePack(author.id, file("hanzi", "Hanzi"));
  await publishPack(author.id, "rivers", "en", true, en, null);
  await publishPack(author.id, "lakes", "en", true, en, null);
  await publishPack(author.id, "hanzi", "zh-CN", true, en, null);
  const names = (packs: { name: string }[]) => packs.map((pack) => pack.name);

  expect(names(await listedBy([author.name], null, { language: "en" }))).toEqual(["Lakes", "Rivers"]);
  const rivers = (await listedBy([author.name])).find((pack) => pack.name === "Rivers")!;
  await addMarketPack(fan.id, rivers.id);
  expect(names(await listedBy([author.name], null, { language: "en", sort: "used" }))).toEqual(["Rivers", "Lakes"]);
  expect(names(await listedBy([author.name], null, { search: "lak" }))).toEqual(["Lakes"]);
  expect(names(await listedBy([author.name], null, { search: author.name }))).toEqual(["Hanzi", "Lakes", "Rivers"]);
  // A search's % or _ is a letter, not a wildcard.
  expect(await listedBy([author.name], null, { search: "%" })).toEqual([]);
});

test("a marketplace id that is not a number finds nothing", async () => {
  const player = await account();
  expect(await loadMarketPack("rivers")).toBeNull();
  expect(await addMarketPack(player.id, "1; drop table packs")).toEqual(["that pack is no longer among the community packs"]);
  await dropMarketPack(player.id, "rivers");
});
