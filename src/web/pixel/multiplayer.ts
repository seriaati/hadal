import { BAR_FULL, CHAT_EVERY, CHAT_MAX, HEARTS, MAX_PLAYERS, MODES, ROOM_CODE_LENGTH, airRange, type Refusal, type RoomPlayer, type RoomSettings, type RoomView } from "../../shared/room";
import type { Language } from "../../shared/language";
import { METERS_PER_POINT, NICKNAME_MAX, type PackSummary } from "../../shared/types";
import { inDiscord, instanceId, siteAddress } from "../discord";
import { currentLanguage, t } from "../language";
import type { RoomLog } from "./ending";
import { RoomClient, type Heard } from "../room";
import { RoomDive } from "../roomdive";
import { RoomSwarm } from "../roomswarm";
import type { Sound } from "../sound";
import { LOST_SECONDS, ascentSeconds, createGame, type Game } from "../state";
import type { AccountPanel } from "./account";
import { builtInRows, packRows, type PackChoice } from "./choice";
import { CALL_SECONDS, CROWN_SECONDS, GLINT_SECONDS, GOING_SECONDS, LANTERN, type Going, LANTERN_OUT, type Chat, type Crew, type Draft, type Turn } from "./scene";
import type { Diver, Field, Part, Step, Ui } from "./ui";
import type { Wardrobe } from "./wardrobe";

/** What is wrong with a typed room code, said before asking the server. Either case is accepted, as the server accepts it. */
export function codeProblem(code: string): string | undefined {
  const words = t().rooms;
  if (!code) return words.noCode;
  if (!/^[a-z]+$/i.test(code)) return words.codeLetters;
  if (code.length !== ROOM_CODE_LENGTH) return words.codeLength(ROOM_CODE_LENGTH);
}

/**
 * Where a refusal is said: under the field it is about, before the last line, in the room's set-up, under "Copy the link",
 * under "Start the dive", or under the room's first lines when a change between ghost and diver is refused; or over the
 * player's own diver, in the place of what they said.
 */
type Where = "code" | "name" | "end" | "settings" | "copy" | "start" | "ghost" | "said";
const REFUSALS: Record<Refusal, Where> = {
  "no-room": "code",
  full: "code",
  "ghosts-full": "ghost",
  "no-place": "ghost",
  "no-divers": "start",
  "name-taken": "name",
  "bad-name": "name",
  "bad-suit": "end",
  "not-host": "settings",
  "bad-settings": "settings",
  "no-packs": "start",
  "no-prompts": "start",
  banned: "code",
  "gives-answer": "said",
  muted: "said",
};

/** A lantern that is out, a little paler than in the sea so it reads on the dark. */
const COLD_LANTERN = LANTERN_OUT.map((row) => row.replace(/[rR34]/g, (char) => ({ r: "5", R: "6", "3": "4", "4": "5" })[char]!));
const DESCEND = ["oo.oo", ".ooo.", "..o..", ".....", "aa.aa", ".aaa.", "..a.."];
const DESCEND_DIM = DESCEND.map((row) => row.replace(/[oa]/g, "5"));

/** How long, in seconds, what the host has just changed is hot; and the least time between two of the pings that say so. */
const HOT_SECONDS = 3;
const RESET_SECONDS = 1;

/** The air is set in steps of this many seconds: a swarm's, which goes higher, in bigger ones, so its slider has as many pips. */
const airStep = (mode: RoomSettings["mode"]) => (mode === "swarm" ? 10 : 5);

/** How long "Copy the link" says the link was copied, in milliseconds. */
const COPIED_FOR = 2000;

/** Where the browser keeps the settings of the last room the player was host of, to start their next room with. */
const SETTINGS = "hadal:room-settings";

function rememberedSettings(): Partial<RoomSettings> | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS) ?? "null") as (Partial<RoomSettings> & { language?: Language }) | null;
    if (!saved) return undefined;
    const { language, ...settings } = saved;
    // The built-in packs were chosen in the language the game was in then: in another, the room starts with that one's.
    if (language !== currentLanguage()) delete settings.builtIn;
    return settings;
  } catch {
    return undefined;
  }
}

/** Which packs a room plays, out of `all` built-in ones: in a few words for the host's set-up, or in full for the others. */
function packsOf({ builtIn: { length: built }, ownPacks, marketPacks }: RoomSettings, all: number, full: boolean): string {
  const some = built && built === all ? "all" : built;
  const own = ownPacks.length + marketPacks.length;
  return full ? t().rooms.packsFull(some, own) : t().rooms.packsShort(some, own);
}

