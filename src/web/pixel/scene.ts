import { DEATH_SECONDS, MAX_HEARTS, MAX_PLAYERS, PAUSE_SECONDS, START_HEARTS, type Gone, type Scored, type SwarmAnswer } from "../../shared/room";
import { METERS_PER_POINT, TIERS } from "../../shared/types";
import { ZONES, formatMeters, lightOf } from "../depth";
import { t } from "../language";
import { ascentSeconds, fullAir, type Game, type Lamp } from "../state";
import { Ambient } from "./creatures";
import { FONTS, caretPlace, drawSelection, drawText, fit, measure, pitch, plain, rise, wrap, type Font } from "./font";
import { dither, hash, type Frame, type Light } from "./frame";
import { SUITS, WORN, over } from "./suits";
import { drawCrown, drawMark, drawMuted } from "./ui";

/**
 * The world row at a depth, on a curve: near the surface a metre is drawn larger than in the deep, so a common answer
 * early in a dive still moves the diver well down the screen, and a deep dive is not endlessly tall.
 */
function rowOf(depth: number): number {
  return Math.round(50 * (Math.sqrt(depth + 2000) - Math.sqrt(2000)));
}
function depthOf(row: number): number {
  return (row / 50 + Math.sqrt(2000)) ** 2 - 2000;
}
const CHAIN_X = 84;
const LAMP_X = 76;
const DIVER_X = 84;
/** In a glance the diver's line hangs this far in from the right edge, and the words stand left of it. */
const GLANCE_LINE = 28;
/** World rows count down from the diver's position at 0 m. The waterline is just above it. */
const SURFACE_ROW = -14;
/** Rows of rock generated above row 0, so that array indices stay positive. */
const PAD = 300;
const SOFT_EDGE = 44;
const ROWS = PAD + rowOf(11000) + 300;
/** There is no floor: below the rock that was generated, the trench repeats. */
function rockAt(row: number): number {
  const r = row + PAD;
  return r < 1 ? 1 : r <= ROWS - 3 ? r : PAD + ((r - PAD) % (ROWS - 3 - PAD));
}

/** A `note` says what went wrong. */
export type Menu = { items: string[]; choice: number; note?: string };
const MENU_ROW = 13;

/**
 * How a lit lamp burns, by its tier from common to gem: the commoner answers burn like fire and the rarer with the deep's
 * own cold light, the flame growing with the tier, so that tiers differ by shape as well as by colour. The cold lights
 * are darker than they look on the glass: at the same strength as the warm ones, a pale light reads as a glare.
 */
const FLAMES: { rows: string[]; glow: string; rgb: [number, number, number] }[] = [
  { rows: [".rRo.", "rRRRo", ".3.3.", "..o..", ".3o3.", "rRRRo"], glow: "o", rgb: [200, 95, 40] },
  { rows: [".rRo.", "rRRRo", ".3a3.", ".oao.", ".aaa.", "rRRRo"], glow: "oa", rgb: [255, 140, 60] },
  { rows: [".rRo.", "rRRRo", ".aca.", ".ccc.", ".aca.", "rRRRo"], glow: "ac", rgb: [235, 170, 100] },
  { rows: [".rRo.", "rRRRo", ".TmT.", ".mmm.", ".TmT.", "rRRRo"], glow: "Tm", rgb: [45, 180, 150] },
  { rows: [".rRo.", "rRRRo", ".mwm.", ".www.", ".mwm.", "rRRRo"], glow: "mw", rgb: [90, 200, 175] },
];
/** Where a rare lamp throws its rays beside the glass, and the sparks a gem adds, from the lamp's corner. Clear of its chain and its fry. */
const RAYS = [[-2, 3], [6, 3]];
const SPARKS = [[-1, 1], [5, 1], [-1, 5], [5, 5]];

/** A lamp's tier, from 0 (common) to 4 (gem). A swarm's lamp holds the points of all its answers, which may pass a gem's. */
export const tierOf = (rarity: number) => Math.max(0, Object.values(TIERS).filter((points) => points <= rarity).length - 1);
/** The colour of the light a lamp lit by `rarity` gives. */
export const lampLight = (rarity: number) => FLAMES[tierOf(rarity)]!.rgb;

/**
 * A lamp lit by `rarity`, its corner at (x, y), glowing as `frame.emit` says. A gem's sparks come and go with `time`.
 * A lamp that sputters keeps its flame but gives no glow and throws no rays for the moment.
 */
export function drawLitLamp(frame: Frame, rarity: number, x: number, y: number, time: number, sputters = false) {
  const tier = tierOf(rarity);
  const flame = FLAMES[tier]!;
  frame.sprite(flame.rows, x, y, sputters ? "" : flame.glow);
  if (sputters) return;
  const emit = frame.emit;
  // The rays and sparks glow at half the lamp's strength, so that they read as a glint rather than a second lamp.
  frame.emit = (emit || 255) >> 1;
  if (tier >= 3) for (const [dx, dy] of RAYS) frame.put(x + dx!, y + dy!, tier === 4 ? 11 : 10);
  if (tier === 4) SPARKS.forEach(([dx, dy], i) => Math.sin(time * 2.6 + i * 1.7) > -0.2 && frame.put(x + dx!, y + dy!, 11));
  frame.emit = emit;
}
export const LAMP_DEAD = [".555.", "56665", "5...5", "5.x..", "5...5", "56665"];
export const LANTERN = [".rRo.", "rRRRo", ".aca.", "accca", ".aca.", "rRRRo", ".rRo."];
export const LANTERN_OUT = [".rrR.", "rrrrR", ".434.", "43334", ".434.", "rrrrR", ".rrR."];
const LANTERN_CALLED = [".rrR.", "rrrrR", ".xxx.", "xxcxx", ".xxx.", "rrrrR", ".rrR."];
export const FRY = [".m.", "mwm", "T.T"];
const ARROW = ["77777", ".777.", "..7.."];
const UP = ["..6..", ".666.", "66666"];
const DOWN = ["66666", ".666.", "..6.."];
const HEART = ["xx.xx", "xxxxx", "xxxxx", ".xxx.", "..x.."];
const SPENT = ["55.55", "5.5.5", "5...5", ".5.5.", "..5.."];
const OUT = ["rrrrR", ".434.", "43334", ".434.", "rrrrR"];
const SUB = [
  "..........................x",
  "..........................5",
  ".......................4555556",
  "......................455555556",
  "......................45X555X56",
  "......................455555556",
  "......................455555556",
  "...............334444555555555555555555555566",
  "...........334444444455555555555555555555555555666",
  ".5.....334444444444445555555555555555555555555555666",
  ".5...3344444X444444445555555X5555555555555X55555555666",
  "55.334444444444444444555555555555555555555555555555666x",
  "55334444444444444444455555555555555555555555555555666",
  "55.334444444444444444555555555555555555555555555555",
  ".5...33333333333333335555555555555555555555555555",
  ".5.......33333333333333333333333333333333333333",
];
const CLAMP_SHUT = ["...66...", "...67...", "67777776", "7......7", "7......7"];
const CLAMP_OPEN = ["...66...", "...67...", "67777776", ".7....7."];
const BUOY = ["..X..", "..5..", ".rRo.", "rRRRo", ".rrR."];
const DARKER: Record<string, string> = { "6": "5", "5": "4", "4": "3", "3": "2", "2": "1", "1": "0", x: "r", r: "0", R: "r", o: "R", a: "o", c: "a" };
/** The same, for every colour a suit is made of: a diver sinking out of sight goes all the way to black. */
const DEEPER: Record<string, string> = { ...DARKER, "7": "6", w: "m", m: "T", T: "t", t: "1", l: "G", G: "g", g: "1", v: "2" };
/** In seconds from the start of the drop-off. */
const RELEASE = 1.4;
const LEAVE = 1.9;
const CLAMPED = 7;

/** A diver of a room. */
export type Crew = {
  /** The line they hang on, counted from the left. */
  slot: number;
  suit: number;
  name: string;
  lit: boolean;
  focus: boolean;
  /** Metres. */
  depth: number;
  lamps?: Lamp[];
  depthLabel?: boolean;
  hearts?: number;
  /** Hauled up in "longest". */
  out?: boolean;
  /** Their turn ended `dying` seconds ago and put them out of the dive. */
  dying?: number;
  /** Their answers are being played back in a swarm: they sink faster, to keep up with the answers as they come out. */
  quick?: boolean;
  /** Being hauled up at the end of a dive: shown exactly at `depth`, which is given afresh every frame. */
  hauled?: boolean;
  host?: boolean;
  /** A host is never muted. */
  muted?: boolean;
  /** They went out of the room `t` seconds ago. */
  going?: { how: Going; t: number };
  /** They came back from being a ghost `returning` seconds ago: becoming one, played backwards. */
  returning?: number;
  /** The crown came to them `t` seconds ago, from the diver named `from`. */
  crowned?: { from: string; t: number };
  /** In a room before a dive: the player's own diver. */
  you?: boolean;
  /** In a room before a dive: how deep they went in the last dive. */
  lastDepth?: number;
  /** In a room before a dive: they are still on the last dive's end screen. */
  reading?: boolean;
  /** In a room before a dive: the host called them to get ready `called` seconds ago, and they are still not. */
  called?: number;
  /**
   * In a room before a dive: how many times they have spoken there; in a swarm, how many answers they have given to the
   * prompt.
   */
  spoken?: number;
  /** The player's own diver: seconds since they made or joined the room, while how to talk is shown. */
  joined?: number;
};
/** What a diver of a room last said, `age` seconds ago, by the name they are hung by. */
export type Chat = { name: string; text: string; age: number; bad?: boolean };
/** What the player is typing to say, and the name their diver is hung by. */
export type Draft = { name: string; text: string };
/** How long what is said stays over the diver, in seconds: long enough to read, longer for more words. */
const speechSeconds = (text: string) => 4 + 0.1 * text.length;
/** For how much of the end of that it is dim, in seconds. */
const SPEECH_FADE = 0.6;
/** How a diver leaves the sea: out of the room, or into it as a ghost, which is not seen there. */
export type Going = Gone | "ghost";
/** How long a diver who went out of the room is seen going, in seconds. */
export const GOING_SECONDS: Record<Going, number> = { left: 1.4, removed: 1, banned: 2.6, ghost: 1 };
/** How long one becoming a ghost takes to turn into one, before they fade away, in seconds. */
const HAUNT = 0.35;
/** When the line of a banned diver snaps, and how long one removed is jolted before they are yanked up. */
const SNAP = 0.6;
const JOLT = 0.25;
/** How long the lantern of a diver the host called blinks red, in seconds. */
export const CALL_SECONDS = 3;
/** Whether a called diver's lantern is in a red blink. */
const alarmed = ({ lit, called }: Pick<Crew, "lit" | "called">) => !lit && called !== undefined && Math.floor(called * 3) % 2 === 0;

/** How long the crown flies from one host to the next, and how long it glints once it is there. */
export const CROWN_SECONDS = 0.9;
export const GLINT_SECONDS = 0.6;

/**
 * Where a diver who went out of the room is as they go: how far down (up, below 0) and across from their place, how
 * far they have faded (0 to 1), how far they are a ghost (0 to 1), and whether their lantern still burns. One who left
 * or was removed is just out of sight, `hidden` pixels up, as their time runs out.
 */
