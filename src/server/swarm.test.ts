import { expect, test } from "bun:test";
import { GRACE_SECONDS, SWARM_LEAD, SWARM_MOST, SWARM_PAUSE, playbackSeconds as playback, type Finish } from "../shared/room";
import { METERS_PER_POINT, type Pack } from "../shared/types";
import type { Clock } from "./dive";
import { buildIndex } from "./game";
import { Swarm, score } from "./swarm";

const PACK: Pack = {
  id: "food",
  name: "Food",
  prompts: [
    {
      id: "dessert",
      text: "Name a dessert",
      answers: [
        { text: "Cake", aliases: ["cakes"], tier: "common" },
        { text: "Pudding", tier: "familiar" },
        { text: "Baklava", tier: "rare" },
        { text: "Pavlova", tier: "gem" },
      ],
    },
    { id: "fruit", text: "Name a fruit", answers: [{ text: "Apple", tier: "common" }, { text: "Durian", tier: "rare" }] },
  ],
};
const index = buildIndex([PACK]);
const AIR = 30;

/** A clock moved by hand: `pass` runs every timer that falls due, in order. */
function handClock() {
  let now = 0;
  const timers: { at: number; then: () => void; live: boolean }[] = [];
  const clock: Clock & { pass(seconds: number): void } = {
    now: () => now,
    after: (ms, then) => {
      const timer = { at: now + ms, then, live: true };
      timers.push(timer);
      return () => (timer.live = false);
    },
    pass(seconds) {
      const until = now + seconds * 1000;
      for (;;) {
        const due = timers.filter((timer) => timer.live && timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        due.live = false;
        now = due.at;
        due.then();
      }
      now = until;
    },
  };
  return clock;
}

/** A swarm of the divers named by id, in that order, over both prompts. */
function swarm(order: number[], over = index) {
  const clock = handClock();
  const ended: Finish[][] = [];
  const heard: string[] = [];
  const prompts = [over.get("food/dessert")!.prompt, over.get("food/fruit")!.prompt];
  const running = new Swarm({
    index: over, prompts, order, air: AIR, clock, heard: (_, typed, __, apart) => heard.push(apart ? `apart: ${typed}` : typed), changed: () => {}, ended: (finish) => ended.push(finish),
  });
  running.start();
  return { swarm: running, clock, ended, heard, view: (you: number) => running.view(you) };
}

test("a swarm's answers are counted each once, apart from normal play's for a prompt normal play asks too", () => {
  const { swarm: running, heard } = swarm([1, 2]);
  running.answer(1, "custard");
  expect(heard).toEqual(["apart: custard"]);
  const swarmOnly = swarm([1, 2], buildIndex([{ ...PACK, prompts: PACK.prompts.map((prompt) => ({ ...prompt, play: ["swarm" as const] })) }]));
  for (const [id, text] of [[1, "custard"], [1, "Custard"], [2, "custard"], [1, "cake"]] as const) swarmOnly.swarm.answer(id, text);
  expect(swarmOnly.heard).toEqual(["custard", "custard", "cake"]);
});

test("an answer given by more than one diver is shared, and each diver's answers come the least first", () => {
  const cake = { answer: "Cake", rarity: 10 };
  const baklava = { answer: "Baklava", rarity: 85 };
  const pudding = { answer: "Pudding", rarity: 30 };
  const scored = score(new Map([[1, [baklava, cake, { answer: null, rarity: 0 }]], [2, [cake, pudding, baklava]], [3, [baklava]]]));
  expect(scored.get(1)).toEqual([
    { answer: "Cake", rarity: 10, shared: 2, points: 5 },
    // 85 / 3, to the nearest point.
    { answer: "Baklava", rarity: 85, shared: 3, points: 28 },
  ]);
  expect(scored.get(2)!.map((one) => one.points)).toEqual([5, 28, 30]);
  expect(scored.get(3)).toEqual([{ answer: "Baklava", rarity: 85, shared: 3, points: 28 }]);
});

test("while the air lasts a diver sees only whether each of their answers is right, and of the others only how many", () => {
  const { swarm: running, view } = swarm([1, 2]);
  expect(view(1)).toMatchObject({ phase: "typing", round: 0, left: AIR, showing: null, mine: [] });
  running.answer(1, "cake");
  running.answer(1, "flan");
  running.answer(2, "pavlova");
  expect(view(1).mine).toEqual([{ text: "cake", answer: "Cake" }, { text: "flan", answer: null }]);
  expect(view(2).mine).toEqual([{ text: "pavlova", answer: "Pavlova" }]);
  expect(view(1).divers.map((diver) => [diver.id, diver.count, diver.scored])).toEqual([[1, 2, null], [2, 1, null]]);
  // Nothing tells the points before the playback, not even to the diver who gave the answer.
  expect(JSON.stringify(view(1))).not.toContain("rarity");
});

test("an answer given again, by any spelling, is turned away, and so is any beyond the most a prompt takes", () => {
  const { swarm: running, view } = swarm([1, 2]);
  running.answer(1, "cake");
  running.answer(1, "Cakes");
  expect(view(1).again).toEqual({ text: "Cakes", count: 1 });
  running.answer(1, "flan");
  running.answer(1, "FLAN!");
  expect(view(1).again).toEqual({ text: "FLAN!", count: 2 });
  expect(view(1).mine.map((one) => one.text)).toEqual(["cake", "flan"]);
  // What another diver gave is no business of this one's.
  running.answer(2, "cake");
  expect(view(2).mine).toEqual([{ text: "cake", answer: "Cake" }]);
  expect(view(2).again).toBeNull();
  for (let i = view(1).mine.length; i < SWARM_MOST + 5; i++) running.answer(1, `wrong ${i}`);
  expect(view(1).mine.length).toBe(SWARM_MOST);
});

test("once the air is out each diver's answers are played back in turn, and only then do they go deeper", () => {
  const { swarm: running, clock, view } = swarm([2, 1]);
  running.answer(1, "baklava");
  running.answer(1, "cake");
  running.answer(2, "cake");
  running.answer(2, "pudding");
  running.answer(2, "pavlova");
  clock.pass(AIR);
  // An answer sent as the air ran out still counts.
  running.answer(1, "pudding");
  // One sent after the grace is too late, though the playback has yet to start.
  clock.pass(GRACE_SECONDS + 0.1);
  running.answer(1, "pavlova");
  expect(view(1).phase).toBe("typing");
  clock.pass(SWARM_PAUSE - GRACE_SECONDS - 0.1);
  // The first diver's answers start at once: every camera went to them while the last answers were waited on.
  expect(view(1)).toMatchObject({ phase: "playback", showing: 2, left: playback(3, 0), lead: 0 });
  // The first diver's answers are shown, the least first; the others' are not yet.
  const [two, one] = view(1).divers;
  expect(two!.scored!.map((s) => [s.answer, s.points])).toEqual([["Cake", 5], ["Pudding", 15], ["Pavlova", 100]]);
  expect(one!.scored).toBeNull();
  expect(two!.depth).toBe(0);
  clock.pass(playback(3, 0));
  expect(view(1)).toMatchObject({ showing: 1, lead: SWARM_LEAD });
  expect(view(1).divers[0]).toMatchObject({ points: 120, depth: 120 * METERS_PER_POINT, lamps: [{ depth: 120 * METERS_PER_POINT, lit: true }] });
  expect(view(1).divers[1]!.scored!.map((s) => [s.answer, s.points])).toEqual([["Cake", 5], ["Pudding", 15], ["Baklava", 85]]);
  clock.pass(playback(3));
  // The next prompt is asked, and nobody has answered it yet. The leader's answers will be played back last.
  expect(view(1)).toMatchObject({ phase: "typing", round: 1, order: [1, 2], mine: [], again: null, showing: null });
  expect(view(1).divers.map((diver) => [diver.points, diver.count, diver.scored])).toEqual([[120, 0, null], [105, 0, null]]);
});

test("a diver who answered nothing right is held a moment and gets a dead lamp", () => {
  const { swarm: running, clock, view } = swarm([1, 2]);
  running.answer(1, "flan");
  running.answer(2, "cake");
  clock.pass(AIR + SWARM_PAUSE);
  expect(view(1)).toMatchObject({ showing: 1, left: playback(0, 0) });
  expect(view(1).divers[0]!.scored).toEqual([]);
  clock.pass(playback(0, 0));
  expect(view(1).divers[0]).toMatchObject({ depth: 0, lamps: [{ depth: 0, lit: false }] });
});

test("the swarm ends after the last prompt, and the deepest diver wins", () => {
  const { swarm: running, clock, ended } = swarm([1, 2]);
  running.answer(1, "pavlova");
  running.answer(2, "cake");
  clock.pass(AIR + SWARM_PAUSE + playback(1, 0) + playback(1));
  running.answer(1, "apple");
  running.answer(2, "durian");
  running.answer(2, "apple");
  clock.pass(AIR + SWARM_PAUSE + playback(2, 0) + playback(1));
  const [finish] = ended;
  expect(finish!.map(({ id, points, won, place, outAt }) => ({ id, points, won, place, outAt }))).toEqual([
    { id: 1, points: 105, won: true, place: 1, outAt: null },
    { id: 2, points: 100, won: false, place: 2, outAt: null },
  ]);
  expect(finish![1]!.said).toEqual([
    { prompt: "Name a dessert", answer: "Cake", rarity: 10, answers: ["Cake"] },
    { prompt: "Name a fruit", answer: "Durian", rarity: 90, answers: ["Durian", "Apple"] },
  ]);
});

test("a diver who leaves while their answers are played back makes way for the next", () => {
  const { swarm: running, clock, view, ended } = swarm([1, 2, 3]);
  running.answer(2, "cake");
  running.answer(3, "cake");
  clock.pass(AIR + SWARM_PAUSE);
  clock.pass(playback(0, 0));
  expect(view(3).showing).toBe(2);
  running.drop(2);
  // The shares stand as they were scored.
  expect(view(3)).toMatchObject({ showing: 3, left: playback(1) });
  expect(view(3).divers.map((diver) => diver.id)).toEqual([1, 3]);
  expect(view(3).divers[1]!.scored).toEqual([{ answer: "Cake", rarity: 10, shared: 2, points: 5 }]);
  running.drop(1);
  running.drop(3);
  expect(ended).toEqual([[]]);
});

test("in a swarm, saying any answer to the prompt gives it away", () => {
  const { swarm: running } = swarm([1, 2]);
  running.answer(1, "cake");
  expect(running.gives("i said cake")).toBe(true);
  expect(running.gives("i love pavlova")).toBe(true);
  expect(running.gives("good luck")).toBe(false);
});