export class MultiplayerPanel {
  client = new RoomClient((message) => this.hear(message));
  private busy = false;
  private refused: [Where, string] | null = null;
  /** Why the player is back at the first step. */
  private note = "";
  diving = false;
  /** When the server last said how the dive stands, in seconds. */
  private sent = 0;
  private dive = new RoomDive();
  private swarm = new RoomSwarm();
  /** What the player last sent as typed, on their turn. */
  private typed = "";
  /** The turn ("round:diver"), or the prompt of a swarm ("swarm:round"), whose air ran out on the player's own clock. */
  private spent = "";
  /** The air the host has just set, until the room comes back with it. */
  private air: number | null = null;
  /** The host has changed the settings, and the room has not yet come back with them; and the settings as last seen. */
  private changing = false;
  private seenSettings = "";
  /** What the host last changed, and when, in seconds; and when the ping that said so was last heard. */
  private changed: { keys: (keyof RoomSettings)[]; at: number } | null = null;
  private pinged = -Infinity;
  private packs: PackSummary[] = [];
  /** The marketplace packs the player added, which a host may play. */
  private market: PackSummary[] = [];
  private builtIn: PackSummary[] = [];
  /** The language the built-in packs were asked for in, and the server last told of. */
  private language: Language | null = null;
  /** The suit last sent to the room, until the room comes back. */
  private dressed: number | null = null;
  private copiedAt = -Infinity;
  /** The code of the room whose link opened the game, until it is joined. */
  private linked = "";
  /** Every diver's place in the room the player tried to join was taken: they may join it as a ghost. */
  private full = false;
  /** Each diver's hearts in the dive, as the server last said. */
  private hearts = new Map<number, number>();
  /** The player whose step the host has open, and which of "Transfer host", "Remove" and "Ban" one more press does. */
  private picked: number | null = null;
  private doomed: "" | "crown" | "remove" | "ban" = "";
  /** Leaving the room asks "Sure?" on the step's name: one more way out leaves. */
  private leaving = false;
  /** What each player last said in the room, by id, and when, in seconds; and how often each has spoken. */
  private said = new Map<number, { text: string; at: number; bad?: boolean }>();
  private spoken = new Map<number, number>();
  /** When the player last said something, by `performance.now()`; and when they made or joined the room, in seconds. */
  private spokeAt = -Infinity;
  private joinedAt = -Infinity;
  /** Divers who have just gone out of the room, as they were last seen, how they went and when, in seconds. */
  private departing: { crew: Crew; how: Going; at: number }[] = [];
  /** When each player who was a ghost became a diver again, by id, in seconds. */
  private returned = new Map<number, number>();
  /** The divers as last shown, so that one who goes is seen off from where they were. */
  private shown: Crew[] = [];
  /** The room's host as the server last said, and the last time the crown passed: to whom, from whom, and when. */
  private host: { code: string; id: number; name: string } | null = null;
  private crowned: { id: number; from: string; at: number } | null = null;
  /** Who was ready, and who was a ghost, by room code and id, as the server last said. */
  private ready = new Map<string, boolean>();
  private ghostly = new Map<string, boolean>();
  /** When the host last called those who are not ready, and when that was last heard, in seconds. */
  private called = -Infinity;
  private rung = -Infinity;
  /**
   * The room's dive that has just ended: its log, the diver the camera follows up, and when it ended and how long
   * the haul up takes, in seconds. At the surface the end screen opens; closing it goes back to the room.
   */
  ending: { log: RoomLog; follow: number; you: number; at: number; rise: number } | null = null;
  /** The player was taken out of the room, or the connection was lost, while the end screen was open: closing it goes back to the first step. */
  private gone = false;
  /**
   * The player's own chaos dive was lost: when, in seconds, and the dive and divers as they were then. Until its last
   * words are said the player sees that moment, then they watch the rest of the dive.
   */
  private lost: { at: number; game: Game; crew: Crew[] } | null = null;

  constructor(
    private ui: Ui,
    private account: AccountPanel,
    private sound: Sound,
    private wardrobe: Wardrobe,
  ) {}

  show() {
    this.note = "";
    // Asked each time: the language, and with it the built-in packs, may have changed.
    this.loadBuiltIn();
    this.ui.go(this.first);
    if (inDiscord) this.ui.go(this.channel, "enter");
  }

  private loadBuiltIn() {
    const language = (this.language = currentLanguage());
    void fetch("/api/builtin").then(async (res) => {
      const packs = res.ok ? ((await res.json()) as PackSummary[]) : null;
      // The language may have changed again while they were asked.
      if (packs && language === currentLanguage()) this.builtIn = packs;
    });
  }

  joinByLink(code: string) {
    this.show();
    this.linked = code;
    this.ui.go(this.join, "name");
  }

  private link(code: string): string {
    return `${siteAddress()}/?room=${code}`;
  }

  /** Whether the player is in a room, with no dive on and no dive's end on screen. */
  get lobby(): boolean {
    return !!this.client.view && !this.diving && !this.ending && this.ui.holds(this.room);
  }

  /** Called every frame: leaving the room's step leaves the room, and leaving multiplayer ends the connection. */
  update() {
    // The player has left, the crown has passed or the dive has ended: their step has nothing more to do.
    const view = this.client.view;
    const host = view?.players.find((player) => player.id === view.you)?.host;
    if (this.ui.top === this.playerStep && (!host || this.ending || !view!.players.some((player) => player.id === this.picked))) this.ui.back();
    // The connection keeps the language it was opened in, from room to room, until it is told another.
    if (this.language && this.language !== currentLanguage()) {
      this.loadBuiltIn();
      if (this.client.connected) this.client.send({ type: "language", language: this.language! });
    }
    if (this.diving || this.ending) return;
    if (!this.ui.holds(this.first)) return this.client.close();
    if (this.client.view && !this.ui.holds(this.room)) return this.client.leave();
    // A suit put on in the wardrobe opened from the room is worn in it.
    const me = view?.players.find((player) => player.id === view.you);
    const worn = this.wardrobe.worn;
    if (me && me.suit !== worn && this.dressed !== worn) {
      this.dressed = worn;
      this.client.send({ type: "suit", suit: worn });
    }
  }

  /** In a dive the host may press another diver's name to open what they can do to them. */
  pickable(name: string | null): RoomPlayer | undefined {
    const view = this.client.view;
    const you = view?.players.find((one) => one.id === view.you);
    if (!this.diving || !you?.host) return undefined;
    return view!.players.find((one) => one.nickname === name && one !== you);
  }

  pick(player: RoomPlayer) {
    this.picked = player.id;
    this.doomed = "";
    this.open(this.playerStep);
  }

