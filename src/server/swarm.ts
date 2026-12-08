import {
  GRACE_SECONDS, SWARM_LEAD, SWARM_MOST, SWARM_PAUSE, playbackSeconds,
  type DiverView, type Finish, type Said, type Scored, type SwarmView,
} from "../shared/room";
import { MAX_ANSWER_LENGTH, METERS_PER_POINT, type GamePrompt, type Verdict } from "../shared/types";
import type { Clock } from "./dive";
import { judge, named, normalize, type PromptEntry, type PromptIndex } from "./game";

export type SwarmSetup = {
  index: PromptIndex;
  prompts: GamePrompt[];
  order: number[];
  /** Seconds everyone has to answer each prompt. */
  air: number;
  clock: Clock;
  /** Counts an answer; `apart` when it must not count with normal play's (see `countedInSwarm`). */
  heard: (promptId: string, typed: string, verdict: Verdict, apart: boolean) => void;
  changed: () => void;
  ended: (finish: Finish[]) => void;
};

/** An answer a diver gave, with the points of its tier, which they are not shown until it is played back. */
type Given = { text: string; verdict: Verdict };
type Diver = { id: number; depth: number; lamps: DiverView["lamps"]; points: number };

/**
 * Whether the answers given to a prompt in a swarm count with the rest. A player listing all they can think of gives
 * answers normal play's one answer would not, so a prompt both ask keeps the counts of normal play alone and those of
 * swarms apart, for what its list misses. A prompt asked only in swarms has no other counts: its right answers say what
 * swarming players list, and its wrong ones what its list misses.
 */
export const countedInSwarm = (entry: PromptEntry) => !entry.play.includes("normal");

/**
 * What each diver's right answers score once the air is out. An answer given by more than one diver is shared: each
 * gets its points divided by how many gave it, to the nearest whole point. The least first; equal ones in the order given.
 */
export function score(given: Map<number, Verdict[]>): Map<number, Scored[]> {
  const givers = new Map<string, number>();
  for (const verdicts of given.values()) for (const { answer } of verdicts) if (answer !== null) givers.set(answer, (givers.get(answer) ?? 0) + 1);
  return new Map(
    [...given].map(([id, verdicts]) => {
      const right = verdicts.filter((verdict) => verdict.answer !== null);
      const scored = right.map(({ answer, rarity }): Scored => {
        const shared = givers.get(answer!)!;
        return { answer: answer!, rarity, shared, points: Math.round(rarity / shared) };
      });
      return [id, scored.toSorted((a, b) => a.points - b.points)];
    }),
  );
}

/**
 * One prompt for everyone at once: while the air lasts each diver gives as many answers as they can, and is told only
 * whether each is right. Then the answers are scored, and each diver's are played back in turn, the shallowest first
 * so that the leader comes last, the diver going deeper by what they scored. Answers are judged by the pack alone.
 */
export class Swarm {
  private round = 0;
  private phase: SwarmView["phase"] = "typing";
  /** The divers still in the swarm, in the order their answers to the prompt are played back. */
  private present: number[];
  private divers: Diver[];
  private given = new Map<number, Given[]>();
  private again = new Map<number, { text: string; count: number }>();
  private agains = 0;
  private scored = new Map<number, Scored[]>();
  /** In the playback, where the diver whose answers are being played stands in `present`. */
  private showing = 0;
  private lead = SWARM_LEAD;
  /** When the air runs out, or the playback of the diver showing ends. */
  private deadline = 0;
  private said = new Map<number, Said[]>();
  private cancel = () => {};
  private over = false;

  constructor(private setup: SwarmSetup) {
    this.present = [...setup.order];
    this.divers = setup.order.map((id) => ({ id, depth: 0, lamps: [], points: 0 }));
  }

  start() {
    this.ask();
  }

  /** Stop for good, without an ending: the room is gone, or the host ended the dive. */
  close() {
    this.over = true;
    this.cancel();
  }

  get prompt(): GamePrompt {
    return this.setup.prompts[this.round]!;
  }

  /** Whether what a player says names any answer to the prompt: while it is asked, every answer may still be someone's. */
  gives(text: string): boolean {
    const entry = this.setup.index.get(this.prompt.id);
    return !!entry && named(entry, text).length > 0;
  }

  /** The swarm as player `you` is sent it: their own answers, and of the others only how many they have given. */
  view(you: number): SwarmView {
    const playing = this.phase === "playback";
    const shown = (id: number) => playing && this.present.indexOf(id) <= this.showing;
    return {
      prompt: this.prompt,
      round: this.round,
      rounds: this.setup.prompts.length,
      order: this.present,
      phase: this.phase,
      left: Math.max(0, (this.deadline - this.setup.clock.now()) / 1000),
      showing: playing ? (this.present[this.showing] ?? null) : null,
      lead: this.lead,
      mine: (this.given.get(you) ?? []).map(({ text, verdict }) => ({ text, answer: verdict.answer })),
      again: this.again.get(you) ?? null,
      divers: this.divers.map((diver) => ({
        ...diver,
        count: this.given.get(diver.id)?.length ?? 0,
        scored: shown(diver.id) ? (this.scored.get(diver.id) ?? []) : null,
      })),
    };
  }