function going({ how, t }: NonNullable<Crew["going"]>, hidden: number): { dy: number; dx: number; fade: number; lit: boolean; spirit: number } {
  if (how === "ghost") {
    const q = t / GOING_SECONDS.ghost;
    return { dy: -Math.round(8 * q), dx: Math.round(10 * q), fade: Math.max(0, (t - HAUNT) / (GOING_SECONDS.ghost - HAUNT)), lit: false, spirit: Math.min(1, t / HAUNT) };
  }
  if (how === "banned") {
    const q = Math.max(0, (t - SNAP) / (GOING_SECONDS.banned - SNAP));
    return { dy: Math.round(90 * q ** 1.6), dx: 0, fade: q, lit: t < SNAP && hash(Math.floor(t * 14), 7) > t / SNAP, spirit: 0 };
  }
  if (how === "removed") {
    const q = Math.max(0, (t - JOLT) / (GOING_SECONDS.removed - JOLT));
    return { dy: -Math.round(hidden * q ** 3), dx: t < JOLT ? Math.round(Math.sin(t * 90)) : 0, fade: 0, lit: true, spirit: 0 };
  }
  return { dy: -Math.round(hidden * (t / GOING_SECONDS.left) ** 2), dx: 0, fade: 0, lit: true, spirit: 0 };
}

/** How long the last heart of a diver going out of the dive flickers, and when their lantern sputters and is out, in seconds. */
const HEART_GONE = 1.2;
const SPUTTER_AT = 0.5;
const LIGHTS_OUT = 1.5;
/**
 * Where a diver who has gone out of a room's dive is, `t` seconds after their turn ended, and whether their lantern
 * still burns. Once the verdict's pause is over they are hauled up `hidden` pixels, out of sight just before the next
 * turn.
 */
function dying(t: number, hidden: number): { dy: number; lit: boolean; limp: boolean } {
  const lit = t < SPUTTER_AT || (t < LIGHTS_OUT && hash(Math.floor(t * 14), 11) > (t - SPUTTER_AT) / (LIGHTS_OUT - SPUTTER_AT));
  const sag = Math.round(2 * Math.max(0, Math.min(1, (t - LIGHTS_OUT) / 0.8)));
  // Done a little before the next turn, which the server sends a moment after this page's clock says.
  const q = Math.max(0, Math.min(1, (t - PAUSE_SECONDS) / (DEATH_SECONDS - 0.3)));
  return { dy: sag - Math.round((hidden + sag) * q * q), lit, limp: t >= LIGHTS_OUT };
}

/** A diver turning into a ghost, `amount` of the way (0 to 1). */
function spectral(rows: string[], time: number, amount: number): string[] {
  if (amount <= 0) return rows;
  const shift = Math.floor(time * 3);
  const steps = Math.round(2 * amount);
  return rows.map((row, j) =>
    row.replace(/./g, (char, i: number) => {
      if (char === "." || dither(i + shift, j, 0.35 * amount)) return ".";
      for (let k = 0; k < steps; k++) char = DEEPER[char] ?? char;
      return char;
    }),
  );
}


function faded(rows: string[], fade: number): string[] {
  if (!fade) return rows;
  const steps = Math.min(3, Math.ceil(fade * 4));
  const gone = Math.max(0, fade * 1.6 - 0.6);
  return rows.map((row, j) =>
    row.replace(/./g, (char, i: number) => {
      if (char === "." || dither(i, j, gone)) return ".";
      for (let k = 0; k < steps; k++) char = DEEPER[char] ?? char;
      return char;
    }),
  );
}
/** What a dive in a room adds to the words. */
export type Turn = {
  /** Seconds. */
  air: number;
  yours: boolean;
  /** The answers already given to the prompt. */
  taken: string[];
  refusedTaken: boolean;
  /** Null for one who only watches. */
  ownDepth: number | null;
  /** How many in the room only watch. */
  watching: number;
  watcher: boolean;
  /** In "longest", while the player is in; null otherwise. */
  hearts: number | null;
  bar: number;
  barFull: number;
  /** What the player has typed ahead of their turn, while another diver answers. */
  ahead: string;
  /** The player may be cut off from the room: what they type does not reach it. */
  offline: boolean;
  /**
   * In a swarm: the player's answers to the prompt, whether the answer said briefly was one given again, the name of the
   * diver whose answers are being played back, and how far that has come (see `RoomSwarm.played`).
   */
  swarm?: { mine: SwarmAnswer[]; repeated: boolean; showing: string | null; played: { scored: Scored[]; out: number; started: boolean } | null };
};
const LINE_GAP = 64;
/** How many of the player's latest answers to a swarm's prompt are shown, and the seconds one takes to leave the row. */
const SHOWN_ANSWERS = 5;
const LEAVE_SECONDS = 0.35;
const CARET = ["aaaaa", ".aaa.", "..a.."];
const SPEECH = [".#####.", "#.....#", "#.#.#.#", "#.....#", ".#####.", ".#....."];
/** How long the speech mark is shown after joining a room, and for how much of the end of that it is dim, in seconds. */
const HINT_SECONDS = 5;
const HINT_FADE = 1;
const LONGER = 14;
const STAGGER = 44;

/**
 * In a room before a dive every place along the boat is in view. `across` is how far the camera has moved to the right
 * for that.
 */
export function lobbyPlaces(width: number): { gap: number; across: number } {
  const gap = Math.min(LINE_GAP, Math.floor(width / MAX_PLAYERS));
  const first = Math.round((width - MAX_PLAYERS * gap) / 2 + gap / 2);
  return { gap, across: CHAIN_X + 10 - first };
}

function clip(name: string, width: number): string {
  while (name.length > 1 && measure(FONTS.tiny, name) > width) name = name.slice(0, -1);
  return name;
}
const KELP_ROWS = rowOf(600);
const TRAVEL_SECONDS = 0.75;

/** One step of easing from `from` towards `to`: a share `rate` of the way, but never less than `least`, nor past it. */
export function approach(from: number, to: number, rate: number, least: number): number {
  const gap = to - from;
  const eased = gap * rate;
  const step = Math.sign(gap) * Math.min(Math.abs(gap), least);
  return from + (Math.abs(eased) > Math.abs(step) ? eased : step);
}

type Lit = { x: number; y: number; r: number; i: number };

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRock() {
  const random = seeded(4180);
  const edge = new Int16Array(ROWS); // right edge of the near wall
  const far = new Int16Array(ROWS); // how far the far wall reaches in from the right
  const band = new Int16Array(ROWS); // which stratum each row belongs to
  const bandTop = new Uint8Array(ROWS);
  const bands: [slab: number, offset: number][] = [];

  for (let y = 0, x = 54; y < ROWS; ) {
    x = Math.max(45, Math.min(63, x + Math.round((random() - 0.5) * 11)));
    for (let n = 2 + Math.floor(random() * 8); n > 0 && y < ROWS; n--) edge[y++] = x;
  }
  for (let y = 0; y < ROWS; ) {
    bands.push([9 + Math.floor(random() * 12), Math.floor(random() * 20)]);
    for (let i = 0, height = 2 + Math.floor(random() * 4); i < height && y < ROWS; i++, y++) {
      band[y] = bands.length - 1;
      bandTop[y] = i === 0 ? 1 : 0;
    }
  }
  for (let y = 0, reach = 36, drift = 1; y < ROWS; ) {
    if (random() < 0.18) drift = -drift;
    reach += Math.round((random() - 0.5) * 5) + drift;
    if (random() < 0.12) reach += Math.round((random() - 0.5) * 18);
    if (reach > 58) [reach, drift] = [58, -1];
    if (reach < 14) [reach, drift] = [14, 1];
    for (let n = 2 + Math.floor(random() * 5); n > 0 && y < ROWS; n--) far[y++] = reach;
  }
  return { edge, far, band, bandTop, bands };
}

export class Scene {
  /** The depth on screen, which eases towards the game's real depth. */
  depth = 0;
  ambient = new Ambient();
  private camera = 0;
  private rock = buildRock();
  private water = new Uint8Array(0);
  /** The span of words on each screen row last frame, so lines in the water can break behind them. */
  wordsFrom = new Int16Array(0);
  wordsTo = new Int16Array(0);
  private snow: { x: number; y: number; k: number }[] = [];
  private bubbles: { x: number; y: number; size: number; phase: number }[] = [];
  private nextBubble = 0;
  /** How many times each diver of a room, by name, had spoken when last drawn. */
  private spoken = new Map<string, number>();
  /** Whether the diver of a chaos dive has been let go, and the bubbles of that have risen. */
  private freed = false;
  private menuLeft = 0;
  private menuTop = 0;
  /** The screen row the diver hangs at, and the row under the prompt and the air: a panel is set out from these. */
  base = 0;
  hudBottom = 0;
  private hudLeft = 0;
  /** Where the diver is on their way to hang, while `base` moves: -1 before the first frame. */
  private place = -1;
  touch = false;
  /** The screen rows a panel lies over, where it lies over the rock: no zone is named there. */
  hush: [top: number, bottom: number] | null = null;
  /** When each lit lamp was reached, by its index, and how many lamps have been reached since the game began. */
  reached = new Map<number, number>();
  lit = 0;
  /** In a room: the same for each diver's lamps, by name, the depth each diver is shown at, how far the camera has moved to the right, and the diver it stays on. */
  private marks = new Map<string, Map<number, number>>();
  private shown = new Map<string, number>();
  private across = 0;
  private shifted = 0;
  private locked: string | null = null;
  /** The camera's way to the diver it is travelling to: where it set out, and for how long it has been going. */
  private travel: { name: string; depth: number; across: number; time: number } | null = null;
  /** The depth of the diver in focus, as shown: theirs even while the camera is still on its way. */
  private held = 0;
  /** Where each diver of a room is along the boat, as shown. */
  private slots = new Map<string, number>();
  /** Where the crown set out from, by the name of the diver it is flying to. */
  private flights = new Map<string, { x: number; y: number }>();
  /** The divers of the room the player is in, or is about to make or join. */
  crew: Crew[] | null = null;
  /** The player's own suit, out of a room. */
  suit = 0;
  /**
   * The player is in a room and no dive is on. `floor` is the row under the lowest diver, which the dock does not climb
   * over.
   */
  lobby = false;
  /** Discord shows the game in its small floating window, where nothing can be pressed: only what is happening is drawn. */
  glance = false;
  floor = 0;
  /** What each diver of a room last said, and what the player is typing to say (null while they are not). */
  chat: Chat[] = [];
  draft: Draft | null = null;
  /** The letters selected in what the player types (from `selection` in ui.ts): of the draft while there is one, else of the answer. */
  selection: [number, number] | null = null;
  /** Where the caret is in what the player types (from `caret` in ui.ts), as `selection` is; null leaves it at the end. */
  caret: number | null = null;
  /** Where what the player is typing was drawn, for the field that takes it to be laid over. */
  speaking: { x: number; y: number; w: number; h: number } | null = null;
  /**
   * On a phone in a dive, while the player may talk: the button that opens what they say; and where it was drawn, for
   * the page's own button to be laid over.
   */
  talkButton: "closed" | "open" | null = null;
  talkBox: { x: number; y: number; w: number; h: number } | null = null;
  /** The box behind an open panel's words, out to the right edge of the screen (see `draw`). */
  shade: { left: number; top: number; bottom: number } | null = null;
  /** Where each diver of a room stands on the frame, by name, as last drawn, and the one whose control has the focus. */
  places = new Map<string, { x: number; y: number; w: number; h: number }>();
  chosen: string | null = null;
  /** Where each diver's name stands on the frame, as last drawn, for the host to press in a dive. */
  private names = new Map<string, { x: number; y: number; w: number; h: number }>();
  /** How far the room's places are spread out, from 0 (as in a dive) to 1 (all in view), and the panel's box as shown. */
  private spread = 0;
  private gap = LINE_GAP;
  private shaded: { left: number; top: number; bottom: number } | null = null;
  turn: Turn | null = null;
  /** Seconds since the frame before, for what moves while the words are drawn. */
  private dt = 0;
  /**
   * The player's latest answers to a swarm's prompt as they stand on their row, by "round:index": where each is, eased
   * towards its place, when it came, and when it began to leave the row, pushed out by newer ones.
   */
  private row = new Map<string, { x: number; word: string; right: boolean; came: number; left?: number }>();
  /** The middle of the diver in focus, on the frame, as last drawn. */
  focus = { x: 0, y: 0 };
  /** How starved of air the diver is, from 0 (fine) to 1 (out). */
  panic = 0;

