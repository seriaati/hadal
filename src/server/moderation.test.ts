import { expect, test } from "bun:test";
import type { Pack } from "../shared/types";
import { en } from "../shared/words/en";
import { zhTW } from "../shared/words/zh-TW";
import { bannedWords, moderate } from "./moderation";

const pack = (name: string, text = "Name a river", answers = ["Nile", "Okavango"], aliases: string[] = []): Pack => ({
  id: "test",
  name,
  prompts: [{ id: "one", text, answers: answers.map((answer, i) => ({ text: answer, tier: i ? "gem" : "common", ...(i === 0 && aliases.length && { aliases }) })) }],
});

test("the list finds its words in a pack's name, prompts, answers and aliases", () => {
  expect(bannedWords(pack("Hentai heroes"))).toEqual(["hentai"]);
  expect(bannedWords(pack("Films", "Name a porn star"))).toEqual(["porn"]);
  expect(bannedWords(pack("Films", "Name a film", ["Up", "Dildo"]))).toEqual(["dildo"]);
  expect(bannedWords(pack("Films", "Name a film", ["Up", "Jaws"], ["Blowjobs"]))).toEqual(["blowjob"]);
});

test("the list finds its words as whole words, run together or not, but not inside others", () => {
  expect(bannedWords(pack("Blow job trivia"))).toEqual(["blowjob"]);
  expect(bannedWords(pack("Towns", "Name an English town", ["Scunthorpe", "Cockburnspath", "Penistone"]))).toEqual([]);
  expect(bannedWords(pack("Super Bowls", "Name a Super Bowl", ["Super Bowl XXX", "Cum laude"]))).toEqual([]);
});

test("the list finds Chinese words anywhere, in either script", () => {
  expect(bannedWords(pack("色情片"))).toEqual(["色情"]);
  expect(bannedWords(pack("家庭", "說出一部電影", ["亂倫記", "英雄"]))).toEqual(["乱伦"]);
  expect(bannedWords(pack("河流", "說出一條河", ["黃河", "長江"]))).toEqual([]);
});

test("a pack the list stops is not shown to Claude", async () => {
  let asked = 0;
  const review = async () => (asked++, null);
  expect(await moderate(pack("Hentai heroes"), en, review)).toEqual(["the pack holds words community packs may not hold: hentai"]);
  expect(asked).toBe(0);
});

test("a pack Claude finds unfit is refused with its reason, and one it passes or cannot review goes through", async () => {
  expect(await moderate(pack("Rivers"), zhTW, async () => "含有色情內容")).toEqual(["Claude 認為它不適合作為社群題庫：含有色情內容"]);
  expect(await moderate(pack("Rivers"), en, async () => null)).toEqual([]);
  expect(await moderate(pack("Rivers"), en, null)).toEqual([]);
});