  /**
   * The divers to hang in the sea: in a dive, in its order, with the camera on the one whose turn it is and only their
   * lantern burning; before it, the room's, with the camera on the player's own; or the player's own alone while they make or join one.
   */
  crew(): Crew[] | null {
    if (this.dying) return this.lost!.crew;
    const view = this.client.view;
    if (this.ending) {
      const { log, follow, you } = this.ending;
      const left = 1 - this.risen();
      return log.divers.map((diver, slot) => {
        const out = diver.outAt !== null;
        const host = view?.players.find((player) => player.id === diver.id)?.host;
        return { slot, suit: diver.suit, name: diver.name, lit: !out, focus: diver.id === follow, depth: diver.depth * left, lamps: diver.lamps, depthLabel: diver.id !== you, out, hauled: true, host };
      });
    }
    const swarm = this.diving && view?.swarm;
    if (swarm) {
      const focus = this.swarmFocus(view);
      const divers = swarm.divers.flatMap((diver, slot): Crew[] => {
        const player = view.players.find((one) => one.id === diver.id);
        // While the air lasts every diver answers; then only the one whose answers are played back.
        const lit = swarm.phase === "typing" || diver.id === swarm.showing;
        const { lamps } = diver;
        const played = diver.id === swarm.showing ? this.swarm.played : null;
        const depth = diver.depth + (played?.scored.slice(0, played.out).reduce((sum, one) => sum + one.points, 0) ?? 0) * METERS_PER_POINT;
        const crowned = this.crownedOf(diver.id);
        return player ? [{ slot, suit: player.suit, name: player.nickname, lit, focus: diver.id === focus, depth, lamps, depthLabel: diver.id !== view.you, host: player.host, muted: player.muted, crowned, spoken: diver.count, quick: !!played }] : [];
      });
      return this.place(divers);
    }
    const dive = this.diving && view?.dive;
    if (dive) {
      const longest = view.settings.mode === "longest";
      const divers = dive.divers.flatMap((diver, slot): Crew[] => {
        const player = view.players.find((one) => one.id === diver.id);
        const turn = diver.id === dive.turn;
        const { depth, lamps } = diver;
        const out = diver.out && !turn;
        // Before the first update of the verdict the game's time is still that of the turn.
        const dying = diver.out && turn && dive.verdict ? (this.dive.game.phase === "verdict" ? this.dive.game.phaseTime : 0) : undefined;
        const crowned = this.crownedOf(diver.id);
        return player ? [{ slot, suit: player.suit, name: player.nickname, lit: turn, focus: turn, depth, lamps, depthLabel: diver.id !== view.you, hearts: longest ? diver.hearts : undefined, out, dying, host: player.host, muted: player.muted, crowned }] : [];
      });
      return this.place(divers);
    }
    if (!this.ui.holds(this.first)) return null;
    if (!view) return [{ slot: 0, suit: this.wardrobe.worn, name: "", lit: true, focus: true, depth: 0 }];
    // The host has no ready of their own: starting the dive is it. Ghosts are not in the sea.
    const last = (id: number) => view.last?.divers.find((diver) => diver.id === id)?.depth;
    const now = performance.now() / 1000;
    const returning = (id: number) => {
      const t = now - (this.returned.get(id) ?? -Infinity);
      return t < GOING_SECONDS.ghost ? t : undefined;
    };
    return this.place(
      view.players
        .filter((player) => !player.ghost)
        .map((player, slot) => ({ slot, suit: player.suit, name: player.nickname, lit: player.host || player.ready, focus: player.id === view.you, depth: 0, host: player.host, muted: player.muted, crowned: this.crownedOf(player.id), you: player.id === view.you, lastDepth: last(player.id), reading: player.reading, called: this.calledOf(player), spoken: this.spoken.get(player.id) ?? 0, joined: player.id === view.you ? now - this.joinedAt : undefined, returning: returning(player.id) })),
    );
  }

  /**
   * The diver the camera is on in a swarm: while the air lasts on this screen the player's own (or, for one who only
   * watches, the first diver), then the one whose answers are being played back, or will be first.
   */
  private swarmFocus(view: RoomView): number {
    const swarm = view.swarm!;
    if (swarm.showing !== null) return swarm.showing;
    const out = swarm.left <= performance.now() / 1000 - this.sent;
    return swarm.order.includes(view.you) && !out ? view.you : (swarm.order[0] ?? view.you);
  }

  /** Each diver's place along the boat: one going keeps theirs until they are gone. */
  private place(crew: Crew[]): Crew[] {
    const now = performance.now() / 1000;
    this.departing = this.departing.filter((one) => now - one.at < GOING_SECONDS[one.how]);
    const order = [...crew];
    for (const one of this.departing.toSorted((a, b) => a.crew.slot - b.crew.slot)) {
      order.splice(Math.min(one.crew.slot, order.length), 0, { ...one.crew, going: { how: one.how, t: now - one.at } });
    }
    return (this.shown = order.map((diver, slot) => ({ ...diver, slot })));
  }

  /** Another player went out of the room. */
  private seeOff(id: number, how: Going) {
    const name = this.client.view?.players.find((player) => player.id === id)?.nickname;
    const diver = this.shown.find((one) => one.name === name && !one.going);
    if (diver) this.departing.push({ crew: { ...diver, focus: false, depthLabel: false, host: false, crowned: undefined, called: undefined }, how, at: performance.now() / 1000 });
  }

  private calledOf(player: RoomPlayer): Crew["called"] {
    const t = performance.now() / 1000 - this.called;
    return !player.host && !player.ready && t < CALL_SECONDS ? t : undefined;
  }

  /** The bell is not rung again while it still rings, however often the host presses. */
  private call() {
    this.called = performance.now() / 1000;
    if (this.called - this.rung < CALL_SECONDS) return;
    this.rung = this.called;
    this.sound.call();
  }

  private crownedOf(id: number): Crew["crowned"] {
    if (this.crowned?.id !== id) return undefined;
    const t = performance.now() / 1000 - this.crowned.at;
    return t < CROWN_SECONDS + GLINT_SECONDS ? { from: this.crowned.from, t } : undefined;
  }

  private open(step: () => Step) {
    this.refused = null;
    this.full = false;
    this.note = "";
    this.ui.go(step);
  }

  /** How far the haul up at the end of a dive has come, from 0 to 1. */
  private risen(): number {
    const t = Math.max(0, Math.min(1, (performance.now() / 1000 - this.ending!.at) / this.ending!.rise));
    return t * t * (3 - 2 * t);
  }

  /** Whether the player's own chaos dive has just been lost, and its last words are still being said. */
  private get dying(): boolean {
    return !!this.lost && performance.now() / 1000 - this.lost.at < LOST_SECONDS;
  }

  get surfaced(): boolean {
    return !!this.ending && this.risen() === 1;
  }

  closeEnding() {
    if (!this.ending || performance.now() / 1000 - this.ending.at < this.ending.rise + 1) return;
    this.ending = null;
    this.ui.go(this.first);
    if (this.gone) return void (this.gone = false);
    this.ui.go(this.room, "act");
    if (this.client.view) this.client.send({ type: "seen" });
  }

