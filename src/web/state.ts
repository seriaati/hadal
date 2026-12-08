import { DROP_SECONDS, defaultAir, SWARM_MOST, SWARM_PAUSE, SWARM_STEP, playbackSeconds, type Scored, type SwarmAnswer } from "../shared/room";
import { METERS_PER_POINT, type DailyDive, type DailyRecorded, type GamePrompt, type Verdict } from "../shared/types";
import { currentLanguage } from "./language";

/** Seconds of air the diver has for each prompt. Wrong answers can be retried until it runs out. */
export const AIR_SECONDS = 18;
export const CHAOS_AIR_SECONDS = 8;
export const swarmAir = () => defaultAir("swarm", currentLanguage());
export { DROP_SECONDS };
/** How long a lost chaos dive takes to die, before the end screen. */
export const LOST_SECONDS = 7.5;

/** Unlit when the air ran out before a correct answer. `rarity` is the points that lit it: in a swarm, all its answers'. */
export type Lamp = { depth: number; lit: boolean; rarity: number };
/**
 * In a swarm, `answers` are all the right answers to the prompt, the rarest first, `answer` the rarest, and `rarity` their
 * points in all. `suits` are those its right answers unlock. A right answer outside a swarm has the seconds of air it `took` and those `left`.
 */
export type Result = { answer: string; rarity: number; correct: boolean; answers?: string[]; suits?: number[]; took?: number; left?: number };
/**
 * A chaos dive opens with the diver being dropped off ("drop"). After the last verdict the diver is hauled up ("ascent");
 * at the surface the end screen opens ("done"). A chaos dive ends at the first prompt whose air runs out: the signal is
 * "lost", and then the end screen opens.
 */
export type Phase = "title" | "drop" | "ask" | "verdict" | "ascent" | "lost" | "done";

/**
 * A swarm, as a room's but alone: while the air lasts the diver gives as many answers as they can, and is told only
 * whether each is right (`mine`, which keeps each one's points unseen). Once it is out and "Time's up" has stood a moment,
 * the right ones are played back ("verdict"), the least first, each taking the diver down: `played`, as in `RoomSwarm`.
 */
export type Swarming = {
  mine: (SwarmAnswer & { rarity: number; suit?: number })[];
  /** Whether the answer last said briefly was one given again, not a wrong one. */
  repeated: boolean;
  /** The `phaseTime` the air ran out at. */
  spentAt: number | null;
  played: { scored: Scored[]; out: number; started: boolean } | null;
};
export type Kind = "descend" | "chaos" | "swarm";

/**
 * A daily dive: which day's, and whether it is the player's scored one; if not, `depth` is how deep that one went.
 * `beaten` comes once the scored one's depth is kept.
 */
export type Daily = Omit<DailyDive, "prompts"> & Partial<DailyRecorded>;

export type Game = {
  phase: Phase;
  chaos: boolean;
  /** Null in any dive but a swarm. */
  swarm: Swarming | null;
  daily: Daily | null;
  /** Seconds since the phase began. */
  phaseTime: number;
  prompts: GamePrompt[];
  round: number;
  input: string;
  air: number;
  /** The answer that is with the server, while one is. */
  judging: string | null;
  /** The latest wrong answer to this prompt, and the `phaseTime` at which it was rejected. */
  rejected: { text: string; at: number } | null;
  /** Depth in metres. */
  depth: number;
  lamps: Lamp[];
  result: Result | null;
  results: Result[];
};

export function createGame(): Game {
  return {
    phase: "title", chaos: false, swarm: null, daily: null, phaseTime: 0, prompts: [], round: 0, input: "", air: AIR_SECONDS,
    judging: null, rejected: null, depth: 0, lamps: [], result: null, results: [],
  };
}

export const fullAir = (game: Game) => (game.swarm ? swarmAir() : game.chaos ? CHAOS_AIR_SECONDS : AIR_SECONDS);
const swarming = (): Swarming => ({ mine: [], repeated: false, spentAt: null, played: null });
/** Whether a chaos dive ended because the air ran out. */
export const lostDive = (game: Game) => game.chaos && game.results.at(-1)?.correct === false;

export function ascentSeconds(depth: number): number {
  return 1 + 2 * Math.min(1, depth / 5000);
}

function enter(game: Game, phase: Phase) {
  game.phase = phase;
  game.phaseTime = 0;
}

