import { afterAll, expect, test } from "bun:test";
import { SWARM_HOLD, SWARM_PAUSE, SWARM_STEP } from "../shared/room";
import { AIR_SECONDS, CHAOS_AIR_SECONDS, DROP_SECONDS, LOST_SECONDS, createGame, leave, lostDive, pressEnter, start, startDaily, swarmAir, tick } from "./state";

// Every test file runs in one process: the server's tests need the real `fetch` back.
const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

test("a finished dive keeps how every round ended, then leads back to the title", async () => {
  const prompts = [{ id: "p/a", text: "A", pack: "P" }, { id: "p/b", text: "B", pack: "P" }];
  globalThis.fetch = (async (url: string) =>
    Response.json(url === "/api/game" ? { prompts } : { answer: "Peru", rarity: 40 })) as unknown as typeof fetch;

  const game = createGame();
  pressEnter(game);
  await Bun.sleep(1);
  game.input = "peru";
  pressEnter(game);
  await Bun.sleep(1);
  tick(game, 1);
  pressEnter(game);
  // The second prompt runs out of air with nothing typed.
  tick(game, 60);
  tick(game, 1);
  pressEnter(game);

  // The diver is hauled up before the end screen opens, and Enter does not cut that short.
  expect(game.phase).toBe("ascent");
  pressEnter(game);
  tick(game, 5);
  pressEnter(game);
  expect(game.phase).toBe("done");
  expect(game.results).toEqual([{ answer: "Peru", rarity: 40, correct: true, took: 0, left: AIR_SECONDS }, { answer: "", rarity: 0, correct: false }]);
  expect(game.lamps).toEqual([{ depth: 440, lit: true, rarity: 40 }, { depth: 440, lit: false, rarity: 0 }]);

  tick(game, 2);
  pressEnter(game);
  expect(game.phase).toBe("title");
  expect(game.results).toEqual([]);
});

test("a dive that is left leads straight back to the title, and an answer still on its way counts for nothing", async () => {
  const prompts = [{ id: "p/a", text: "A", pack: "P" }];
  globalThis.fetch = (async (url: string) => {
    if (url !== "/api/game") await Bun.sleep(5);
    return Response.json(url === "/api/game" ? { prompts } : { answer: "Peru", rarity: 40 });
  }) as unknown as typeof fetch;

  const game = createGame();
  pressEnter(game);
  await Bun.sleep(1);
  game.input = "peru";
  pressEnter(game);
  leave(game);
  await Bun.sleep(10);
  expect(game).toEqual(createGame());
});

test("no air is used while an answer is being judged", async () => {
  const prompts = [{ id: "p/a", text: "A", pack: "P" }];
  globalThis.fetch = (async (url: string) => {
    if (url !== "/api/game") await Bun.sleep(5);
    return Response.json(url === "/api/game" ? { prompts } : { answer: null, rarity: 0 });
  }) as unknown as typeof fetch;

  const game = createGame();
  pressEnter(game);
  await Bun.sleep(1);
  tick(game, 2);
  game.input = "lima";
  pressEnter(game);
  expect(game.judging).toBe("lima");
  tick(game, 60);
  expect(game.air).toBe(16);
  await Bun.sleep(10);
  expect(game.judging).toBeNull();
  expect(game.rejected?.text).toBe("lima");
  tick(game, 1);
  expect(game.air).toBe(15);
});

test("a chaos dive drops the diver off, gives 8 seconds of air, and ends at the first prompt whose air runs out", async () => {
  const prompts = [{ id: "p/a", text: "A", pack: "P" }, { id: "p/b", text: "B", pack: "P" }, { id: "p/c", text: "C", pack: "P" }];
  globalThis.fetch = (async (url: string) =>
    Response.json(url === "/api/game" ? { prompts } : { answer: "Peru", rarity: 40 })) as unknown as typeof fetch;

  const game = createGame();
  await start(game, undefined, "chaos");
  // No air is used while the submarine lets the diver go.
  expect(game.phase).toBe("drop");
  tick(game, DROP_SECONDS - 0.1);
  expect(game.air).toBe(CHAOS_AIR_SECONDS);
  tick(game, 0.2);
  expect(game.phase).toBe("ask");

  game.input = "peru";
  pressEnter(game);
  await Bun.sleep(1);
  tick(game, 1);
  pressEnter(game);
  expect(game.air).toBe(CHAOS_AIR_SECONDS);
  expect(lostDive(game)).toBe(false);

  // The second prompt runs out of air: the dive is lost, the third prompt never asked.
  tick(game, CHAOS_AIR_SECONDS + 0.1);
  expect(game.phase).toBe("lost");
  expect(lostDive(game)).toBe(true);
  pressEnter(game);
  expect(game.phase).toBe("lost");
  tick(game, LOST_SECONDS);
  expect(game.phase).toBe("done");
  expect(game.results).toEqual([{ answer: "Peru", rarity: 40, correct: true, took: expect.closeTo(0.2), left: expect.closeTo(CHAOS_AIR_SECONDS - 0.2) }, { answer: "", rarity: 0, correct: false }]);
});