  /** The dive of the room as a game the scene can draw, while there is one; at its end, the depth unwinding as the divers come up. */
  game(now: number): Game | null {
    if (this.lost && this.dying) return Object.assign(this.lost.game, { phaseTime: now - this.lost.at });
    if (this.ending) {
      const { log, follow } = this.ending;
      const depth = (log.divers.find((diver) => diver.id === follow)?.depth ?? 0) * (1 - this.risen());
      return { ...createGame(), phase: this.surfaced ? "done" : "ascent", chaos: log.mode === "chaos", depth };
    }
    const view = this.client.view;
    const dive = this.diving && view?.dive;
    if (!this.yours) this.typed = "";
    const swarm = this.diving && view?.swarm;
    if (swarm) {
      const game = this.swarm.update(swarm, this.sent, now, this.swarmFocus(view));
      if (this.swarm.fresh.right) this.sound.noted();
      if (this.swarm.ranOut) this.sound.timeUp();
      // Each answer played back rings; a screen that comes back to a playback under way does not ring all it missed.
      for (const one of this.swarm.rung.slice(-2)) this.sound.chime(one.rarity);
      // As the air runs out on the player's own clock, what is still in the box goes as one more answer: the server waits a moment for it.
      if (this.yours && game.air <= 0) {
        if (this.typed.trim()) this.client.send({ type: "answer", text: this.typed });
        this.spent = `swarm:${swarm.round}`;
      }
      return game;
    }
    if (!dive) return null;
    const chaos = view.settings.mode === "chaos";
    const game = this.dive.update(dive, this.sent, now, chaos);
    // The player's air runs out by their own clock, which the server waits a moment for, so the last letters typed count.
    if (this.yours && dive.running && game.air <= 0) {
      this.client.send({ type: "out", text: this.typed });
      this.spent = `${dive.round}:${dive.turn}`;
    }
    // The player's own diver has just gone out of a chaos dive: their screen dies as a single player's does.
    if (chaos && !this.lost && dive.verdict && dive.divers.find((diver) => diver.id === view.you)?.out) {
      // It is their turn, so theirs is the diver in focus.
      const crew = this.crew()!.map((diver) => (diver.focus ? { ...diver, lit: false, dying: undefined } : diver));
      this.lost = { at: now, game: { ...game, phase: "lost", phaseTime: 0, lamps: [...game.lamps], results: [...game.results] }, crew };
      return this.lost.game;
    }
    return game;
  }

  /** What the words of the dive need beyond those of single player. `typed` is what the player has typed. */
  turn(typed: string): Turn | null {
    const view = this.client.view;
    const swarm = this.diving && view?.swarm;
    if (view && swarm) {
      const mine = swarm.divers.find((diver) => diver.id === view.you);
      const showing = view.players.find((player) => player.id === swarm.showing)?.nickname ?? null;
      return {
        air: view.settings.air,
        yours: this.yours,
        taken: [],
        refusedTaken: false,
        ownDepth: this.swarmFocus(view) === view.you ? null : (mine?.depth ?? null),
        watching: view.players.filter((player) => !swarm.order.includes(player.id)).length,
        watcher: !swarm.order.includes(view.you),
        hearts: null,
        bar: 0,
        barFull: BAR_FULL[view.settings.hearts],
        ahead: "",
        offline: this.client.offline,
        swarm: { mine: swarm.mine, repeated: this.swarm.repeated, showing, played: this.swarm.played },
      };
    }
    const dive = this.diving && view?.dive;
    if (!view || !dive) return null;
    const mine = dive.divers.find((diver) => diver.id === view.you);
    const own = dive.turn === view.you ? undefined : mine;
    const counted = view.settings.mode === "longest" && mine && !mine.out;
    const watching = view.players.filter((player) => !dive.order.includes(player.id)).length;
    return {
      air: view.settings.air,
      yours: this.yours,
      taken: dive.taken,
      refusedTaken: !!dive.refused?.taken,
      ownDepth: own?.depth ?? null,
      watching,
      watcher: !dive.order.includes(view.you),
      hearts: counted ? mine.hearts : null,
      bar: mine?.bar ?? 0,
      barFull: BAR_FULL[view.settings.hearts],
      ahead: this.ahead ? typed : "",
      offline: this.client.offline,
    };
  }

  /** Whether it is the player's turn to answer, and an answer is wanted. */
  get yours(): boolean {
    const view = this.client.view;
    const swarm = view?.swarm;
    if (swarm) return this.diving && swarm.phase === "typing" && swarm.order.includes(view.you) && this.spent !== `swarm:${swarm.round}`;
    const dive = view?.dive;
    return !!dive && this.diving && dive.turn === view.you && !dive.verdict && !dive.dropLeft && !this.dying && this.spent !== `${dive.round}:${dive.turn}`;
  }

  /** Whether the player may type an answer ahead of their turn: they are in the dive, and it is not their turn. */
  get ahead(): boolean {
    const view = this.client.view;
    return !!view?.dive && this.diving && view.dive.order.includes(view.you) && !this.yours && !this.dying;
  }

  type(text: string) {
    if (!this.yours || text === this.typed) return;
    this.typed = text;
    // In a swarm nobody sees what the others type.
    if (!this.client.view?.swarm) this.client.send({ type: "typing", text });
  }

  /** Says whether it was sent. */
  answer(text: string): boolean {
    if (!this.yours || this.client.view!.dive?.judging || !text.trim()) return false;
    this.client.send({ type: "answer", text });
    this.typed = "";
    return true;
  }

  /** Whether the player is the host of the dive under way, who may end it for everyone. */
  get ends(): boolean {
    const view = this.client.view;
    return this.diving && !!view?.players.find((player) => player.id === view.you)?.host;
  }

  endDive() {
    this.client.send({ type: "end" });
  }

  leaveDive() {
    this.diving = false;
    this.lost = null;
    this.client.close();
    this.ui.close();
  }