  /** For the player whose air it is, not for those who watch. */
  get alarm(): number {
    return !this.turn || this.turn.yours ? this.panic : 0;
  }
  pulse = 0;

  /** Draw one frame and return the soft lights to lay over it. While a panel is open (`covered`), the words it takes the place of are left out. */
  draw(frame: Frame, game: Game, menu: Menu, dt: number, time: number, covered: boolean): Light[] {
    this.dt = dt;
    const { width: W, height: H } = frame;
    const crew = this.crew;
    const places = lobbyPlaces(W);
    // At the end of a room's dive every diver is hauled up in view, spread along the boat as before it.
    const everyPlace = this.lobby || !!crew?.some((diver) => diver.hauled);
    this.spread = approach(this.spread, everyPlace ? 1 : 0, 1 - Math.exp(-dt * 5), 2 * dt);
    this.gap = LINE_GAP + (places.gap - LINE_GAP) * this.spread;
    let diving: boolean;
    if (crew) diving = this.follow(crew, dt);
    else {
      this.shown.clear();
      this.marks.clear();
      this.slots.clear();
      this.locked = null;
      this.travel = null;
      this.across = 0;
      const gap = game.depth - this.depth;
      if (game.phase === "ascent") {
        const t = Math.min(1, game.phaseTime / ascentSeconds(game.depth));
        this.depth = game.depth * (1 - t * t * (3 - 2 * t));
      } else if (game.phase === "done") {
        this.depth = 0;
      } else {
        // Ease towards the real depth, but never slower than 25 m/s, so the dive actually arrives; faster as a swarm's
        // answers are played back, to keep up with them as they come out.
        this.depth = approach(this.depth, game.depth, 1 - Math.exp(-dt * (game.swarm?.played ? 7 : 1.6)), 25 * dt);
      }
      diving = Math.abs(gap) > 4;
    }
    const camera = rowOf(this.depth);
    const scroll = camera - this.camera;
    this.camera = camera;
    // In a glance the diver hangs at the right, out of the words' way; in a room every place stays in view.
    const aside = this.glance ? W - GLANCE_LINE - CHAIN_X : 0;
    const across = Math.round(this.across - aside + (places.across - this.across + aside) * this.spread);
    const sideways = across - this.shifted;
    this.shifted = across;

    const wide = W >= 300;
    const asked = !wide && !this.glance && (game.phase === "ask" || game.phase === "verdict") && !!game.prompts[game.round];
    // In a room the boat rises a little, to leave open water between the divers and the dock.
    const goal = asked ? Math.min(Math.max(H * 0.36, this.hudBottom + 12), H - 76) : H * (this.lobby ? (wide ? 0.28 : 0.2) : 0.36);
    this.place = this.place < 0 ? goal : approach(this.place, goal, 1 - Math.exp(-dt * 6), 20 * dt);
    const base = (this.base = Math.round(this.place)); // screen row of the diver's world row
    const rowAt = (y: number) => camera + y - base;
    const screenY = (row: number) => row - camera + base;

    if (!crew && game.lamps.length === 0 && this.reached.size > 0) {
      this.reached.clear();
      this.ambient.clear();
    }
    /** The lamps of a line that are in view. A lit one shows once its diver has come down to it. */
    const hang = (marks: Map<number, number>, list: Lamp[], depth: number, x: number) => {
      if (!list.length) marks.clear();
      return list.flatMap((lamp, i) => {
        if (lamp.lit && !marks.has(i) && depth >= lamp.depth - 2) {
          marks.set(i, time);
          this.lit++;
        }
        const reachedAt = marks.get(i);
        if (lamp.lit && reachedAt === undefined) return [];
        const stacked = list.slice(0, i).filter((other) => other.depth === lamp.depth).length;
        const y = screenY(rowOf(lamp.depth)) + 2 + stacked * 10;
        if (y < -70 || y > H + 70) return [];
        const newer = list.slice(i + 1).filter((other) => other.lit).length;
        const flare = Math.max(0, 1 - (time - (reachedAt ?? 0)) / 0.9);
        return [{ lit: lamp.lit, rarity: lamp.rarity, x: x - (CHAIN_X - LAMP_X), y, glow: Math.max(0.34, 0.78 - 0.11 * newer) * (1 + flare) }];
      });
    };

    // A chaos diver whose air ran out has a dead lantern.
    const members: Crew[] = crew?.map((diver) => ({ ...diver, slot: this.slots.get(diver.name) ?? diver.slot })) ?? [
      { slot: 0, suit: this.suit, name: "", lit: game.phase !== "lost", focus: true, depth: game.depth, lamps: game.lamps },
    ];
    // In a room of ghosts alone nobody hangs on a line.
    const focus = members.find((diver) => diver.focus) ?? members[0] ?? { slot: 0 };
    const lineX = (slot: number) => Math.round(CHAIN_X + slot * this.gap - across);
    // In a room the lines are longer, and on a narrow screen every other diver hangs lower still, so that names have room.
    // A glance has no panel under the divers but may be too short for the full drop: the lower divers hang as low as fits.
    // 61: in a glance 95 rows tall, it brings the lower divers' places down to the foot of the frame.
    const drop = this.glance ? Math.min(STAGGER, H - 61) : STAGGER;
    const staggered = (slot: number) => Math.round(this.spread * (LONGER + (wide ? 0 : (drop * (1 - Math.cos(Math.PI * slot))) / 2)));
    const near = (slot: number, to: number) => Math.round(slot) === Math.round(to);
    const lines = members
      .filter((diver) => (this.lobby || wide || !this.turn ? lineX(diver.slot) > -22 && lineX(diver.slot) + 21 <= (wide && !everyPlace ? 172 : W) : near(diver.slot, focus.slot) || near(diver.slot, focus.slot - 1)))
      .map((diver) => {
        const depth = crew ? this.shown.get(diver.name)! : this.depth;
        const settled = diver.focus ? !diving : Math.abs(diver.depth - depth) <= 4;
        const death = diver.dying !== undefined ? dying(diver.dying, screenY(rowOf(depth)) - held(game) + staggered(diver.slot) + 26 - Math.max(0, screenY(SURFACE_ROW))) : null;
        const bob = settled && !death?.limp ? Math.round(Math.sin(time * 1.3 + diver.slot * 2)) : 0;
        const place = screenY(rowOf(depth)) + bob - held(game) + staggered(diver.slot);
        // Hauled up, a diver is out of sight once their boots are under the hull, or over the top of the screen.
        const away = diver.going ? going(diver.going, place + 26 - Math.max(0, screenY(SURFACE_ROW))) : diver.returning !== undefined ? going({ how: "ghost", t: GOING_SECONDS.ghost - diver.returning }, 0) : null;
        const x = lineX(diver.slot) + (away?.dx ?? 0);
        const marks = crew ? (this.marks.get(diver.name) ?? this.marks.set(diver.name, new Map()).get(diver.name)!) : this.reached;
        const y = place + (away?.dy ?? 0) + (death?.dy ?? 0);
        // One hauled up into the boat takes their lantern with them.
        const lit = diver.lit && (!death || death.lit) && (!away || (away.lit && y + 17 > screenY(SURFACE_ROW)));
        return { ...diver, x, y, bob, drift: away?.dy ?? 0, depth, lit, fade: away?.fade ?? 0, spirit: away?.spirit ?? 0, lamps: hang(marks, diver.lamps ?? [], depth, x) };
      });
    const lamps = lines.flatMap((line) => line.lamps);
    // Without the bob or the drift of one going, or the top of the dock would move with them.
    this.floor = Math.max(0, ...lines.map((line) => line.y - line.bob - line.drift + 34));
    const lead = lines.find((line) => line.focus);
    if (lead) this.focus = { x: lead.x + 10, y: lead.y + 12 };
    const sub = vessel(game);

    // A swarm's air running out only means time is up, so the alarm stops with it.
    const timeUp = (game.swarm || this.turn?.swarm) && game.air <= 0;
    const starved = game.phase === "ask" && !timeUp ? Math.max(0, 1 - game.air / (this.full(game) / 3)) : 0;
    this.panic += (starved - this.panic) * Math.min(1, dt * 5);
    this.pulse += dt * (1.2 + this.panic * 1.6) * Math.PI * 2;
    const beat = Math.max(0, Math.sin(this.pulse)) ** 2;
    const sputter = 1 - this.panic * (0.45 + 0.3 * Math.max(0, Math.sin(time * 31) * Math.sin(time * 7.7)));

    // Only the diver in focus is short of air: theirs is the lantern that sputters.
    const lanterns = lines.filter((line) => line.lit).map((line) => ({ x: line.x + 18.5, y: line.y + 19.5, fade: line.focus ? 1 - 0.3 * this.panic : 1, sputter: line.focus ? sputter : 1 }));
    const warm: Lit[] = lanterns.map(({ x, y, fade }) => ({ x, y, r: 62 * fade, i: 1 }));
    for (const lamp of lamps) if (lamp.lit) warm.push({ x: lamp.x + 2.5, y: lamp.y + 2.5, r: 30 + lamp.glow * 14, i: Math.min(0.95, lamp.glow) });

    const flicker = 0.95 + 0.05 * Math.sin(time * 9) * Math.sin(time * 5.3);
    const lights: Light[] = lanterns.flatMap(({ x, y, fade, sputter }): Light[] => [
      { x, y, radius: 74 * fade, rgb: [255, 150, 60], strength: 0.62 * flicker * sputter },
      { x, y, radius: 22, rgb: [255, 220, 150], strength: 0.45 * flicker * sputter },
    ]);
    for (const lamp of lamps) {
      if (lamp.lit) lights.push({ x: lamp.x + 2.5, y: lamp.y + 3, radius: 16 + lamp.glow * 20, rgb: lampLight(lamp.rarity), strength: 0.12 + lamp.glow * 0.4 });
    }
    if (this.alarm > 0.01) {
      const strength = this.alarm * (0.3 + 0.9 * beat);
      const radius = Math.min(W, H) * 0.9;
      const edges = [[W / 2, -radius / 6], [W / 2, H + radius / 6]];
      if (W > H) edges.push([W + radius / 6, H / 2]);
      for (const [x, y] of edges) lights.push({ x: x!, y: y!, radius, rgb: [210, 40, 70], strength });
    }
    const blink = Math.floor(time * 3) % 2 === 0;
    const sunk = (name: "x" | "X", rows: string[], left: number, top: number, fade = 0) =>
      rows.flatMap((row, j) => [...row].flatMap((char, i) => (char === name && fade < 0.85 ? [{ x: left + i + 0.5, y: top + j + 0.5, radius: 20, rgb: [210, 40, 70] as Light["rgb"], strength: 0.55 * (1 - fade) }] : [])));
    const subs = sub ? lines.map((line) => ({ x: line.x - 16 + sub.dx, y: screenY(0) - 19 - CLAMPED + sub.dy + (sub.dx ? 0 : Math.round(Math.sin(time * 1.3 + line.slot * 2))) })) : [];
    if (sub) for (const at of subs) lights.push(...sunk(blink ? "x" : "X", SUB, at.x, at.y, sub.fade));
    if (game.chaos && !sub && Math.floor(time * 1.2) % 2 === 0) for (const line of lines) lights.push(...sunk("X", BUOY, line.x - 2, screenY(SURFACE_ROW) - 3));
    for (const line of lines) if (alarmed(line)) lights.push({ x: line.x + 18.5, y: line.y + 19.5, radius: 30, rgb: [210, 40, 70], strength: 0.6 });

    const light = (list: Lit[], x: number, y: number) => {
      let value = 0;
      for (const l of list) {
        const d = Math.hypot(x - l.x, y - l.y);
        if (d < l.r) value += l.i * (1 - d / l.r) ** 2;
      }
      return value;
    };
    const rockLight = (x: number, y: number) => {
      let value = 0;
      for (const l of warm) {
        const big = l.i >= 1;
        const r = big ? 72 : 34 + l.i * 9;
        const d = Math.hypot(x - l.x, (y - l.y) * (big ? 1 : 1.2));
        if (d < r) value += (big ? 0.8 : l.i * 1.1) * (1 - d / r) ** 1.5;
      }
      return value;
    };

    frame.clear();
    if (this.water.length !== H) {
      this.water = new Uint8Array(H);
      this.wordsFrom = new Int16Array(H).fill(W);
      this.wordsTo = new Int16Array(H).fill(-1);
    }
    const behindWords = (x: number, y: number) => x >= this.wordsFrom[y]! && x <= this.wordsTo[y]!;
    const water = this.water;
    for (let y = 0; y < H; y++) {
      const row = rowAt(y);
      const depth = depthOf(row);
      const [from, to, mix] =
        row < SURFACE_ROW ? [1, 1, 0]
        : depth < 200 ? [4, 3, depth / 200]
        : depth < 1000 ? [3, 2, (depth - 200) / 800]
        : depth < 3965 ? [2, 2, 0]
        : depth < 4000 ? [2, 1, (depth - 3965) / 35]
        : depth < 6000 ? [1, 1, 0]
        : depth < 8500 ? [1, 0, (depth - 6000) / 2500]
        : [0, 0, 0];
      water[y] = mix > 0.5 ? to : from;
      // The near wall, drawn later, covers the water left of its edge.
      const hidden = this.rock.edge[rockAt(row)]! - across;
      for (let x = Math.max(0, hidden + 1); x < W; x++) {
        if (row < SURFACE_ROW) frame.put(x, y, hash(x, row) < 0.003 ? 6 : 1);
        else if (row === SURFACE_ROW && !behindWords(x, y)) frame.put(x, y, (x + Math.floor(time * 3)) % 9 < 5 ? 6 : 5);
        else frame.put(x, y, mix > 0 && dither(x, row, mix) ? to : from);
      }
    }

    const surface = screenY(SURFACE_ROW);
    const slots = members.map((diver) => diver.slot);
    if (!game.chaos && surface > -20 && surface < H + 20) {
      // In a room the hull runs under every place, taken or not.
      const hull = this.lobby ? [...slots, 0, MAX_PLAYERS - 1] : slots;
      const stern = lineX(Math.min(...hull)) - 24;
      const bow = lineX(Math.max(...hull)) + 50;
      frame.block = 224;
      for (let j = 0; j < 7; j++) for (let x = stern + j; x <= bow - j; x++) frame.put(x, surface - 6 + j, j === 0 ? 3 : 0);
      for (const slot of slots) {
        const x = lineX(slot);
        for (let j = 0; j < 7; j++) for (let i = 14; i <= 34; i++) frame.put(x + i, surface - 13 + j, j === 0 ? 3 : 0);
        frame.sprite(["aa....aa"], x + 18, surface - 10, "a");
      }
      frame.block = -1;
    }

    // In a room the world goes on past the last line, and before a dive, with every place close together, the far wall
    // stands off the screen.
    const wall = W + Math.max(...slots) * this.gap - across + Math.round(this.spread * W);
    const end = Math.min(W, wall);
    for (let y = 0; y < H; y++) {
      const row = rowAt(y);
      if (row <= SURFACE_ROW) continue;
      const reach = this.rock.far[rockAt(row)]!;
      for (let x = wall - reach; x < end; x++) frame.put(x, y, Math.max(0, water[y]! - 1));
    }

    for (let cy = Math.floor(rowAt(0) / 24); cy <= Math.floor(rowAt(H) / 24); cy++) {
      if (depthOf(cy * 24) < 800) continue;
      for (let cx = Math.max(4, Math.floor(across / 24)); cx * 24 - across < W; cx++) {
        const chance = hash(cx * 7 + 3, cy);
        const out = hash(cx + Math.floor(time * 0.7) * 31, cy) < 0.15;
        if (chance > 0.3 || out) continue;
        const x = cx * 24 + Math.floor(hash(cx, cy * 3 + 1) * 24) - across;
        const row = cy * 24 + Math.floor(hash(cx * 5, cy) * 24);
        frame.put(x, screenY(row), chance < 0.15 ? 8 : 17);
      }
    }

    this.ambient.chaos = game.chaos;
    // The giant anglerfish comes only for one who is diving, never for one who watches a room's dive.
    const watching = !!this.turn?.watcher;
    this.ambient.diving = (game.phase === "ask" || game.phase === "verdict") && !watching;
    this.ambient.focus = this.focus;
    // Back on the title screen, or once the player only watches, the giant anglerfish of a dive that was left is gone.
    if (game.phase === "title" || watching) this.ambient.creatures = this.ambient.creatures.filter((creature) => creature.kind !== "leviathan");
    this.ambient.update(dt, this.depth, scroll, W, H, surface + 1);
    frame.hushed = behindWords;
    this.ambient.draw(frame, water, time, lights, behindWords);
    frame.hushed = null;

    const flakes = Math.round((W * H) / 250);
    while (this.snow.length < flakes) this.snow.push({ x: Math.random() * W, y: Math.random() * H, k: Math.random() });
    this.snow.length = flakes;
    for (const flake of this.snow) {
      flake.y = (((flake.y + (2 + flake.k * 4) * dt - scroll * (0.7 + 0.3 * flake.k)) % H) + H) % H;
      flake.x = (((flake.x + Math.sin(time * 0.4 + flake.k * 20) * dt * 1.5 - sideways * (0.7 + 0.3 * flake.k)) % W) + W) % W;
      const x = Math.floor(flake.x);
      const y = Math.floor(flake.y);
      if (rowAt(y) <= SURFACE_ROW) continue;
      const w = light(warm, x, y);
      const tint = w > 0.42 ? 16 : w > 0.2 ? 15 : w > 0.08 ? 14 : w > 0.03 ? 13 : 0;
      frame.put(x, y, tint || (flake.k < 0.22 ? 4 : 3));
    }

    const boundaries = ZONES.map((from, i) => ({ from, name: t().dive.zones[i]!.short, y: screenY(rowOf(from)) })).slice(1);

    // The sea behind an open panel's words darkens towards them around their box, so the two meet without an edge.
    const box = this.shade;
    const ease = (from: number, to: number) => approach(from, to, 1 - Math.exp(-dt * 12), 60 * dt);
    const shaded = (this.shaded = box && this.shaded ? { left: ease(this.shaded.left, box.left), top: ease(this.shaded.top, box.top), bottom: ease(this.shaded.bottom, box.bottom) } : box);
    if (box && shaded) {
      const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
      // Above, it never reaches over the surface: between the two it takes what room there is.
      const above = Math.min(SOFT_EDGE, shaded.top - surface - 2);
      const from = Math.max(0, surface + 1, Math.round(Math.min(box.top, shaded.top - above)));
      const to = Math.min(H, Math.max(box.bottom, shaded.bottom + SOFT_EDGE));
      for (let y = from; y < to; y++) {
        const down = y >= shaded.top ? (shaded.bottom + SOFT_EDGE - y) / SOFT_EDGE : above > 0 ? (y - shaded.top + above) / above : 0;
        for (let x = Math.max(0, Math.round(Math.min(box.left, shaded.left - SOFT_EDGE))); x < W; x++) {
          const inside = x >= box.left && y >= box.top && y < box.bottom;
          const k = inside ? 2 : 2 * smooth(down) * smooth((x - shaded.left + SOFT_EDGE) / SOFT_EDGE);
          const steps = Math.floor(k) + (dither(x, y, k - Math.floor(k)) ? 1 : 0);
          const color = frame.color[y * W + x]!;
          if (steps && color >= 2 && color <= 5) frame.put(x, y, Math.max(1, color - steps));
        }
      }
    }

    const shift = -across;
    frame.block = 224;
    for (let y = 0; y < H; y++) {
      const row = rowAt(y);
      const r = rockAt(row);
      const edge = this.rock.edge[r]! + shift;
      const above = this.rock.edge[r - 1]! + shift;
      const below = this.rock.edge[r + 1]! + shift;
      const band = this.rock.band[r]!;
      const [slab, offset] = this.rock.bands[band]!;
      const lean = hash(band, -999);
      for (let x = 0; x <= Math.min(edge, W - 1); x++) {
        const grain = hash(band, Math.floor((x - shift + offset) / slab));
        const crack = (this.rock.bandTop[r] === 1 && grain > 0.3) || ((x - shift + offset) % slab === 0 && grain > 0.55);
        const lit = rockLight(x - (lean - 0.5) * 9, y) + (lean - 0.5) * 0.05 + (grain - 0.5) * 0.03;
        const rim = x === edge || x > above || x > below;
        let level = lit > 0.29 ? 3 : lit > 0.165 ? 2 : lit > 0.085 ? 1 : 0;
        if (crack && !rim) level = Math.max(0, level - 1);
        frame.put(x, y, (rim ? [2, 12, 13, 14] : [0, 1, 12, 13])[level]!);
      }
      for (let x = Math.max(0, above + 1); x <= Math.min(edge, W - 1); x++) {
        const lit = rockLight(x, y);
        frame.put(x, y, lit > 0.3 ? 15 : lit > 0.17 ? 14 : lit > 0.08 ? 13 : 3);
      }
    }

    frame.block = -1;
    for (let y = 0; y < H; y++) {
      const row = rowAt(y);
      if (row < 1 || row > KELP_ROWS) continue;
      const r = row + PAD;
      const edge = this.rock.edge[r]! + shift;
      // Only a ledge, where the wall steps out, holds anything.
      if (edge <= this.rock.edge[r - 1]! + shift) continue;
      const deep = row / KELP_ROWS;
      for (const [k, x] of [edge, edge - 2].entries()) {
        const chance = hash(row, k * 31 + 5);
        if (chance > (k ? 0.35 : 0.8) - 0.4 * deep) continue;
        const kelp = deep < 0.45 && chance < 0.5;
        const tall = kelp ? Math.round((12 + 24 * hash(row, k + 9)) * (1 - deep)) : 3 + Math.floor(4 * hash(row, k + 17));
        const sway = Math.sin(time * 0.8 + row * 0.9 + k * 2);
        for (let h = 1; h <= tall; h++) {
          const up = h / tall;
          const px = Math.round(x + 1 + h * (kelp ? 0.3 : 0.4) + sway * (kelp ? 2.5 : 1) * up ** 1.5);
          const py = y - h;
          if (py < 0 || rowAt(py) <= SURFACE_ROW || behindWords(px, py)) continue;
          if (px <= this.rock.edge[Math.max(1, rowAt(py) + PAD)]! + shift) continue;
          const lit = rockLight(px, py);
          frame.put(px, py, lit > 0.29 && up > 0.6 ? 21 : lit > 0.12 ? 20 : 19);
          if (kelp && h % 5 === 3 && h < tall - 1) frame.put(px + (h % 10 === 3 ? 1 : -1), py - 1, lit > 0.12 ? 20 : 19);
        }
      }
    }

    // In a glance the rock stands behind the words, and the depth in the corner says as much.
    for (const zone of this.glance ? [] : boundaries) {
      if (this.hush && zone.y + 18 > this.hush[0] && zone.y + 4 < this.hush[1]) continue;
      // A name the bottom edge would cut waits until it fits.
      if (zone.y + 18 > H) continue;
      // Nor is a name drawn where words stood last frame, as they do across a narrow screen.
      const named = 4 + shift + Math.max(measure(FONTS.tiny, zone.name), measure(FONTS.tiny, formatMeters(zone.from)));
      let crowded = false;
      for (let y = Math.max(0, zone.y + 4); y < Math.min(H, zone.y + 18); y++) crowded ||= this.wordsFrom[y]! <= named && this.wordsTo[y]! >= 0;
      if (crowded) continue;
      drawText(frame, FONTS.tiny, zone.name, 4 + shift, zone.y + 4, 6);
      drawText(frame, FONTS.tiny, formatMeters(zone.from), 4 + shift, zone.y + 12, 5);
    }

    frame.block = 166;
    for (const line of lines) {
      const x = line.x;
      const snapped = line.going?.how === "banned" && line.going.t >= SNAP;
      for (let y = Math.max(0, snapped ? line.y + 2 : surface); y < H; y++) {
        const row = rowAt(y);
        if (behindWords(x, y)) continue;
        let near = 99;
        for (const l of warm) if (Math.abs(l.x - x) < 30) near = Math.min(near, Math.abs(y - l.y) / (l.i < 1 ? l.i * 0.9 + 0.2 : 2.2));
        const link = ((row % 3) + 3) % 3 !== 2;
        let color = link ? 5 : 3;
        if (near < 3) color = link ? 15 : 14;
        else if (near < 7) color = link ? 14 : 13;
        else if (near < 11) color = link ? 13 : 12;
        else if (y > line.y + 29) color = link ? ((y - line.y - 29) / (H - line.y - 29) > 0.5 ? 3 : 4) : 2;
        frame.put(x, y, color);
      }
    }
    if (this.lobby) {
      for (let slot = 0; slot < MAX_PLAYERS; slot++) {
        if (members.some((diver) => Math.round(diver.slot) === slot)) continue;
        const x = lineX(slot);
        const hook = screenY(0) - held(game) + staggered(slot) + 8;
        for (let y = Math.max(0, surface + 1); y < hook; y += 2) frame.put(x, y, 5);
        frame.put(x, hook, 6);
        frame.put(x + 1, hook + 1, 6);
        frame.put(x + 2, hook, 6);
      }
    }
    for (const lamp of lamps) {
      for (let x = lamp.x + 5; x < lamp.x + CHAIN_X - LAMP_X; x++) frame.put(x, lamp.y, lamp.lit ? 13 : 5);
      if (lamp.lit) {
        drawLitLamp(frame, lamp.rarity, lamp.x, lamp.y, time);
        frame.emit = 150;
        frame.sprite(FRY, lamp.x + 1, lamp.y + 8);
        frame.emit = 0;
      } else {
        frame.sprite(LAMP_DEAD, lamp.x, lamp.y);
        frame.put(lamp.x + 5, lamp.y + 4, 5);
        frame.put(lamp.x + 3, lamp.y + 7, 5);
      }
    }
    if (game.chaos) {
      const lit = (rows: string[], name: "x" | "X", on: boolean) => rows.map((row) => row.replaceAll(name, on ? "x" : "r"));
      frame.block = 224;
      for (const line of lines) frame.sprite(lit(BUOY, "X", Math.floor(time * 1.2) % 2 === 0), line.x - 2, screenY(SURFACE_ROW) - 3, "x");
      if (sub) {
        let rows = lit(lit(SUB, "x", blink), "X", !blink);
        if (sub.dx && Math.floor(time * 10) % 2) rows = rows.map((row, j) => (j === 11 || j === 13 ? `.${row.slice(1)}` : row));
        for (let k = 0; k < Math.floor(sub.fade * 4); k++) rows = rows.map((row) => row.replace(/[^.]/g, (char) => DARKER[char] ?? char));
        for (const at of subs) {
          const shown = rows.map((row, j) => (at.y + j > screenY(SURFACE_ROW) ? row.replace(/[^.x]/g, (char) => DARKER[char] ?? char) : row));
          frame.sprite(shown, at.x, at.y, "x");
        }
      }
    }
    frame.block = -1;

    if (game.phase !== "drop") this.freed = false;
    else if (!this.freed && game.phaseTime >= RELEASE && lead) {
      this.freed = true;
      for (let i = 0; i < 10; i++) this.bubbles.push({ x: lead.x + 6 + Math.random() * 10, y: lead.y - 2 + Math.random() * 8, size: 1 + Math.floor(Math.random() * 3), phase: Math.random() * 6 });
    }
    for (const line of lines) {
      if (line.going?.how !== "banned" || line.going.t < SNAP || line.going.t - dt >= SNAP) continue;
      for (let i = 0; i < 8; i++) this.bubbles.push({ x: line.x + 6 + Math.random() * 10, y: line.y - 4 + Math.random() * 6, size: 1 + Math.floor(Math.random() * 3), phase: Math.random() * 6 });
    }
    for (const line of lines) {
      if (line.spoken === undefined) continue;
      if (line.spoken > (this.spoken.get(line.name) ?? line.spoken)) {
        for (let i = 0; i < 4; i++) this.bubbles.push({ x: line.x + 10 + Math.random() * 4, y: line.y - 1 - i * 3, size: 1 + Math.floor(Math.random() * 2), phase: Math.random() * 6 });
      }
      this.spoken.set(line.name, line.spoken);
    }
    this.nextBubble -= dt;
    // One whose lantern has gone out in the dive breathes no more.
    if (this.nextBubble <= 0 && lead && !(lead.dying !== undefined && lead.dying >= LIGHTS_OUT)) {
      this.nextBubble = (0.5 + Math.random() * 0.9) * (1 - 0.7 * this.panic);
      this.bubbles.push({ x: lead.x + 11 + Math.random() * 3, y: lead.y - 3, size: 1 + Math.floor(Math.random() * 3), phase: Math.random() * 6 });
    }
    this.bubbles = this.bubbles.filter((bubble) => {
      bubble.y -= 13 * dt + scroll;
      bubble.x -= sideways;
      return bubble.y > -4 && rowAt(Math.floor(bubble.y)) > SURFACE_ROW;
    });
    for (const bubble of this.bubbles) {
      const x = Math.round(bubble.x + Math.sin(time * 2 + bubble.phase) * 1.5);
      const y = Math.round(bubble.y);
      const w = light(warm, x, y);
      const hi = w > 0.3 ? 16 : w > 0.1 ? 15 : 7;
      const lo = w > 0.3 ? 14 : w > 0.1 ? 13 : 5;
      if (bubble.size === 1) frame.put(x, y, lo);
      else if (bubble.size === 2) for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) frame.put(x + i, y + j, i + j ? lo : hi);
      else for (const [i, j, c] of [[1, 0, hi], [0, 1, hi], [2, 1, lo], [1, 2, lo]] as const) frame.put(x + i, y + j, c);
    }