function finish(game: Game, result: Result) {
  game.result = result;
  game.results.push(result);
  enter(game, "verdict");
}

/** The ids of the built-in packs and of the player's own packs a dive draws from; `market` only in a room, as marketplace packs are not played alone. */
export type Chosen = { builtIn: string[]; own: string[]; market?: string[] };

/** Without `packs`, the dive draws from the built-in packs of the player's language. Says whether the dive began. */
export async function start(game: Game, packs?: Chosen, kind: Kind = "descend"): Promise<boolean> {
  const query = new URLSearchParams(packs && { builtIn: packs.builtIn.join(","), own: packs.own.join(",") });
  if (kind === "swarm") query.set("swarm", "1");
  const res = await fetch(query.size ? `/api/game?${query}` : "/api/game");
  if (!res.ok) return false;
  const { prompts } = (await res.json()) as { prompts: GamePrompt[] };
  const chaos = kind === "chaos";
  Object.assign(game, createGame(), { prompts, chaos, swarm: kind === "swarm" ? swarming() : null });
  game.air = fullAir(game);
  enter(game, chaos ? "drop" : "ask");
  return true;
}

/** Today's daily dive, in normal mode. Says whether it began. */
export async function startDaily(game: Game): Promise<boolean> {
  const res = await fetch("/api/daily", { method: "POST" });
  if (!res.ok) return false;
  const { prompts, ...daily } = (await res.json()) as DailyDive;
  Object.assign(game, createGame(), { prompts, daily });
  enter(game, "ask");
  return true;
}

/** Keeps how deep the scored daily dive went: when it ends, or when it is left, which ends it too. */
function recordDaily(game: Game) {
  const daily = game.daily;
  if (!daily?.scored) return;
  void fetch(`/api/daily/${daily.day}`, { method: "PUT", body: JSON.stringify({ depth: Math.round(game.depth) }) })
    .then((res) => (res.ok ? (res.json() as Promise<DailyRecorded>) : null))
    .then((recorded) => recorded && (daily.beaten = recorded.beaten), () => {});
}

export function keepCard(day: string, picture: Blob, text: string) {
  const form = new FormData();
  form.set("picture", picture);
  form.set("text", text);
  void fetch(`/api/daily/${day}/card`, { method: "PUT", body: form }).catch(() => {});
}

function fail(game: Game) {
  game.lamps.push({ depth: game.depth, lit: false, rarity: 0 });
  finish(game, { answer: "", rarity: 0, correct: false });
  if (game.chaos) enter(game, "lost");
}

/** A wrong answer only costs the time it took. */
async function attempt(game: Game) {
  const prompt = game.prompts[game.round]!;
  const typed = game.input.trim();
  game.input = "";
  game.judging = typed;
  const res = await fetch("/api/answer", {
    method: "POST",
    body: JSON.stringify({ promptId: prompt.id, answer: typed }),
  });
  const verdict = (await res.json()) as Verdict;
  // The dive was left while the answer was with the server: it counts for nothing.
  if (game.prompts[game.round] !== prompt) return;
  game.judging = null;
  if (verdict.answer !== null) {
    game.depth += verdict.rarity * METERS_PER_POINT;
    game.lamps.push({ depth: game.depth, lit: true, rarity: verdict.rarity });
    const air = { took: fullAir(game) - game.air, left: game.air };
    finish(game, { answer: verdict.answer, rarity: verdict.rarity, correct: true, ...(verdict.suit === undefined ? {} : { suits: [verdict.suit] }), ...air });
  } else if (game.air <= 0) {
    fail(game);
  } else {
    game.rejected = { text: typed, at: game.phaseTime };
  }
}

/**
 * One answer of a swarm, judged by the pack alone while the air lasts on: one given already, by the pack's name for it
 * or as typed, is turned away. One judged after the playback has begun counts for nothing.
 */
async function give(game: Game, swarm: Swarming) {
  const prompt = game.prompts[game.round]!;
  const typed = game.input.trim();
  game.input = "";
  if (swarm.mine.length >= SWARM_MOST) return;
  const again = () => {
    game.rejected = { text: typed, at: game.phaseTime };
    swarm.repeated = true;
  };
  if (swarm.mine.some((one) => one.text.toLowerCase() === typed.toLowerCase())) return again();
  const res = await fetch("/api/answer", { method: "POST", body: JSON.stringify({ promptId: prompt.id, answer: typed, swarm: true }) });
  const verdict = (await res.json()) as Verdict;
  if (game.swarm !== swarm || game.prompts[game.round] !== prompt || game.phase !== "ask") return;
  if (verdict.answer !== null && swarm.mine.some((one) => one.answer === verdict.answer)) return again();
  swarm.mine.push({ text: typed, answer: verdict.answer, rarity: verdict.rarity, suit: verdict.suit });
  if (verdict.answer !== null) return;
  game.rejected = { text: typed, at: game.phaseTime };
  swarm.repeated = false;
}