  private hear(message: Heard) {
    if (message.type === "gone") return this.seeOff(message.id, message.how);
    if (message.type === "called") return this.call();
    if (message.type === "chat") return this.heard(message.id, message.text);
    // What was refused stays with the player, in the place of what they meant to say.
    if (message.type === "refused" && REFUSALS[message.reason] === "said") {
      const you = this.client.view?.you;
      if (you !== undefined) this.said.set(you, { text: t().rooms.refusals[message.reason], at: performance.now() / 1000, bad: true });
      this.announce(t().rooms.refusals[message.reason]);
      return;
    }
    this.busy = false;
    const entering = this.ui.top === this.create || this.ui.top === this.join || this.ui.top === this.channel;
    if (message.type === "room") {
      this.air = null;
      this.dressed = null;
      this.sent = performance.now() / 1000;
      const { code, players, settings, you } = message.room;
      // What the host has just changed is remembered, to start their next room with.
      const seen = JSON.stringify(settings);
      if (this.changing && seen !== this.seenSettings && players.find((player) => player.id === you)?.host) {
        this.changing = false;
        try {
          localStorage.setItem(SETTINGS, JSON.stringify({ ...settings, language: currentLanguage() }));
        } catch {
          // Without storage the next room starts as a new one does.
        }
      }
      // A guest sees what the host has just changed, and hears that it put their lantern out.
      const before = this.host?.code === code && this.seenSettings ? (JSON.parse(this.seenSettings) as RoomSettings) : null;
      const reset = !!before && seen !== this.seenSettings && !players.find((player) => player.id === you)?.host;
      if (reset) {
        this.changed = { keys: (Object.keys(settings) as (keyof RoomSettings)[]).filter((key) => JSON.stringify(settings[key]) !== JSON.stringify(before[key])), at: this.sent };
        if (this.sent - this.pinged >= RESET_SECONDS) {
          this.pinged = this.sent;
          this.sound.reset();
        }
      }
      this.seenSettings = seen;
      const host = players.find((player) => player.host);
      if (host && this.host?.code === code && this.host.id !== host.id) this.crowned = { id: host.id, from: this.host.name, at: this.sent };
      this.host = host ? { code, id: host.id, name: host.nickname } : null;
      // A dive takes the screen as it begins, and gives it back to the room when it ends.
      const diving = message.room.dive !== null || message.room.swarm !== null;
      // The ping of a change stands for the lanterns it put out.
      this.hearLanterns(message.room, diving !== this.diving || reset);
      this.hearGhosts(message.room);
      this.hearHearts(message.room);
      if (diving !== this.diving) {
        this.diving = diving;
        this.refused = null;
        this.leaving = false;
        if (diving) {
          this.lost = null;
          this.spent = "";
          this.dive.reset();
          this.swarm.reset();
          this.ui.close();
        } else if (message.room.last?.divers.length) {
          // A dive that ended with no divers in it (only watchers stayed) has nobody to haul up.
          this.ending = this.endingOf(message.room);
        } else {
          // A dive the host ended may find a player with its Escape step open.
          this.ui.close();
          this.ui.go(this.first);
          this.ui.go(this.room, "act");
        }
        return;
      }
      if (!entering) return;
      // The room is made or joined: it takes the place of the step that asked for it.
      this.refused = null;
      this.linked = "";
      this.leaving = false;
      this.said.clear();
      this.spoken.clear();
      this.joinedAt = performance.now() / 1000;
      this.ui.back();
      this.ui.go(this.room, "act");
    } else if (message.type === "refused") {
      this.air = null;
      this.changing = false;
      const where = REFUSALS[message.reason];
      this.refused = [where, t().rooms.refusals[message.reason]];
      if (message.reason === "full") this.full = true;
      if (where === "code" || where === "name") this.ui.focus(where);
    } else if (entering) {
      this.refused = ["end", t().noAnswer];
    } else if (this.ending) {
      // The end screen stays open; closing it leads out of the room.
      this.note = this.goneNote(message);
      this.gone = true;
    } else if (this.diving || this.ui.holds(this.room)) {
      this.note = this.goneNote(message);
      if (this.diving) {
        this.diving = false;
        this.ui.close();
        this.ui.go(this.first);
      }
      while (this.ui.top !== this.first) this.ui.back();
    }
  }

  /** What each diver last said, for the scene to show, in the room and in its dive. */
  chat(): Chat[] {
    const view = this.client.view;
    if (!view || !(this.lobby || this.diving)) return [];
    const now = performance.now() / 1000;
    return view.players.flatMap((player) => {
      const said = this.said.get(player.id);
      return said ? [{ name: player.nickname, text: said.text, age: now - said.at, bad: said.bad }] : [];
    });
  }

  /** What the player is typing to say, while they are: in the room's own line, or in a dive `typing`, from the page's line. */
  draft(typing: string | null): Draft | null {
    const view = this.client.view;
    const name = view?.players.find((player) => player.id === view.you)?.nickname;
    if (!name) return null;
    if (this.diving) return typing === null ? null : { name, text: typing };
    return this.lobby && this.ui.focused("say") ? { name, text: this.ui.value("say") } : null;
  }

  /** Whether the player may say something in the dive: not while their own air runs, when every key is for the answer. */
  get talking(): boolean {
    return this.diving && !this.yours && !this.dying;
  }

  /** Tells a screen reader what was said: the scene only draws it. */
  announce: (words: string) => void = () => {};

  private heard(id: number, text: string) {
    const view = this.client.view;
    const player = view?.players.find((one) => one.id === id);
    if (!player) return;
    this.said.set(id, { text, at: performance.now() / 1000 });
    this.spoken.set(id, (this.spoken.get(id) ?? 0) + 1);
    if (id !== view!.you) this.announce(t().rooms.heard(player.nickname, text));
  }

  /** Says whether it went: not sooner than CHAT_EVERY after the last, which the server would drop, so it is kept to send then. */
  talk(text: string): boolean {
    if (performance.now() - this.spokeAt < CHAT_EVERY * 1000) return false;
    this.spokeAt = performance.now();
    this.client.send({ type: "chat", text });
    return true;
  }

  /** Says whether the room's line may close. */
  private speak(): boolean {
    const text = this.ui.value("say").trim();
    if (!text) return true;
    if (!this.talk(text)) return false;
    this.ui.clear("say");
    return true;
  }

  private goneNote(message: Heard): string {
    const words = t().rooms;
    if (message.type === "removed") return message.banned ? words.bannedYou : words.removedYou;
    return words.lost;
  }

  /** The camera follows the player's own diver up, or the winner for one who only watched. */
  private endingOf({ last, players, you }: RoomView): NonNullable<MultiplayerPanel["ending"]> {
    const divers = last!.divers.map((diver) => {
      const player = players.find((one) => one.id === diver.id);
      return { ...diver, name: player?.nickname ?? "", suit: player?.suit ?? 0 };
    });
    const follow = divers.some((diver) => diver.id === you) ? you : divers.find((diver) => diver.won)!.id;
    const rise = ascentSeconds(Math.max(...divers.map((diver) => diver.depth)));
    // One whose chaos dive has just been lost hears their last words out before the haul up begins.
    const at = Math.max(performance.now() / 1000, this.lost ? this.lost.at + LOST_SECONDS : 0);
    return { log: { mode: last!.mode, host: players.find((player) => player.host)?.id, divers }, follow, you, at, rise };
  }

  /** A heart won in "longest" (a full bar) rings high, after the lamp that filled it. */
  private hearHearts({ dive }: RoomView) {
    const gained = dive?.divers.some((diver) => diver.hearts > (this.hearts.get(diver.id) ?? diver.hearts));
    if (gained) this.sound.heart();
    this.hearts = new Map(dive?.divers.map((diver) => [diver.id, diver.hearts]));
  }