  /**
   * One answer from diver `id`, while the air lasts (and the grace after it, for an answer sent as it ran out). An answer
   * they gave already, by any spelling, is turned away; so is any beyond the most a prompt takes.
   */
  answer(id: number, text: string) {
    if (this.over || this.phase !== "typing" || this.setup.clock.now() > this.deadline + GRACE_SECONDS * 1000 || !this.present.includes(id)) return;
    const typed = String(text ?? "").trim().slice(0, MAX_ANSWER_LENGTH);
    const given = this.given.get(id) ?? [];
    if (!typed || given.length >= SWARM_MOST) return;
    const verdict = judge(this.setup.index, this.prompt.id, typed)!;
    const same = (one: Given) =>
      verdict.answer !== null ? one.verdict.answer === verdict.answer : one.verdict.answer === null && normalize(one.text) === normalize(typed);
    if (given.some(same)) this.again.set(id, { text: typed, count: ++this.agains });
    else {
      this.given.set(id, [...given, { text: typed, verdict }]);
      this.setup.heard(this.prompt.id, typed, verdict, !countedInSwarm(this.setup.index.get(this.prompt.id)!));
    }
    this.setup.changed();
  }

  /** A diver left the room: what they gave goes with them, and if their answers were being played, the next diver's are. */
  drop(id: number) {
    if (this.over || !this.present.includes(id)) return;
    const at = this.present.indexOf(id);
    this.present = this.present.filter((other) => other !== id);
    this.divers = this.divers.filter((diver) => diver.id !== id);
    this.given.delete(id);
    this.scored.delete(id);
    if (!this.present.length) return this.finish();
    if (this.phase !== "playback" || at > this.showing) return this.setup.changed();
    if (at < this.showing) {
      this.showing--;
      return this.setup.changed();
    }
    this.cancel();
    this.show();
  }

  /** The prompt is asked: everyone answers until the air runs out. */
  private ask() {
    this.phase = "typing";
    // Set as the prompt is asked, so that every screen knows who comes first as the air runs out. Ties keep the order drawn.
    const depth = (id: number) => this.divers.find((diver) => diver.id === id)!.depth;
    this.present = this.present.toSorted((a, b) => depth(a) - depth(b));
    this.given.clear();
    this.again.clear();
    this.scored.clear();
    this.deadline = this.setup.clock.now() + this.setup.air * 1000;
    this.cancel = this.setup.clock.after((this.setup.air + SWARM_PAUSE) * 1000, () => this.playback());
    this.setup.changed();
  }

  private playback() {
    this.phase = "playback";
    this.scored = score(new Map(this.present.map((id) => [id, (this.given.get(id) ?? []).map((one) => one.verdict)])));
    this.showing = 0;
    // Every screen's camera set off for the first diver as the air ran out, and is there by now.
    this.show(0);
  }

  /** The answers of the diver `showing` are played, one every step after the camera has come to them, and held after the last; then the next diver's. */
  private show(lead = SWARM_LEAD) {
    const id = this.present[this.showing];
    if (id === undefined) return this.next();
    const scored = this.scored.get(id) ?? [];
    this.lead = lead;
    const seconds = playbackSeconds(scored.length, lead);
    this.deadline = this.setup.clock.now() + seconds * 1000;
    this.cancel = this.setup.clock.after(seconds * 1000, () => {
      this.settle(id, scored);
      this.showing++;
      this.show();
    });
    this.setup.changed();
  }

  /** What a diver scored on the prompt takes them down, and hangs a lamp, lit if they scored at all. */
  private settle(id: number, scored: Scored[]) {
    const diver = this.divers.find((one) => one.id === id)!;
    const points = scored.reduce((sum, one) => sum + one.points, 0);
    diver.points += points;
    diver.depth += points * METERS_PER_POINT;
    diver.lamps.push({ depth: diver.depth, lit: points > 0, rarity: points });
    const said = this.said.get(id) ?? [];
    const answers = scored.toReversed().map((one) => one.answer);
    const suits = [...new Set((this.given.get(id) ?? []).flatMap(({ verdict }) => (verdict.suit === undefined ? [] : [verdict.suit])))];
    said.push({ prompt: this.prompt.text, answer: answers[0] ?? null, rarity: points, answers, ...(suits.length ? { suits } : {}) });
    this.said.set(id, said);
  }

  private next() {
    if (++this.round >= this.setup.prompts.length) return this.finish();
    this.ask();
  }

  /** The swarm is over, and the deepest diver wins. */
  private finish() {
    this.over = true;
    this.cancel();
    const deepest = Math.max(...this.divers.map((diver) => diver.depth));
    const finish = this.divers.map(({ id, depth, lamps, points }): Finish =>
      ({ id, depth, won: depth === deepest, place: 0, points, lamps, said: this.said.get(id) ?? [], outAt: null }));
    finish.toSorted((a, b) => b.depth - a.depth).forEach((one, i) => (one.place = i + 1));
    this.setup.ended(finish);
  }
}
