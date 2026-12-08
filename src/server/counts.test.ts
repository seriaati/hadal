import { afterAll, expect, test } from "bun:test";
import { countAnswer, countsOf, swarmCountsOf } from "./counts";
import { migrate, sql } from "./db";
import { OWN } from "./game";

// These tests need the database (`docker compose up -d db`).
await migrate();
const PROMPT = `test-${crypto.randomUUID()}/rivers`;
afterAll(async () => {
  await sql`delete from answer_counts where prompt = ${PROMPT}`;
  await sql`delete from swarm_counts where prompt = ${PROMPT}`;
});

test("answers to a built-in prompt are counted however they are written, the most given first", async () => {
  await countAnswer(PROMPT, "Nile", { answer: "Nile", rarity: 10 });
  await countAnswer(PROMPT, " Thames ", { answer: null, rarity: 0 });
  await countAnswer(PROMPT, "the NILE", { answer: "Nile", rarity: 10 });
  expect(await countsOf(PROMPT)).toEqual([
    { answer: "nile", typed: "the NILE", judged: "Nile", times: 2 },
    { answer: "thames", typed: "Thames", judged: null, times: 1 },
  ]);
});

test("nothing is kept of a player's own packs, of an empty answer or of one too long to be one", async () => {
  await countAnswer(`${OWN}rivers/africa`, "Nile", { answer: "Nile", rarity: 10 });
  await countAnswer(PROMPT, "  ", { answer: null, rarity: 0 });
  await countAnswer(PROMPT, "x".repeat(41), { answer: null, rarity: 0 });
  expect(await countsOf(`${OWN}rivers/africa`)).toEqual([]);
  expect((await countsOf(PROMPT)).map((count) => count.answer)).toEqual(["nile", "thames"]);
});

test("answers counted apart are kept out of the counts that set tiers", async () => {
  await countAnswer(PROMPT, "Danube", { answer: null, rarity: 0 }, true);
  await countAnswer(PROMPT, "danube", { answer: null, rarity: 0 }, true);
  expect(await swarmCountsOf(PROMPT)).toEqual([{ answer: "danube", typed: "danube", judged: null, times: 2 }]);
  expect((await countsOf(PROMPT)).map((count) => count.answer)).not.toContain("danube");
});