    // The one in focus is drawn in front. One who is out has been hauled up.
    frame.block = 178;
    for (const { x, y, suit, lit, called, fade, going: away, dying: dead, spirit } of lines.filter((line) => !line.out).sort((a, b) => Number(a.focus) - Number(b.focus))) {
      // One hauled up goes into the boat, under its hull.
      const top = (away && away.how !== "banned") || dead !== undefined ? surface + 1 : -Infinity;
      const draw = (rows: string[], left: number, from: number, glow?: string) =>
        frame.sprite(spectral(faded(rows.slice(Math.max(0, top - from)), fade), time, spirit), left, Math.max(from, top), spirit ? undefined : glow);
      // They let go of the line once they are more ghost than diver.
      if (spirit < 0.5) draw(lit ? ["rRo"] : ["rrR"], x + 8, y - 1);
      draw(WORN[suit]![lit ? 1 : 0]!, x, y - over(suit), SUITS[suit]!.glow);
      if (y + 16 >= top && !fade && !spirit) frame.put(x + 18, y + 16, lit ? 13 : 12);
      const alarm = alarmed({ lit, called });
      draw(lit ? LANTERN : alarm ? LANTERN_CALLED : LANTERN_OUT, x + 16, y + 17, lit ? "ac" : alarm ? "xc" : undefined);
    }
    // The clamp holds the helmet from either side, so it is drawn over the diver.
    if (sub && sub.fade < 0.5) for (const at of subs) frame.sprite(sub.open ? CLAMP_OPEN : CLAMP_SHUT, at.x + 22, at.y + 16);
    frame.block = -1;