test("a scored daily dive tells the server how deep it went when it ends, and an unscored one does not", async () => {
  const prompts = [{ id: "p/a", text: "A", pack: "P" }];
  const recorded: unknown[] = [];
  let scored = true;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/daily") return Response.json({ day: "2026-11-24", number: 1, scored, depth: null, streak: 1, prompts });
    if (url === "/api/daily/2026-11-24") recorded.push(JSON.parse(String(init?.body)));
    return Response.json({ answer: "Peru", rarity: 60 });
  }) as unknown as typeof fetch;

  const game = createGame();
  expect(await startDaily(game)).toBe(true);
  expect(game.phase).toBe("ask");
  expect(game.daily).toEqual({ day: "2026-11-24", number: 1, scored: true, depth: null, streak: 1 });
  game.input = "peru";
  pressEnter(game);
  await Bun.sleep(1);
  tick(game, 1);
  pressEnter(game);
  expect(game.phase).toBe("ascent");
  expect(recorded).toEqual([{ depth: 660 }]);

  scored = false;
  await startDaily(game);
  game.input = "peru";
  pressEnter(game);
  await Bun.sleep(1);
  tick(game, 1);
  pressEnter(game);
  expect(recorded).toHaveLength(1);
});

test("a scored daily dive that is left keeps the depth it had reached", async () => {
  const prompts = [{ id: "p/a", text: "A", pack: "P" }, { id: "p/b", text: "B", pack: "P" }];
  const recorded: unknown[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/daily") return Response.json({ day: "2026-11-24", number: 1, scored: true, depth: null, prompts });
    if (url === "/api/daily/2026-11-24") recorded.push(JSON.parse(String(init?.body)));
    return Response.json({ answer: "Peru", rarity: 30 });
  }) as unknown as typeof fetch;

  const game = createGame();
  await startDaily(game);
  game.input = "peru";
  pressEnter(game);
  await Bun.sleep(1);
  leave(game);
  expect(recorded).toEqual([{ depth: 330 }]);
});

test("a swarm asks for prompts with answers enough, takes many answers, and plays the right ones back before the next prompt", async () => {
  const prompts = [{ id: "p/a", text: "A", pack: "P" }, { id: "p/b", text: "B", pack: "P" }];
  const judged: Record<string, { answer: string | null; rarity: number }> = { peru: { answer: "Peru", rarity: 85 }, chile: { answer: "Chile", rarity: 30 }, lima: { answer: null, rarity: 0 } };
  const asked: { url: string; body?: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    asked.push({ url, body });
    if (url.startsWith("/api/game")) return Response.json({ prompts });
    return Response.json(judged[body.answer.toLowerCase()] ?? { answer: "Peru", rarity: 85 });
  }) as unknown as typeof fetch;

  const game = createGame();
  await start(game, undefined, "swarm");
  expect(asked[0]!.url).toBe("/api/game?swarm=1");
  expect(game.air).toBe(swarmAir());
  for (const typed of ["peru", "lima", "chile", "Perú"]) {
    game.input = typed;
    pressEnter(game);
    await Bun.sleep(1);
  }
  // Answers are judged by the pack alone and not counted; the one given again is turned away.
  expect(asked.slice(1).every(({ body }) => (body as { swarm: boolean }).swarm === true)).toBe(true);
  expect(game.swarm!.mine).toEqual([
    { text: "peru", answer: "Peru", rarity: 85 },
    { text: "lima", answer: null, rarity: 0 },
    { text: "chile", answer: "Chile", rarity: 30 },
  ]);
  expect(game.rejected?.text).toBe("Perú");
  expect(game.swarm!.repeated).toBe(true);
  expect(game.depth).toBe(0);

  // Nothing is played back until "Time's up" has stood, and nothing more is taken meanwhile.
  tick(game, swarmAir());
  game.input = "quito";
  pressEnter(game);
  tick(game, SWARM_PAUSE - 0.1);
  expect(game.phase).toBe("ask");
  tick(game, 0.1);
  expect(game.phase).toBe("verdict");
  expect(game.swarm!.played).toEqual({ scored: [{ answer: "Chile", rarity: 30, shared: 1, points: 30 }, { answer: "Peru", rarity: 85, shared: 1, points: 85 }], out: 1, started: true });
  expect(game.depth).toBe(330);
  tick(game, SWARM_STEP);
  expect(game.depth).toBe(1265);
  // The playback moves on by itself, Enter or not, after the last answer has been held.
  pressEnter(game);
  tick(game, SWARM_STEP + SWARM_HOLD - 0.1);
  expect(game.phase).toBe("verdict");
  tick(game, 0.1);
  expect(game.phase).toBe("ask");
  expect(game.round).toBe(1);
  expect(game.swarm).toEqual({ mine: [], repeated: false, spentAt: null, played: null });
  expect(game.lamps).toEqual([{ depth: 1265, lit: true, rarity: 115 }]);
  expect(game.results).toEqual([{ answer: "Peru", rarity: 115, correct: true, answers: ["Peru", "Chile"] }]);

  // What is still typed as the air runs out is one more answer; a prompt with none right hangs a dead lamp.
  tick(game, swarmAir() - 1);
  game.input = "lima";
  tick(game, 1);
  await Bun.sleep(1);
  expect(game.swarm!.mine).toEqual([{ text: "lima", answer: null, rarity: 0 }]);
  tick(game, SWARM_PAUSE);
  expect(game.swarm!.played).toEqual({ scored: [], out: 0, started: true });
  tick(game, SWARM_HOLD);
  expect(game.phase).toBe("ascent");
  expect(game.lamps.at(-1)).toEqual({ depth: 1265, lit: false, rarity: 0 });
  expect(game.results.at(-1)).toEqual({ answer: "", rarity: 0, correct: false, answers: [] });
});