  private hearGhosts({ code, players }: RoomView) {
    for (const player of players) {
      const was = this.ghostly.get(`${code}:${player.id}`);
      if (player.ghost && was === false) this.seeOff(player.id, "ghost");
      if (!player.ghost && was === true) this.returned.set(player.id, performance.now() / 1000);
    }
    this.ghostly = new Map(players.map((player) => [`${code}:${player.id}`, player.ghost]));
  }

  /** A lantern lit or put out in the room is heard, once for all that changed together; not as a dive begins or ends, which clears them all. */
  private hearLanterns({ code, players }: RoomView, quiet: boolean) {
    const key = (player: RoomPlayer) => `${code}:${player.id}`;
    const changed = players.filter((player) => this.ready.has(key(player)) && this.ready.get(key(player)) !== player.ready);
    if (changed.length && !quiet) this.sound.lantern(changed.some((player) => player.ready));
    this.ready = new Map(players.map((player) => [key(player), player.ready]));
  }

  private refusal(where: Where): Part[] {
    return this.refused?.[0] === where ? [{ kind: "note", text: this.refused[1], bad: true }] : [];
  }

  private enter(how: "create" | "join" | "channel", ghost = false) {
    this.refused = null;
    this.full = false;
    const code = this.ui.value("code").trim();
    const wrong = how === "join" ? codeProblem(code) : undefined;
    if (wrong) {
      this.refused = ["code", wrong];
      this.ui.focus("code");
      return;
    }
    this.busy = true;
    const you = { nickname: this.ui.value("name").trim(), suit: this.wardrobe.worn };
    if (how === "channel") this.client.send({ type: "channel", instance: instanceId, ...you, ghost, settings: rememberedSettings() });
    else this.client.send(how === "create" ? { type: "create", ...you, settings: rememberedSettings() } : { type: "join", code, ...you, ghost });
  }

  /** Without a secure page (plain http to another machine) browsers keep `navigator.clipboard` closed. */
  private copy(code: string) {
    this.refused = null;
    const link = this.link(code);
    const done = () => (this.copiedAt = performance.now());
    const failed = () => (this.refused = ["copy", t().rooms.copyFailed(code)]);
    if (navigator.clipboard) return void navigator.clipboard.writeText(link).then(done, failed);
    const focused = document.activeElement as HTMLElement | null;
    const text = Object.assign(document.createElement("textarea"), { value: link });
    document.body.append(text);
    text.select();
    const copied = document.execCommand("copy");
    text.remove();
    focused?.focus();
    if (copied) done();
    else failed();
  }

  private start() {
    this.refused = null;
    this.client.send({ type: "start" });
  }

  private change(settings: Partial<RoomSettings>) {
    this.refused = null;
    this.changing = true;
    this.client.send({ type: "settings", settings });
  }

  private first = (): Step => ({
    title: t().rooms.title,
    rows: [
      ...(inDiscord ? [{ kind: "press", id: "channel", label: t().rooms.channel, press: () => this.open(this.channel) } satisfies Part] : []),
      { kind: "press", id: "create", label: t().rooms.create, press: () => this.open(this.create) },
      { kind: "press", id: "join", label: t().rooms.join, press: () => this.open(this.join) },
      ...(this.note ? [{ kind: "note", text: this.note } as Part] : []),
    ],
  });

  private you(): Part[] {
    return [
      { kind: "field", id: "name", label: t().rooms.name, max: NICKNAME_MAX, autocomplete: "nickname", start: this.account.account?.username ?? this.discordNickname() },
      ...this.refusal("name"),
      { kind: "press", id: "suit", label: t().rooms.suit, value: t().suits.names[this.wardrobe.worn], press: () => this.wardrobe.show() },
      ...this.refusal("end"),
    ];
  }

  private create = (): Step => ({
    title: t().rooms.create,
    busy: this.busy,
    rows: [...this.you(), { kind: "press", id: "enter", label: t().rooms.createIt, press: () => this.enter("create") }],
  });

  /** A name on Discord may have spaces and signs a nickname cannot. */
  private discordNickname(): string | undefined {
    return this.account.discordName?.replace(/[^\p{L}\p{M}\p{N}]/gu, "").slice(0, NICKNAME_MAX) || undefined;
  }

  private channel = (): Step => ({
    title: t().rooms.channel,
    busy: this.busy,
    rows: [
      { kind: "note", text: t().rooms.channelHow },
      ...this.you(),
      { kind: "press", id: "enter", label: t().rooms.joinIt, press: () => this.enter("channel") },
      ...(this.full || this.refused?.[0] === "ghost" ? [{ kind: "press", id: "ghost", label: t().rooms.joinAsGhost, press: () => this.enter("channel", true) } as Part] : []),
      ...this.refusal("ghost"),
    ],
  });

  private join = (): Step => ({
    title: t().rooms.join,
    busy: this.busy,
    rows: [
      { kind: "field", id: "code", label: t().rooms.code, max: ROOM_CODE_LENGTH, autocomplete: "off", start: this.linked },
      ...this.refusal("code"),
      ...this.you(),
      { kind: "press", id: "enter", label: t().rooms.joinIt, press: () => this.enter("join") },
      ...(this.full || this.refused?.[0] === "ghost" ? [{ kind: "press", id: "ghost", label: t().rooms.joinAsGhost, press: () => this.enter("join", true) } as Part] : []),
      ...this.refusal("ghost"),
    ],
  });