    const { tiny, large } = FONTS;
    const right = wide && !everyPlace ? 180 : W - 2;
    // In a room a name has its own place, or two on a narrow screen where its neighbours hang lower.
    const room = Math.round(this.gap) * (wide ? 1 : 2) - 6;
    // Where the depth at the bottom right begins: a name at the bottom edge goes above it rather than into it.
    const depthLeft = game.phase === "title" ? W : W - 17 - measure(large, formatMeters(this.reading).toUpperCase()) - measure(tiny, t().dive.depth);
    const heartsRight = this.turn?.hearts == null ? 0 : 8 + this.ownWidth(W);
    /** Where each name's crown is, or would be. */
    const crowns = new Map<string, { x: number; y: number }>();
    this.places.clear();
    this.names.clear();
    /** Where how to talk is shown over the player's own diver, which what others say keeps clear of. */
    let hint: { x: number; y: number; w: number; h: number } | null = null;
    /** Where what each diver named on screen says comes from: over the middle of `cx`, down to `y`, or from `y` down if `down`. */
    const anchors = new Map<string, { cx: number; y: number; down: boolean }>();
    for (const line of lines) {
      if (!line.name) continue;
      // One going is named on the way, until they are in the boat or out of view.
      if (line.going) {
        if (line.y - 9 > surface && line.y < H) drawText(frame, tiny, line.name, Math.max(2, line.x + 10 - (measure(tiny, line.name) >> 1)), line.y - 9, 6 - Math.min(2, Math.floor(line.fade * 3)));
        crowns.set(line.name, { x: line.x + 10 - (measure(tiny, line.name) >> 1) - 7, y: line.y - 9 });
        continue;
      }
      // One going out of the dive is not named once in the boat; with the surface out of view, they are named at the top edge.
      if (line.dying !== undefined && surface > 0 && line.y + 6 < surface) continue;
      // Out of the dive, a diver has a dead lantern after their name instead of hearts; their last heart flickers as they go.
      const gone = line.out || (line.dying ?? 0) >= HEART_GONE;
      const tag = line.depthLabel && !gone ? formatMeters(line.depth) : "";
      const left = line.hearts !== undefined && line.dying !== undefined && !gone && Math.floor(line.dying * 8) % 2 === 0 ? line.hearts + 1 : line.hearts;
      // One still on the end screen has dots after their name, which come one by one, as if they were still writing.
      const hearts = gone ? 2 + OUT[0]!.length : left === undefined ? (line.reading ? 6 : 0) : 2 + heartsWidth(left);
      const crown = line.host || line.muted ? 7 : 0;
      // While the crown flies to them it is not yet on their head; as it lands it glints.
      const flying = !!line.crowned && line.crowned.t < CROWN_SECONDS;
      const glint = line.crowned && !flying ? Math.max(0, 1 - (line.crowned.t - CROWN_SECONDS) / GLINT_SECONDS) : 0;
      const above = line.out || line.y + 25 < 0;
      const below = !above && line.y > H - 6;
      // A glance shows the diver in focus; the corners it would name the others in hold the depth and the verdict.
      if ((above || below) && this.glance) continue;
      if (above || below) {
        const text = tag ? `${line.name} ${tag}` : line.name;
        const width = 7 + crown + measure(tiny, text) + hearts;
        const x = Math.max(2, Math.min(right - width, line.x + 10 - (width >> 1)));
        const y = above ? 3 : x + width > depthLeft || x < heartsRight ? H - 32 : H - 8;
        frame.sprite(above ? UP : DOWN, x, y + 1);
        crowns.set(line.name, { x: x + 7, y });
        this.names.set(line.name, { x, y: y - 2, w: width, h: 9 });
        if (line.host && !flying) drawCrown(frame, x + 7, y, 6);
        if (line.muted) drawMuted(frame, x + 7, y, 6);
        const end = drawText(frame, tiny, text, x + 7 + crown, y, gone ? 5 : 6);
        if (gone) frame.sprite(OUT, end + 2, y);
        else if (left !== undefined) drawHearts(frame, left, end + 2, y);
        // What they say comes from where they are named: hanging under a name at the top, rising over one at the bottom.
        anchors.set(line.name, { cx: x + (width >> 1), y: above ? y + 7 : y - 2, down: above });
        continue;
      }
      const at = (width: number) => Math.max(2, Math.min(right - width, line.x + 10 - (width >> 1)));
      // One the top of the screen cuts through is named under the boots, as are those still held under a submarine.
      // One going out of the dive is hauled up past the top, their name going with them.
      const under = (line.y < (tag ? 18 : 10) && line.dying === undefined) || !!sub;
      const y = under ? line.y + 29 : line.y - 9;
      frame.emit = line.lit ? 70 : 0;
      const name = everyPlace ? clip(line.name, room - crown) : line.name;
      // The diver in focus has the mark before the name, which moves over only if the screen's edge leaves it no room.
      const chosen = this.lobby && this.chosen === line.name;
      const x = Math.max(chosen ? 8 : 2, at(crown + measure(tiny, name) + hearts));
      crowns.set(line.name, { x, y });
      this.names.set(line.name, { x, y: y - 2, w: crown + measure(tiny, name) + hearts, h: 9 });
      // A diver is pressed on their name or on themselves, the name being over their helmet or under their boots.
      const from = Math.min(y - 4, line.y);
      if (this.lobby) this.places.set(line.name, { x: line.x - 4, y: from, w: 30, h: Math.max(line.y + 28, y + 9) - from });
      if (chosen) drawMark(frame, x - 6, y);
      if (line.host && !flying) {
        if (glint) frame.emit = Math.round(255 * glint);
        drawCrown(frame, x, y, line.lit || glint ? 16 : 6);
        if (glint > 0.5) for (const [i, j] of [[2, -4], [2, -2], [1, -3], [3, -3]] as const) frame.put(x + i, y + j, 16);
        frame.emit = line.lit ? 70 : 0;
      }
      if (line.muted) drawMuted(frame, x, y, line.lit ? 16 : 6);
      if (chosen) frame.emit = 70;
      const end = drawText(frame, tiny, name, x + crown, y, line.lit || chosen ? 16 : 6);
      frame.emit = 0;
      if (gone) frame.sprite(OUT, end + 2, y);
      else if (left !== undefined) drawHearts(frame, left, end + 2, y);
      else if (line.reading) for (let i = 0; i < Math.floor(time * 3) % 4; i++) frame.put(end + i * 2, y + 4, 6);
      if (tag) drawText(frame, tiny, tag, at(measure(tiny, tag)), under ? y + 8 : y - 8, 6);
      // Over the highest of their name, their depth and the player's own mark; over the helmet when they are named under the boots.
      anchors.set(line.name, { cx: line.x + 10, y: (under ? line.y : tag ? y - 8 : y) - (line.you && !under ? 6 : 0) - 1, down: false });
      if (line.you) {
        frame.emit = 90;
        // `end` is past the gap after the last letter.
        const middle = (x + end - tiny.gap - 1) >> 1;
        const bob = Math.round(Math.sin(time * 2.4));
        frame.sprite(CARET, middle - 2, y - 6 + bob, "a");
        frame.emit = 0;
        // Just after joining, "Tab" and a speech mark say how to talk; a phone has no Tab, and shows the mark alone.
        const talking = this.draft !== null || this.chat.some((chat) => chat.name === line.name && chat.age < speechSeconds(chat.text));
        if (line.joined !== undefined && line.joined < HINT_SECONDS && !talking && !this.glance) {
          const color = line.joined > HINT_SECONDS - HINT_FADE ? "5" : "7";
          const icon = SPEECH.map((row) => row.replaceAll("#", color));
          const top = y - 14 + bob;
          const key = this.touch ? "" : "TAB";
          const width = key ? measure(tiny, key) + 2 + 7 : 7;
          const left = middle - (width >> 1);
          if (key) drawText(frame, tiny, key, left, top, Number(color));
          frame.sprite(icon, left + width - 7, top);
          hint = { x: left - 1, y: top - 1, w: width + 2, h: 8 };
        }
      }
      if (line.lastDepth !== undefined) {
        const last = formatMeters(line.lastDepth);
        drawText(frame, tiny, last, at(measure(tiny, last)), line.y + 27, 5);
      }
    }