/** The air never stops in a swarm: answers are judged while the diver gives more. */
function tickSwarm(game: Game, swarm: Swarming, dt: number) {
  if (game.phase === "ask") {
    game.air = Math.max(0, game.air - dt);
    if (game.air > 0) return;
    // What is still typed as the air runs out goes as one more answer, judged while "Time's up" stands.
    if (swarm.spentAt === null) {
      swarm.spentAt = game.phaseTime;
      if (game.input.trim()) void give(game, swarm);
    }
    if (game.phaseTime < swarm.spentAt + SWARM_PAUSE) return;
    const scored = swarm.mine.flatMap(({ answer, rarity }): Scored[] => (answer === null ? [] : [{ answer, rarity, shared: 1, points: rarity }]));
    swarm.played = { scored: scored.toSorted((a, b) => a.points - b.points), out: 0, started: true };
    game.rejected = null;
    enter(game, "verdict");
  }
  if (game.phase !== "verdict" || !swarm.played) return;
  // The camera is on the diver already, so the first answer comes out at once.
  const { scored } = swarm.played;
  const out = Math.min(scored.length, Math.floor(game.phaseTime / SWARM_STEP) + 1);
  for (const one of scored.slice(swarm.played.out, out)) game.depth += one.points * METERS_PER_POINT;
  swarm.played.out = out;
  if (game.phaseTime < playbackSeconds(scored.length, 0)) return;
  const points = scored.reduce((sum, one) => sum + one.points, 0);
  const answers = scored.toReversed().map((one) => one.answer);
  game.lamps.push({ depth: game.depth, lit: points > 0, rarity: points });
  const suits = [...new Set(swarm.mine.flatMap((one) => (one.suit === undefined ? [] : [one.suit])))];
  game.results.push({ answer: answers[0] ?? "", rarity: points, correct: points > 0, answers, ...(suits.length ? { suits } : {}) });
  game.swarm = swarming();
  next(game);
}

function next(game: Game) {
  game.round++;
  game.input = "";
  game.air = fullAir(game);
  game.rejected = null;
  game.result = null;
  const last = game.round === game.prompts.length;
  enter(game, last ? "ascent" : "ask");
  if (last) recordDaily(game);
}

/** Nothing of the dive is kept but a scored daily dive's depth, so no end screen opens. */
export function leave(game: Game) {
  if (game.phase === "ask" || game.phase === "verdict") recordDaily(game);
  Object.assign(game, createGame());
}

/** When the air runs out, whatever is typed gets one last chance. */
export function tick(game: Game, dt: number) {
  game.phaseTime += dt;
  if (game.phase === "ascent" && game.phaseTime >= ascentSeconds(game.depth)) enter(game, "done");
  if (game.phase === "drop" && game.phaseTime >= DROP_SECONDS) enter(game, "ask");
  if (game.phase === "lost" && game.phaseTime >= LOST_SECONDS) enter(game, "done");
  if (game.swarm) return tickSwarm(game, game.swarm, dt);
  // No air is used while an answer is being judged: that wait is not the diver's doing.
  if (game.phase !== "ask" || game.judging) return;
  game.air = Math.max(0, game.air - dt);
  if (game.air > 0) return;
  if (game.input.trim()) void attempt(game);
  else fail(game);
}

export function pressEnter(game: Game) {
  if (game.phase === "title") {
    void start(game);
  } else if (game.phase === "done") {
    // Closing the end screen leads back to the title. Not at once, in case Enter was pressed during the ascent.
    if (game.phaseTime > 1) Object.assign(game, createGame());
  } else if (game.phase === "ask" && game.swarm) {
    if (game.input.trim() && game.air > 0) void give(game, game.swarm);
  } else if (game.phase === "ask") {
    if (game.input.trim() && !game.judging) void attempt(game);
  } else if (game.phase === "verdict" && !game.swarm && game.phaseTime > 0.4) {
    next(game);
  }
}