  private room = (): Step => {
    const view = this.client.view;
    const words = t().rooms;
    if (!view) return { title: words.leave, exit: true, rows: [] };
    const you = view.players.find((player) => player.id === view.you)!;
    const divers = view.players.filter((player) => !player.ghost);
    const waiting = divers.filter((player) => !player.host && !player.ready).map((player) => player.nickname);
    const free = divers.length < MAX_PLAYERS;
    const haunt = (ghost: boolean) => {
      this.refused = null;
      this.client.send({ type: "ghost", ghost });
    };
    // A diver is pressed where they hang: one's own opens what they can do, and to the host another's opens what the host can do to them.
    const world = divers.flatMap((player): Diver[] => {
      const id = `player:${player.id}`;
      if (player.id === you.id) return [{ kind: "diver", id, name: player.nickname, press: () => this.open(this.ownStep), says: words.ownSays(player.nickname) }];
      if (!you.host) return [];
      return [{ kind: "diver", id, name: player.nickname, press: () => this.pick(player), says: words.playerSays(player.nickname, true) }];
    });
    const { mode, air, hearts, judging } = view.settings;
    const hot = (...keys: (keyof RoomSettings)[]) => !!this.changed && performance.now() / 1000 - this.changed.at < HOT_SECONDS && keys.some((key) => this.changed!.keys.includes(key));
    const facts = [
      { text: words.modes[mode][0], hot: hot("mode") },
      { text: words.air(air), hot: hot("air") },
      { text: mode === "longest" ? words.newHearts(words.hearts[hearts]) : "", hot: hot("hearts") },
      { text: packsOf(view.settings, this.builtIn.length, true), hot: hot("builtIn", "ownPacks", "marketPacks") },
      { text: judging && mode !== "swarm" ? words.liveJudging : "", hot: hot("judging") },
    ].filter((fact) => fact.text);
    const rows: Part[] = [
      ...this.refusal("copy"),
      you.host ? { kind: "summary", id: "setup", facts, value: words.change, says: words.setUp, press: () => this.open(this.setup) } : { kind: "summary", facts },
      { kind: "gap" },
    ];
    if (you.ghost && you.host) rows.push({ kind: "press", id: "ghost", label: words.becomeDiver, quiet: !free, press: () => haunt(false) }, ...this.refusal("ghost"));
    // A ghost has no diver to open what they say from, as a phone needs: this line does.
    if (you.ghost) rows.push({ kind: "press", id: "speak", label: words.sayIt, value: matchMedia("(pointer: coarse)").matches ? undefined : words.sayKey, press: () => this.ui.openChat("speak") });
    const ghosts = view.players.length - divers.length;
    if (ghosts) rows.push({ kind: "press", id: "ghosts", label: words.ghosts, value: String(ghosts), press: () => this.open(this.ghostsStep) });
    // The one thing the room is for comes last, wherever the player is in it.
    if (you.host) {
      // While some are not ready, a press calls them, and a bell rings.
      const says = waiting.length ? words.callSays(t().list(waiting)) : undefined;
      const dim = waiting.length > 0 || this.client.offline;
      rows.push({ kind: "action", id: "act", label: words.start, says, icon: dim ? { rows: DESCEND_DIM } : { rows: DESCEND, glow: "a" }, dim, press: () => this.start() });
      rows.push(...this.refusal("start"));
    } else if (you.ghost) {
      // While every place is taken it is dim, and a press says so.
      rows.push({ kind: "action", id: "act", label: words.becomeDiver, dim: !free || this.client.offline, press: () => haunt(false) });
    } else {
      rows.push({
        kind: "action",
        id: "act",
        label: you.ready ? words.putOut : words.light,
        says: you.ready ? words.putOutSays : words.lightSays,
        icon: you.ready ? { rows: LANTERN, glow: "ac" } : { rows: COLD_LANTERN },
        dim: this.client.offline,
        press: () => this.client.send({ type: "ready", ready: !you.ready }),
      });
    }
    if (!you.host) rows.push(...this.refusal("ghost"));
    if (this.client.offline) rows.push({ kind: "note", text: words.reconnecting, bad: true });
    const copy = () => this.copy(view.code);
    const copied = performance.now() - this.copiedAt < COPIED_FOR;
    const sure = this.leaving ? () => (this.leaving = false) : undefined;
    return { title: words.leave, exit: true, code: { text: view.code, copy, copied }, world, chat: this.chatField(), rows, back: () => this.leaveRoom(), sure };
  };

  private chatField = (): Field => ({ kind: "field", id: "say", label: t().rooms.say, max: CHAT_MAX, autocomplete: "off", enter: () => this.speak() });

  private leaveRoom() {
    if (!this.leaving) {
      this.leaving = true;
      this.ui.focusBack();
      return;
    }
    this.leaving = false;
    this.ui.back();
  }

  private setup = (): Step => {
    const settings = this.client.view?.settings;
    const words = t().rooms;
    if (!settings) return { title: words.setUp, rows: [] };
    const air = this.air ?? settings.air;
    // While anyone is ready, the host is told what a change costs before making one.
    const lit = this.client.view!.players.filter((player) => !player.host && player.ready).length;
    const keyed = this.account.account?.keys.anthropic || this.account.account?.keys.jev;
    const shift = (way: -1 | 1) => this.change({ mode: MODES[(MODES.indexOf(settings.mode) + way + MODES.length) % MODES.length] });
    const [least, most] = airRange(settings.mode);
    const step = airStep(settings.mode);
    const judging = () => this.change({ judging: !settings.judging });
    // Pressed, the hearts go round from easy to hard; Left and Right stop at either end.
    const level = HEARTS.indexOf(settings.hearts);
    const hearts = (to: number) => to !== level && this.change({ hearts: HEARTS[to]! });
    return {
      title: words.setUp,
      rows: [
        ...(lit ? [{ kind: "note", text: words.putsOut(lit), warm: true } as Part] : []),
        { kind: "press", id: "mode", label: words.mode, value: words.modes[settings.mode][0], press: () => this.open(this.modeStep), shift },
        {
          kind: "slider",
          id: "air",
          label: words.airLabel,
          value: air / most,
          steps: most / step,
          text: words.seconds(air),
          set: (value) => {
            const next = Math.max(least, Math.round((value * most) / step) * step);
            if (next === air) return;
            this.air = next;
            this.change({ air: next });
          },
        },
        ...(settings.mode === "longest"
          ? [{ kind: "press", id: "hearts", label: words.heartsLabel, value: words.hearts[settings.hearts], press: () => hearts((level + 1) % HEARTS.length), shift: (way: -1 | 1) => hearts(Math.max(0, Math.min(HEARTS.length - 1, level + way))) } as Part]
          : []),
        {
          kind: "press",
          id: "packs",
          label: words.packs,
          value: packsOf(settings, this.builtIn.length, false),
          press: () => {
            if (this.account.account) {
              void fetch("/api/packs").then(async (res) => res.ok && (this.packs = (await res.json()) as PackSummary[]));
              void fetch("/api/market?added=1").then(async (res) => res.ok && (this.market = (await res.json()) as PackSummary[]));
            }
            this.open(this.packsStep);
          },
        },
        // A swarm is judged by the packs alone.
        ...(settings.mode === "swarm"
          ? []
          : [
              keyed
                ? ({ kind: "press", id: "judging", label: words.liveJudging, value: settings.judging ? words.on : words.off, on: settings.judging, press: judging, shift: judging } as Part)
                : ({ kind: "press", id: "judging", label: words.liveJudging, value: words.off, on: false, quiet: true } as Part),
              ...(keyed ? [] : [{ kind: "note", text: words.keepAKey } as Part]),
            ]),
        ...this.refusal("settings"),
      ],
    };
  };