    // One not in view says it at the bottom left, after their name, as does one in a dive whose words would reach up into
    // the prompt; in the room, where the words lie at the bottom, a ghost says it from the sky at the top left. The newest
    // is nearest its diver: an older one it would cover goes up above it.
    this.speaking = null;
    if (this.lobby || this.turn) {
      // The corner is over the player's hearts, and over the button that opens what they say on a phone.
      const corner = this.talkButton ? H - 32 : H - 18;
      const place = (name: string, text: string, typing: boolean, lift: number): Speech | null => {
        const at = anchors.get(name);
        if (at) {
          const bubble = speech(text, at.cx, at.down ? at.y + lift : at.y - lift, W, typing, true, at.down);
          const clear = bubble.y >= this.hudBottom + 2 || bubble.x + bubble.w <= this.hudLeft - 4;
          if (!this.turn || clear) return bubble;
        }
        // Nor does a glance in a dive say in the corner what has no room by its diver.
        if (this.glance && !this.lobby) return null;
        return speech(typing ? text : `${name} ~ ${text}`, 0, this.lobby ? 0 : corner, W, typing, false, this.lobby);
      };
      const spoken: (Speech & { edge: number; ink: number; caret?: number | null; selected?: [number, number] | null })[] = [];
      const drafted = this.draft && place(this.draft.name, this.draft.text, true, 0);
      if (drafted) spoken.push({ ...drafted, edge: 15, ink: 7, caret: !this.selection && Math.floor(time * 2.5) % 2 === 0 ? (this.caret ?? drafted.said.length) : null, selected: this.selection });
      const said = this.chat.filter((chat) => chat.age < speechSeconds(chat.text));
      for (const chat of said.toSorted((a, b) => a.age - b.age)) {
        const dim = speechSeconds(chat.text) - chat.age < SPEECH_FADE;
        const bubble = place(chat.name, chat.text, false, Math.round(Math.min(4, chat.age * 8)));
        if (!bubble) continue;
        const taken = hint ? [hint, ...spoken] : spoken;
        for (let i = 0; i < taken.length; i++) {
          const other = taken[i]!;
          const apart = bubble.x + bubble.w <= other.x || other.x + other.w <= bubble.x || bubble.y + bubble.h + 4 <= other.y || other.y + other.h + 4 <= bubble.y;
          if (apart) continue;
          bubble.y = bubble.down ? other.y + other.h + 5 : other.y - bubble.h - 5;
          i = -1;
        }
        spoken.push({ ...bubble, edge: chat.bad ? 18 : dim ? 4 : 5, ink: dim ? 5 : 7 });
      }
      for (const bubble of spoken.toReversed()) {
        drawSpeech(frame, bubble, bubble.edge, bubble.ink, bubble.caret, bubble.selected);
        this.cover(bubble.x, bubble.x + bubble.w, bubble.y, bubble.y + bubble.h);
      }
      if (drafted) this.speaking = spoken[0]!;
    }
    this.talkBox = null;
    if (this.talkButton) {
      const icon = SPEECH.map((row) => row.replaceAll("#", this.talkButton === "open" ? "a" : "7"));
      frame.sprite(icon, 6, H - 26);
      this.talkBox = { x: 2, y: H - 30, w: 15, h: 14 };
    }

    // The crown comes from above if the old host is not in view.
    for (const line of lines) {
      const to = crowns.get(line.name);
      if (!line.crowned || line.crowned.t >= CROWN_SECONDS || !to) {
        this.flights.delete(line.name);
        continue;
      }
      if (!this.flights.has(line.name)) this.flights.set(line.name, crowns.get(line.crowned.from) ?? { x: to.x, y: to.y - 20 });
      const from = this.flights.get(line.name)!;
      const p = line.crowned.t / CROWN_SECONDS;
      const k = p * p * (3 - 2 * p);
      frame.emit = 150;
      drawCrown(frame, Math.round(from.x + (to.x - from.x) * k), Math.round(from.y + (to.y - from.y) * k - 14 * Math.sin(Math.PI * p)), 16);
      frame.emit = 0;
    }

    this.ambient.drawNear(frame, water, lights, behindWords);
    this.drawWords(frame, game, menu, time, base, diving, covered);
    return lights;
  }

  /** Ease every diver of a room towards their depth, and the camera towards the one in focus. Says whether the camera moves. */
  private follow(crew: Crew[], dt: number): boolean {
    for (const diver of crew) {
      const at = this.slots.get(diver.name);
      this.slots.set(diver.name, at === undefined || diver.going ? diver.slot : approach(at, diver.slot, 1 - Math.exp(-dt * 5), 1.5 * dt));
      const was = this.shown.get(diver.name);
      // A diver first seen is shown where they are, their lamps long reached: no lamp flares or rings for them.
      if (was === undefined) this.marks.set(diver.name, new Map(diver.lamps?.map((_, i) => [i, -Infinity])));
      const rate = diver.quick ? 7 : 1.6;
      this.shown.set(diver.name, was === undefined || diver.hauled ? diver.depth : approach(was, diver.depth, 1 - Math.exp(-dt * rate), 25 * dt));
    }
    const focus = crew.find((diver) => diver.focus) ?? crew[0];
    // A room of ghosts alone has nobody to look at: the camera stays where it is.
    if (!focus) return false;
    const depth = (this.held = this.shown.get(focus.name)!);
    const x = (this.slots.get(focus.name) ?? focus.slot) * this.gap;
    if (this.locked !== focus.name) {
      if (this.travel?.name !== focus.name) this.travel = { name: focus.name, depth: this.depth, across: this.across, time: 0 };
      const travel = this.travel;
      travel.time += dt;
      // The diver it goes to may still be sinking, so the end moves with them.
      const t = Math.min(1, travel.time / TRAVEL_SECONDS);
      const k = t * t * (3 - 2 * t);
      this.depth = travel.depth + (depth - travel.depth) * k;
      this.across = travel.across + (x - travel.across) * k;
      if (t === 1) this.locked = focus.name;
    }
    if (this.locked === focus.name) {
      this.depth = depth;
      this.across = x;
    }
    return this.locked !== focus.name || Math.abs(focus.depth - depth) > 4;
  }

  /** The depth shown. In a room it is the player's own, whoever is on screen; one who only watches sees the depth of the diver in focus. */
  private get reading(): number {
    return this.turn ? (this.turn.ownDepth ?? this.held) : this.depth;
  }

  /** How wide the player's own hearts and bar are. */
  private ownWidth(W: number): number {
    const hearts = this.turn?.hearts ?? 0;
    return heartsWidth(hearts) + (hearts < MAX_HEARTS ? 4 + 10 * (W >= 300 ? 4 : 3) + 2 + 5 : 0);
  }

  /** The seconds of air a turn starts with. */
  private full(game: Game): number {
    return this.turn?.air ?? fullAir(game);
  }

  nameAt(x: number, y: number): string | null {
    for (const [name, at] of this.names) if (x >= at.x && x < at.x + at.w && y >= at.y && y < at.y + at.h) return name;
    return null;
  }

  /** Which line of the title menu is at a point of the frame. No line has an index outside the menu. */
  menuAt(x: number, y: number): number {
    return x < this.menuLeft - 8 ? -1 : Math.floor((y - this.menuTop + 2) / MENU_ROW);
  }

  /** Remember where words are, with a little room around them, so that the lines in the water break behind them. */
  cover(from: number, to: number, top: number, bottom: number) {
    for (let y = Math.max(0, top - 2); y <= Math.min(this.wordsFrom.length - 1, bottom + 2); y++) {
      this.wordsFrom[y] = Math.min(this.wordsFrom[y]!, from - 4);
      this.wordsTo[y] = Math.max(this.wordsTo[y]!, to + 3);
    }
  }

  /** The player's latest answers to a swarm's prompt on one row. Returns the row under it. */
  private drawAnswers(frame: Frame, mine: SwarmAnswer[], round: number, left: number, top: number, room: number, time: number): number {
    const { tiny } = FONTS;
    const ease = 1 - Math.exp(-this.dt * 16);
    const latest = mine.slice(-SHOWN_ANSWERS).toReversed();
    const keys = new Set(latest.map((_, rank) => `${round}:${mine.length - 1 - rank}`));
    for (const [key, one] of this.row) {
      if (!key.startsWith(`${round}:`) || (one.left !== undefined && time - one.left > LEAVE_SECONDS)) this.row.delete(key);
      else if (!keys.has(key)) one.left ??= time;
    }
    let place = left;
    // The newest is not drawn until the one after it has moved out of its way.
    let opened = Infinity;
    let newest: string | null = null;
    latest.forEach(({ text, answer }, rank) => {
      const key = `${round}:${mine.length - 1 - rank}`;
      const word = plain(answer ?? text);
      const one = this.row.get(key) ?? { x: left, word, right: answer !== null, came: time };
      this.row.set(key, one);
      one.x += (place - one.x) * ease;
      if (rank === 0) newest = key;
      if (rank === 1) opened = one.x - left;
      place += measure(tiny, word) + 6;
    });
    for (const one of this.row.values()) if (one.left !== undefined) one.x += (place + 12 - one.x) * ease;
    for (const [key, { x, word, right, came, left: leaving }] of this.row) {
      const at = Math.round(x);
      const end = at + measure(tiny, word);
      if (end > left + room || (key === newest && end + 3 > left + opened)) continue;
      const gone = leaving === undefined ? 0 : (time - leaving) / LEAVE_SECONDS;
      const color = gone > 0.5 ? (right ? 4 : 3) : gone > 0 ? (right ? 6 : 4) : right ? 9 : 5;
      frame.emit = right && !gone ? (time - came < 0.3 ? 220 : 90) : 0;
      drawText(frame, tiny, word, at, top, time - came < 0.3 && right ? 10 : color);
      frame.emit = 0;
      if (!right) for (let i = at - 1; i <= end; i++) frame.put(i, top + 2, color);
      this.cover(at, end, top, top + tiny.height + 1);
    }
    return top + 9;
  }

  private drawWords(frame: Frame, game: Game, menu: Menu, time: number, base: number, diving: boolean, covered: boolean) {
    const { width: W, height: H } = frame;
    const { tiny, medium, large, huge } = FONTS;
    const wide = W >= 300;
    const x = wide ? (this.crew ? 184 : 170) : 10;
    this.hudLeft = x;
    const room = this.glance ? W - GLANCE_LINE - 12 - x : W - x - (wide ? 8 : 10);
    const answerY = base + (wide ? 10 : 32);
    const amber = (tall: number) => (row: number) => (row < tall * 0.3 ? 16 : row < tall * 0.8 ? 15 : 14);

    this.wordsFrom.fill(W);
    this.wordsTo.fill(-1);
    const cover = this.cover.bind(this);
    const say = (font: Font, text: string, tx: number, ty: number, color: Parameters<typeof drawText>[5], right = false) => {
      const end = drawText(frame, font, text, tx, ty, color, right);
      cover(right ? tx - measure(font, text) : tx, right ? tx : end, ty, ty + font.height + 1);
      return end;
    };
    // Returns where the last line is and ends.
    const sayWrapped = (font: Font, text: string, ty: number, color: Parameters<typeof drawText>[5]) => {
      let end = x;
      let y = ty;
      wrap(font, text, room).forEach((line, i) => (end = say(font, line, x, (y = ty + i * pitch(font, text)), color)));
      return { end, y };
    };
    const key = (kx: number, ky: number, label: string) => cover(kx, drawKey(frame, kx, ky, label, this.touch), ky, ky + 10);

    if (game.phase === "title") {
      if (covered) return;
      const font = fit([huge, large], "HADAL", room);
      const tall = font.height;
      const note = menu.note ?? t().title.tagline;
      const under = wrap(tiny, note, room);
      const gap = pitch(tiny, note, 8);
      const titleY = wide ? base - 4 : this.glance ? 8 : base + 32;
      // On a short screen the title stands higher, as far as it must for its last line to fit.
      const lift = Math.max(0, Math.min(titleY - 4, titleY + 4 + tall + 2 + rise(tiny, note) + 4 + under.length * gap + (this.glance ? 0 : menu.items.length) * MENU_ROW - 4 - H));
      frame.emit = 110;
      say(font, "HADAL", x, titleY - lift, amber(tall));
      frame.emit = 0;
      const top = titleY + 4 + tall + 2 + rise(tiny, note) - lift;
      under.forEach((line, i) => say(tiny, line, x, top + i * gap, menu.note ? 18 : 6));
      this.menuLeft = x;
      this.menuTop = top + 4 + under.length * gap;
      if (!this.glance) menu.items.forEach((item, i) => {
        const y = this.menuTop + i * MENU_ROW;
        const chosen = i === menu.choice;
        while (measure(tiny, item) > room) item = item.slice(0, -1);
        if (chosen) drawMark(frame, x - 6, y + 2);
        frame.emit = chosen ? 70 : 0;
        say(tiny, item, x, y + 2, chosen ? 16 : 7);
        frame.emit = 0;
        cover(x - 6, x, y + 2, y + 7);
      });
      return;
    }

    const depth = formatMeters(this.reading).toUpperCase();
    frame.emit = 255;
    say(large, depth, W - 8, H - 22, amber(14), true);
    frame.emit = 0;
    say(tiny, t().dive.depth, W - 8 - measure(large, depth) - 5, H - 13, 6, true);
    // In "longest" the player's own hearts, then the bar that wins one more (none with the most hearts).
    const hearts = this.turn?.hearts;
    if (hearts != null) drawHearts(frame, hearts, 8, H - 13);
    if (hearts != null && hearts < MAX_HEARTS) {
      const start = 8 + heartsWidth(hearts) + 4;
      const pitch = W >= 300 ? 4 : 3;
      const full = Math.floor((this.turn!.bar / this.turn!.barFull) * 10);
      for (let i = 0; i < 10; i++) {
        frame.emit = i < full ? 140 : 0;
        for (let j = 0; j < 3; j++) for (let k = 0; k < pitch - 1; k++) frame.put(start + i * pitch + k, H - 12 + j, i < full ? 9 : 3);
      }
      frame.emit = 0;
      frame.sprite(SPENT, start + 10 * pitch + 2, H - 13);
    }

    // A finished dive has no prompt.
    const prompt = game.prompts[game.round];
    // While the submarine lets the diver go, the first prompt is not yet asked.
    if (!prompt || game.phase === "drop") return;
    const asking = game.phase === "ask";
    const head = `${plain(prompt.pack)} ~ ${t().count(game.round + 1, game.prompts.length)}`;
    const watching = this.turn?.watching ? t().dive.watching(this.turn.watching) : "";
    // The count of those watching keeps together: when it does not fit after the number, it takes a line of its own.
    const together = watching && measure(tiny, `${head} ~ ${watching}`) <= room;
    let headY = sayWrapped(tiny, together ? `${head} ~ ${watching}` : head, 11, 6).y;
    if (watching && !together) headY = sayWrapped(tiny, watching, headY + pitch(tiny, watching), 6).y;
    const promptY = headY + 10;
    // In a glance a long prompt takes the small letters, so the depth keeps the foot of the screen.
    const small = this.glance && wrap(medium, plain(prompt.text), room).length > 3;
    const promptFont = small ? tiny : medium;
    const promptPitch = small ? pitch(tiny, plain(prompt.text)) : 11;
    const lines = wrap(promptFont, plain(prompt.text), room);
    lines.forEach((line, i) => say(promptFont, line, x, promptY + i * promptPitch, asking ? 7 : 6));
    const turn = this.turn;
    // In a room the row of the air is kept when there is no air to show, so that the answers taken under it stay put.
    this.hudBottom = promptY + lines.length * promptPitch + (asking || turn ? 10 : 0);
    // The answers taken are for the one typing, and nobody types in a glance.
    if (turn?.taken.length && !this.glance) this.hudBottom = sayWrapped(tiny, t().dive.taken(turn.taken.map(plain).join(", ")), this.hudBottom + 4, 6).y + 10;
    if (asking) {
      const y = promptY + lines.length * promptPitch + 4;
      const low = game.air <= this.full(game) / 3;
      const left = Math.ceil((game.air / this.full(game)) * 15);
      const blink = Math.floor(time * (low ? 5 : 2)) % 2 === 0;
      const pitch = room >= 100 ? 4 : 3;
      const start = say(tiny, t().dive.air, x, y, low ? 18 : 6) + 4;
      for (let i = 0; i < 15; i++) {
        // The last one left blinks, so the count is seen to be running.
        const color = i >= left ? 3 : low ? (blink ? 18 : 12) : i === left - 1 && !blink ? 8 : 9;
        frame.emit = i < left ? 140 : 0;
        for (let j = 0; j < 3; j++) for (let k = 0; k < pitch - 1; k++) frame.put(start + i * pitch + k, y + 1 + j, color);
      }
      frame.emit = low ? 200 : 0;
      say(low ? medium : tiny, `${Math.ceil(game.air)}`, start + 15 * pitch + 3, low ? y - 1 : y, low ? 18 : 6);
      frame.emit = 0;
    }

    if (covered) return;
    // A single player's swarm is told as a room's, with nobody else's answers to play back.
    const swarm = turn ? turn.swarm : game.swarm && { ...game.swarm, showing: null };
    // In a room the answers taken can reach down to the typing: it then moves down out of their way.
    // In a glance the diver hangs beside the words, not over them.
    const typingY = this.glance ? this.hudBottom + 13 : turn || swarm ? Math.max(answerY, this.hudBottom + 13) : answerY;
    const result = game.result;
    /** Where what the player types ahead of their turn goes. */
    let below: number;
    const tellTurn = () => {
      if (turn?.offline) say(tiny, t().rooms.reconnecting, x, typingY - 9, 18);
      else if (turn ? turn.yours : swarm) say(tiny, swarm ? t().dive.answerAll : t().dive.yourTurn, x, typingY - 9, 15);
      // One who joined during the dive only watches it, and is told so where a diver is told their turn has come.
      else if (turn?.watcher) say(tiny, t().dive.watcher, x, typingY - 9, 6);
    };
    if (this.glance) {
      // Nothing can be typed in a glance, and the depth takes the foot of the screen: one line, where the turn is told,
      // says what is happening. The depth already counts what a swarm's answers add up to.
      const line = typingY - 9;
      const shout = (text: string, good: boolean) => {
        frame.emit = good ? 255 : 0;
        sayWrapped(fit([medium, tiny], text, room), text, line, good ? 10 : 18);
        frame.emit = 0;
      };
      const gained = (answer: string, rarity: number) => `${plain(answer)} +${formatMeters(rarity * METERS_PER_POINT)}`;
      if (swarm && !asking) {
        const played = swarm.played;
        const one = played?.out ? played.scored[played.out - 1]! : null;
        if (one) shout(gained(one.answer, one.points), true);
        else if (played?.started) shout(t().dive.noLight, false);
      } else if (swarm && game.air <= 0) shout(t().dive.timesUp, false);
      else if (result) shout(result.correct ? gained(result.answer, result.rarity) : t().dive.outOfAir, result.correct);
      else if (swarm?.mine.length) this.drawAnswers(frame, swarm.mine, game.round, x, line, room, time);
      else tellTurn();
      below = typingY;
    } else if (swarm && !asking) {
      below = swarm.showing ? sayWrapped(tiny, t().dive.answersOf(plain(swarm.showing)), typingY - 9, 6).y + 9 : typingY;
      const played = swarm.played;
      const one = played?.out ? played.scored[played.out - 1]! : null;
      if (one) {
        const text = plain(one.answer);
        const font = fit([large, medium, tiny], text, room);
        const tall = font.height;
        frame.emit = 255;
        const last = sayWrapped(font, text, below, (row) => (row < tall * 0.22 ? 11 : row < tall * 0.8 ? 10 : 9));
        let y = last.y + tall + 7;
        const gain = `+${formatMeters(one.points * METERS_PER_POINT)}`;
        const end = say(tiny, gain, x, y, 10);
        frame.emit = 0;
        if (one.shared > 1) say(tiny, `~ ${t().dive.sharedBy(one.shared)}`, end + 3, y, 9);
        const sum = played!.scored.slice(0, played!.out).reduce((total, each) => total + each.points, 0);
        y += 9 + rise(tiny, t().dive.inAll("0"));
        say(tiny, t().dive.inAll(`+${formatMeters(sum * METERS_PER_POINT)}`), x, y, 6);
        below = y + 12;
      } else if (played?.started) {
        // Nothing they gave was right: no lamp is lit.
        const last = sayWrapped(medium, t().dive.noLight, below, 18);
        below = last.y + 20;
      }
    } else if (swarm && game.air <= 0) {
      // The last answers sent are waited on before the playback.
      const words = t().dive.timesUp;
      sayWrapped(fit([large, medium, tiny], words, room), words, typingY, 18);
      below = this.drawAnswers(frame, swarm.mine, game.round, x, typingY + large.height + 20, room, time);
    } else if (!result) {
      const typed = plain(game.input);
      const font = fit([large, medium, tiny], `${typed}_`, room);
      // In a room everyone sees what the diver whose turn it is types; only the diver has the caret, unless it reaches nobody.
      const yours = !turn || (turn.yours && !turn.offline);
      tellTurn();
      const selected = yours && !this.draft ? this.selection : null;
      if (selected) drawSelection(frame, font, typed, wrap(font, typed, room), selected[0], selected[1], x, typingY, pitch(font, typed));
      const { y } = sayWrapped(font, typed, typingY, yours ? 7 : 6);
      if (yours && !selected && Math.floor(time * 2.5) % 2 === 0) {
        const at = caretPlace(font, typed, wrap(font, typed, room), (this.draft ? null : this.caret) ?? typed.length, x, typingY, pitch(font, typed));
        frame.emit = 200;
        for (let j = 0; j < font.height; j++) for (let i = 0; i < (font === large ? 2 : 1); i++) frame.put(at.x + i, at.y + j, 16);
        frame.emit = 0;
      }
      // An answer with the judge is named while it is there, a wrong one briefly after; the diver can try again while the air lasts.
      const rejected = game.rejected;
      const short = (answer: string) => {
        const text = plain(answer);
        if (text.length <= 18) return text;
        const cut = text.slice(0, 18);
        const space = cut.lastIndexOf(" ");
        return `${space > 0 ? cut.slice(0, space) : cut}...`;
      };
      if (game.judging) {
        sayWrapped(tiny, `${short(game.judging)} ~ ${".".repeat(1 + (Math.floor(time * 3) % 3))}`, y + font.height + 7, 6);
      } else if (rejected && game.phaseTime - rejected.at < 1.6) {
        const why = swarm?.repeated ? t().dive.saidAlready : turn?.refusedTaken ? t().dive.takenAnswer : t().dive.noLight;
        sayWrapped(tiny, `${short(rejected.text)} ~ ${why}`, y + font.height + 7, 18);
      }
      below = y + font.height + 16;
      if (swarm) below = this.drawAnswers(frame, swarm.mine, game.round, x, below + 4, room, time);
    } else {
      const text = result.correct ? plain(result.answer) : t().dive.outOfAir;
      const font = fit([large, medium, tiny], text, room);
      const tall = font.height;
      frame.emit = result.correct ? 255 : 0;
      const last = sayWrapped(font, text, typingY, result.correct ? (row) => (row < tall * 0.22 ? 11 : row < tall * 0.8 ? 10 : 9) : 18);
      const gain = `+${formatMeters(result.rarity * METERS_PER_POINT)}`;
      const note = result.correct ? `~ ${lightOf(result.rarity)}` : "";
      let y = last.y + tall + 7 + rise(tiny, result.correct ? note : t().dive.noLight);
      const end = say(tiny, result.correct ? gain : t().dive.noLight, x, y, result.correct ? 10 : 18);
      frame.emit = 0;
      if (end + 3 + measure(tiny, note) > W - 4) say(tiny, note, x, (y += 8 + rise(tiny, note)), result.correct ? 9 : 5);
      else say(tiny, note, end + 3, y, result.correct ? 9 : 5);
      // In a room the next turn comes by itself. Over a phone's keyboard there may be no room above the depth: its own Enter key is there.
      if (!turn && !this.glance && !diving && game.phase === "verdict" && game.phaseTime > 0.6 && y + 23 <= H - 24) {
        key(x, y + 12, game.round + 1 === game.prompts.length ? t().dive.endDive : t().dive.keepGoing);
      }
      below = y + 12;
    }
    if (turn?.ahead && !this.glance) {
      const { end, y } = sayWrapped(tiny, plain(turn.ahead), below, 5);
      if (Math.floor(time * 2.5) % 2 === 0) for (let j = 0; j < tiny.height; j++) frame.put(end, y + j, 5);
    }
  }
}