  private modeStep = (): Step => {
    const settings = this.client.view?.settings;
    const words = t().rooms;
    if (!settings) return { title: words.mode, rows: [] };
    return {
      title: words.mode,
      rows: MODES.flatMap((mode): Part[] => {
        const [name, how] = words.modes[mode];
        const chosen = settings.mode === mode;
        const choose = () => {
          if (!chosen) this.change({ mode });
          this.ui.back();
        };
        return [
          { kind: "press", id: `mode:${mode}`, label: name, value: chosen ? words.chosen : undefined, on: chosen ? true : undefined, press: choose },
          { kind: "note", text: how },
          ...(mode === "chaos" ? [{ kind: "note", text: t().horror, bad: true } as Part] : []),
        ];
      }),
    };
  };

  private choice(settings: RoomSettings): PackChoice {
    return {
      builtIn: this.builtIn,
      own: this.packs,
      market: this.market,
      chosen: { builtIn: settings.builtIn, own: settings.ownPacks, market: settings.marketPacks },
      signedIn: !!this.account.account,
      play: settings.mode === "swarm" ? "swarm" : "normal",
      choose: ({ builtIn, own, market }) => this.change({ builtIn, ownPacks: own, marketPacks: market }),
    };
  }

  private packsStep = (): Step => {
    const settings = this.client.view?.settings;
    const words = t().rooms;
    if (!settings) return { title: words.packs, rows: [] };
    return { title: words.packs, rows: [...packRows(this.choice(settings), () => this.open(this.builtInStep)), ...this.refusal("settings")] };
  };

  private builtInStep = (): Step => {
    const settings = this.client.view?.settings;
    const words = t().rooms;
    if (!settings) return { title: words.builtIn, rows: [] };
    return { title: words.builtIn, rows: [...builtInRows(this.choice(settings)), ...this.refusal("settings")] };
  };

  /** The player's own diver: what they say, their suit and becoming a ghost. */
  private ownStep = (): Step => {
    const view = this.client.view;
    const you = view?.players.find((player) => player.id === view.you);
    if (!you) return { title: t().rooms.room, rows: [] };
    // A phone has no keys to start typing with: there the chat is opened from here, the player's own diver.
    const speak = () => {
      this.ui.back();
      this.ui.openChat(`player:${you.id}`);
    };
    const haunt = () => {
      this.refused = null;
      this.client.send({ type: "ghost", ghost: true });
      this.ui.back();
      // The diver this was opened from leaves the sea.
      this.ui.focus("act");
    };
    return {
      title: you.nickname,
      // Tab opens the chat here as in the room, as its line says.
      chat: this.chatField(),
      rows: [
        // The key that opens the chat, which a phone has none of.
        { kind: "press", id: "speak", label: t().rooms.sayIt, value: matchMedia("(pointer: coarse)").matches ? undefined : t().rooms.sayKey, press: speak },
        { kind: "press", id: "suit", label: t().rooms.suit, value: t().suits.names[this.wardrobe.worn], press: () => this.wardrobe.show() },
        { kind: "press", id: "ghost", label: t().rooms.becomeGhost, press: haunt },
      ],
    };
  };

  /** Passing the crown, removing and banning ask first: the second press in a row is the one that does it. */
  private sure(what: "crown" | "remove" | "ban") {
    const confirmed = this.doomed === what;
    this.doomed = confirmed ? "" : what;
    return confirmed;
  }

  /** The focus goes to what took the removed player's place. */
  private remove(player: RoomPlayer, ban: boolean) {
    if (!this.sure(ban ? "ban" : "remove")) return;
    this.client.send({ type: "remove", id: player.id, ban });
    const view = this.client.view!;
    const others = view.players.filter((one) => one.id !== view.you);
    const at = others.indexOf(player);
    const next = others[at + 1] ?? others[at - 1];
    this.ui.back();
    this.ui.focus(next ? `player:${next.id}` : "act");
  }

  /** Who the ghosts are, since the sea does not show them; to the host each opens what the host can do to them. */
  private ghostsStep = (): Step => {
    const view = this.client.view;
    const words = t().rooms;
    const you = view?.players.find((player) => player.id === view.you);
    if (!view || !you) return { title: words.ghosts, rows: [] };
    return {
      title: words.ghosts,
      rows: view.players
        .filter((player) => player.ghost)
        .map((player): Part =>
          you.host && player !== you
            ? { kind: "press", id: `player:${player.id}`, label: player.nickname, says: words.playerSays(player.nickname, false), press: () => this.pick(player) }
            : { kind: "press", id: `player:${player.id}`, label: player.nickname, quiet: true },
        ),
    };
  };

  private playerStep = (): Step => {
    const words = t().rooms;
    const player = this.client.view?.players.find((one) => one.id === this.picked);
    if (!player) return { title: words.room, rows: [] };
    const sure = t().packs.sure;
    const crown = () => {
      if (!this.sure("crown")) return;
      this.client.send({ type: "host", id: player.id });
      this.ui.back();
    };
    const haunt = () => {
      this.refused = null;
      this.client.send({ type: "ghost", ghost: true, id: player.id });
      this.ui.back();
      // Their diver, which this was opened from, leaves the sea.
      this.ui.focus("act");
    };
    return {
      title: player.nickname,
      rows: [
        { kind: "press", id: "crown", label: this.doomed === "crown" ? sure : words.makeHost, danger: this.doomed === "crown", press: crown, left: () => (this.doomed = "") },
        { kind: "press", id: "remove", label: this.doomed === "remove" ? sure : words.remove, danger: this.doomed === "remove", press: () => this.remove(player, false), left: () => (this.doomed = "") },
        { kind: "press", id: "ban", label: this.doomed === "ban" ? sure : words.ban, danger: this.doomed === "ban", press: () => this.remove(player, true), left: () => (this.doomed = "") },
        { kind: "press", id: "mute", label: player.muted ? words.unmute : words.mute, press: () => this.client.send({ type: "mute", id: player.id, muted: !player.muted }) },
        ...(player.ghost ? [] : [{ kind: "press", id: "ghost", label: words.makeGhost, press: haunt } as Part]),
      ],
    };
  };
}