/** Words in a bubble: where it stands, the diver it points down to (`cx`) if `tail`, and its lines. */
type Speech = { x: number; y: number; w: number; h: number; cx: number; tail: boolean; down: boolean; said: string; lines: string[]; gap: number; above: number };

/**
 * The bubble of words said over (cx, edge), standing as low as it can, or with `down` hanging under it as high as it
 * can; `typing` leaves room for a caret.
 */
function speech(text: string, cx: number, edge: number, W: number, typing: boolean, tail: boolean, down: boolean): Speech {
  const { tiny } = FONTS;
  const said = plain(text);
  const lines = said ? wrap(tiny, said, Math.min(84, W - 12)) : [""];
  const gap = pitch(tiny, said, 7);
  const above = rise(tiny, said);
  const w = Math.max(...lines.map((line) => measure(tiny, line))) + (typing ? 9 : 7);
  const h = lines.length * gap + 3 + above;
  return { x: Math.max(2, Math.min(W - w - 2, cx - (w >> 1))), y: down ? edge + 4 : edge - h - 4, w, h, cx, tail, down, said, lines, gap, above };
}

/** With a `caret`, a caret before that letter of the words; `selected` letters of them have the background of a selection. */
function drawSpeech(frame: Frame, { x, y, w, h, cx, tail, down, lines, gap, above, said }: Speech, edge: number, ink: number, caret?: number | null, selected?: [number, number] | null) {
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const rim = i === 0 || j === 0 || i === w - 1 || j === h - 1;
      const corner = (i === 0 || i === w - 1) && (j === 0 || j === h - 1);
      if (!corner) frame.put(x + i, y + j, rim ? edge : 0);
    }
  }
  if (tail && down) {
    frame.put(cx, y - 2, edge);
    frame.put(cx - 1, y - 4, edge);
  } else if (tail) {
    frame.put(cx, y + h + 1, edge);
    frame.put(cx - 1, y + h + 3, edge);
  }
  if (selected) drawSelection(frame, FONTS.tiny, said, lines, selected[0], selected[1], x + 3, y + 2 + above, gap);
  lines.forEach((line, i) => drawText(frame, FONTS.tiny, line, x + 3, y + 2 + above + i * gap, ink));
  if (caret != null) {
    const at = caretPlace(FONTS.tiny, said, lines, caret, x + 3, y + 2 + above, gap);
    for (let j = 0; j < 5; j++) frame.put(at.x, at.y + j, 16);
  }
}

/**
 * Where the submarine of a chaos dive is: how far it has gone from where it held the diver, across and down, how far into
 * the dark it has faded (0 to 1), and whether its clamp is open. Null when there is no submarine: it brings the diver
 * and goes, and comes back for the haul.
 */
function vessel(game: Game): { dx: number; dy: number; fade: number; open: boolean } | null {
  if (!game.chaos) return null;
  if (game.phase === "ascent" || game.phase === "done") return { dx: 0, dy: 0, fade: 0, open: true };
  if (game.phase !== "drop") return null;
  const t = game.phaseTime;
  const gone = Math.max(0, t - LEAVE);
  const dx = Math.round(24 * gone * gone);
  return { dx, dy: Math.round(dx * 0.25), fade: Math.min(1, Math.max(0, (t - 2.6) / 1.4)), open: t >= RELEASE };
}

/** How far above their place on the line the diver of a chaos dive is still held by the clamp, or is falling from it. */
function held(game: Game): number {
  if (!game.chaos || game.phase !== "drop") return 0;
  const fall = Math.min(1, Math.max(0, (game.phaseTime - RELEASE) / 0.3));
  return Math.round(CLAMPED * (1 - fall * fall));
}

/** Returns the x where it ends. */
function drawKey(frame: Frame, x: number, y: number, label: string, touch: boolean) {
  if (touch) {
    const end = drawText(frame, FONTS.tiny, label, x + 4, y + 3, 7);
    frame.sprite(ARROW, end + 3, y + 4);
    const right = end + 11;
    for (let i = x + 1; i < right; i++) {
      frame.put(i, y, 6);
      frame.put(i, y + 10, 5);
    }
    for (let j = 1; j < 10; j++) {
      frame.put(x, y + j, 6);
      frame.put(right, y + j, 5);
    }
    return right;
  }
  for (let i = 1; i < 24; i++) {
    frame.put(x + i, y, 6);
    frame.put(x + i, y + 8, 5);
  }
  for (let j = 1; j < 8; j++) {
    frame.put(x, y + j, 6);
    frame.put(x + 24, y + j, 5);
  }
  drawText(frame, FONTS.tiny, "Enter", x + 3, y + 2, 7);
  const end = drawText(frame, FONTS.tiny, label, x + 29, y + 2, 7);
  frame.sprite(ARROW, end + 3, y + 3);
  return end + 8;
}

/** How wide a row of hearts is: as many as the diver has, and never fewer than they started with. */
function heartsWidth(hearts: number): number {
  return Math.max(hearts, START_HEARTS) * 6 - 1;
}

/** Returns the x where it ends. */
function drawHearts(frame: Frame, hearts: number, x: number, y: number): number {
  for (let i = 0; i < Math.max(hearts, START_HEARTS); i++) {
    frame.emit = i < hearts ? 80 : 0;
    frame.sprite(i < hearts ? HEART : SPENT, x + i * 6, y);
  }
  frame.emit = 0;
  return x + heartsWidth(hearts);
}
