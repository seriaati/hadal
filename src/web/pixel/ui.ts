import { FONTS, drawSelection, drawText, measure, pitch, plain, rise, wrap } from "./font";
import type { Frame } from "./frame";
import { t } from "../language";
import type { Scene } from "./scene";

// The parts every panel is built from and the one way of controlling them.

export type Press = {
  kind: "press";
  id: string;
  label: string;
  press?: () => void;
  /** Pressing it opens the device's file chooser instead, and the chosen files come here: one, unless `multiple`. */
  file?: (files: File[]) => void;
  multiple?: boolean;
  /** What a screen reader says, where the label alone would not tell. */
  says?: string;
  /** Pressing it sends the form, which is what tells a password manager that a password was used. */
  submit?: boolean;
  quiet?: boolean;
  danger?: boolean;
  right?: boolean;
  /** Called when the focus leaves it. */
  left?: () => void;
  /** A setting it stands for. */
  value?: string;
  on?: boolean;
  /** Left and Right change the setting, as on a slider. */
  shift?: (way: -1 | 1) => void;
};
/** With `enter`, Enter in it calls that instead of going on. */
export type Field = { kind: "field"; id: string; label: string; max: number; dots?: boolean; password?: boolean; autocomplete: string; start?: string; enter?: () => boolean | void };
/** A level from 0 to 1 in `steps` steps (20 if not given). With `colors` it is a choice among them. */
export type Slider = { kind: "slider"; id: string; label: string; value: number; set: (value: number) => void; steps?: number; colors?: number[]; text?: string };
/** A `warm` note warns of what something will cost before it is done. */
export type Note = { kind: "note"; text: string; bad?: boolean; warm?: boolean };
export type Wait = { kind: "wait"; text: string; done: number; of: number };
/** Facts read together, such as how a room is set up. */
export type Summary = { kind: "summary"; facts: { text: string; hot?: boolean }[]; id?: string; press?: () => void; says?: string; value?: string };
/** The one thing a step is for; `dim` while it cannot be done yet. */
export type Action = { kind: "action"; id: string; label: string; press: () => void; says?: string; icon?: { rows: string[]; glow?: string }; dim?: boolean };
/** One of the divers of a room, pressed where they hang in the sea; `name` is the one the scene knows them by. */
export type Diver = { kind: "diver"; id: string; name: string; press: () => void; says: string };
/** One suit of a wardrobe. */
export type Suit = { kind: "suit"; id: string; rows: string[]; dark?: boolean; worn?: boolean; press: () => void; says: string };
/**
 * Where the parts of a slider were drawn, in pixels of the frame from the left of its row. The label is everything before
 * `label`. On the track, the cell `i` from `first`, `pitch` wide, sets the level `i + lift`; on a touch screen the track
 * is a counter, whose minus ends at `less` and whose plus begins at `more`. A drag moves the level a step per `pitch`.
 */
type Grip = { label: number; pitch: number } & ({ first: number; lift: number; end: number } | { less: number; more: number });
export type Part = Press | Field | Slider | Note | Wait | Summary | Action | Suit | { kind: "gap" };
type Control = Press | Field | Slider | Action | Diver | Suit | (Summary & { id: string; press: () => void });
/**
 * While `busy`, presses wait. `back` replaces going one step back when the player asks to (by
 * Escape, Left, the `‹` or a press outside; `head` when it was on the `‹`), and `escape` replaces it on Escape alone. `code`
 * is a room's code, which has to be read out, and which a press copies; while `copied` it says so.
 * `foot` comes after the rows; when the step is too long for its room it stays at the bottom and only the rows scroll.
 * With `sure`, the name asks "Sure?" in its place, and `sure` is called when the focus leaves it.
 * With `exit`, going back leaves something (a room). `world` are the divers pressed where they hang. `chat` is what the player says to a room: a
 * line no key moves to, opened by Tab or by starting to type, and drawn by the scene where it is said (`Scene.speaking`).
 * Enter calls its `enter`, which closes it unless that says `false`; Escape and Tab close it; the focus then goes back.
 */
export type Step = {
  title: string;
  code?: { text: string; copy: () => void; copied?: boolean };
  exit?: boolean;
  world?: Diver[];
  chat?: Field;
  rows: (Part | Part[])[];
  foot?: (Part | Part[])[];
  busy?: boolean;
  back?: (head: boolean) => void;
  escape?: () => void;
  sure?: () => void;
};

/** Where a part is, from the top left of its step. */
export type Placed = { part: Part | Diver; row: number; x: number; y: number; w: number; h: number; lines: string[] };
export type Move = "up" | "down" | "left" | "right" | "next" | "previous";

/** The height of a line on a large screen. */
const LINE = 12;
const HEAD = 14;
/** Rows scrolled above this line of a step are hidden: the step's name stays. */
const INSET = 12;
/** A step climbs over the diver only to keep this much room on a screen too short for it. */
const ROOM = 64;
/** Room before the words of a line for the mark of the focus. */
const INDENT = 7;
const STEPS = 20;
/** A suit's cell: room for the mark of the focus, a diver with a hat on and the mark of the suit worn under its feet. */
const CELL_W = INDENT + 25;
const CELL_H = 34;
const MARK = ["a..", "aa.", "aaa", "aa.", "a.."];
const EXIT = ["##.....", "#....#.", "#.#####", "#....#.", "##....."];
const CROWN = [".....", "..x..", "x.x.x", "xxxxx", "xxxxx"];
/** A speech mark struck through: "r" is the stroke. */
const MUTED = ["rxxx.", "xr..x", "x.r.x", ".xxr.", "x...r"];
const MINUS = [".....", ".....", "#####", ".....", "....."];
const PLUS = ["..#..", "..#..", "#####", "..#..", "..#.."];

/** Space on anything but a field, where it is typed. */
const spaceOnControl = (event: KeyboardEvent) => event.key === " " && (event.target as HTMLElement | null)?.dataset.kind !== "field";

// By where the key sits, not the letter it types, so the same four keys steer on AZERTY (ZQSD) and other layouts.
const WASD: Record<string, string> = { KeyW: "ArrowUp", KeyA: "ArrowLeft", KeyS: "ArrowDown", KeyD: "ArrowRight" };
/** The key pressed, with W, A, S and D read as the arrows. Only where nothing is being typed. */
export const steering = (event: KeyboardEvent) => (event.ctrlKey || event.metaKey || event.altKey ? undefined : WASD[event.code]) ?? event.key;

/**
 * The letters selected in a line of typing that has the focus, counted in its text as `plain` draws it; null if none are.
 * The line itself is invisible, so the game draws the selection.
 */
export function selection(control: Element | null): [number, number] | null {
  if (!(control instanceof HTMLInputElement) || control !== document.activeElement) return null;
  const { value, selectionStart: from, selectionEnd: to } = control;
  if (from === null || to === null || from === to) return null;
  return [plain(value.slice(0, from)).length, plain(value.slice(0, to)).length];
}

/** Where the caret is in a line of typing that has the focus, counted in its text as `plain` draws it; null if none has. */
export function caret(control: Element | null): number | null {
  if (!(control instanceof HTMLInputElement) || control !== document.activeElement || control.selectionStart === null) return null;
  return plain(control.value.slice(0, control.selectionStart)).length;
}

const isControl = <T extends Part | Diver>(part: T): part is T & Control =>
  part.kind === "press" || part.kind === "field" || part.kind === "slider" || part.kind === "action" || part.kind === "diver" || part.kind === "suit" || (part.kind === "summary" && !!part.id && !!part.press);
/** The controls that are pressed, as a button is. */
const pressed = (part: Control) => part.kind === "press" || part.kind === "action" || part.kind === "diver" || part.kind === "suit" || part.kind === "summary";
const kindOf = (part: Control) => (part.kind === "press" ? (part.file ? "file" : part.submit ? "submit" : "press") : pressed(part) ? "press" : part.kind);
const natural = (part: Part) => INDENT + (part.kind === "press" ? measure(FONTS.tiny, plain(part.label)) : 0) + 2;

export function drawMark(frame: Frame, x: number, y: number) {
  frame.emit = 220;
  frame.sprite(MARK, x, y);
  frame.emit = 0;
}

/** The mark of a room's host. */
export function drawCrown(frame: Frame, x: number, y: number, color: number) {
  CROWN.forEach((row, j) => [...row].forEach((char, i) => char === "x" && frame.put(x + i, y + j, color)));
}

export function drawMuted(frame: Frame, x: number, y: number, color: number) {
  MUTED.forEach((row, j) => [...row].forEach((char, i) => char !== "." && frame.put(x + i, y + j, char === "r" ? 18 : color)));
}

/** Which facts of a summary stand on each line, in `width`: a fact is never broken. */
export function factLines(facts: Summary["facts"], width: number): number[][] {
  const lines: number[][] = [];
  const between = measure(FONTS.tiny, " ~ ");
  let used = 0;
  facts.forEach((fact, i) => {
    const w = measure(FONTS.tiny, plain(fact.text));
    const line = lines.at(-1);
    if (line && used + between + w <= width) {
      line.push(i);
      used += between + w;
    } else {
      lines.push([i]);
      used = w;
    }
  });
  return lines;
}

const valueRoom = (part: Summary) => (part.value ? measure(FONTS.tiny, plain(part.value)) + 8 : 0);
const factGap = (part: Summary) => pitch(FONTS.tiny, plain(part.facts.map((fact) => fact.text).join("")), 8);

/**
 * `kept` holds, by the line the words come before, the most room the words before each line
 * have taken while the step is open: what is said there and then goes keeps its room, so the
 * lines after it do not jump back and forth. Words at the end are kept under "".
 * Not by the line before: when a block of words and its line go, the words after them would
 * then take the room the block kept.
 * With `sideways`, a row of suits stays one line, wider than `width`, to be scrolled sideways.
 */
export function lay(step: Step, width: number, line: number, kept?: Map<string, number>, sideways = false): { placed: Placed[]; height: number } {
  const placed: Placed[] = [];
  let y = HEAD + ((line - LINE) >> 1);
  let said = 0;
  const keep = (before: string) => {
    if (!kept) return;
    const room = Math.max(kept.get(before) ?? 0, said);
    kept.set(before, room);
    y += room - said;
    said = 0;
  };
  step.rows.forEach((row, index) => {
    const parts = Array.isArray(row) ? row : [row];
    // A gap counts with the words: were it to keep their room as well, the line after it would keep it a second time.
    const words = parts.every((part) => part.kind === "note" || part.kind === "gap");
    // A line that is not a control (a wait, a summary only read) is known by its kind.
    if (!words) keep(parts.find(isControl)?.id ?? parts[0]!.kind);
    if (parts.every((part) => part.kind === "suit")) {
      // Each line of the grid is a row of its own to the keys, so Up and Down move between them.
      const across = sideways ? parts.length : Math.max(1, Math.floor(width / CELL_W));
      parts.forEach((part, i) => placed.push({ part, row: index + Math.floor(i / across) / 100, x: (i % across) * CELL_W, y: y + Math.floor(i / across) * CELL_H, w: CELL_W, h: CELL_H, lines: [] }));
      y += Math.ceil(parts.length / across) * CELL_H;
      return;
    }
    let x = 0;
    let tall = 0;
    parts.forEach((part, i) => {
      let lines: string[] = [];
      let h = line;
      if (part.kind === "gap") h = 8;
      else if (part.kind === "field") h = line + 10;
      else if (part.kind === "action") h = line + 8;
      else if (part.kind === "summary") h = Math.max(line, (factLines(part.facts, width - INDENT - valueRoom(part)).length - 1) * factGap(part) + LINE);
      else if (part.kind === "note" || part.kind === "wait") {
        const text = plain(part.text);
        lines = wrap(FONTS.tiny, text, width - INDENT);
        h = rise(FONTS.tiny, text) + lines.length * pitch(FONTS.tiny, text, 8) + (part.kind === "wait" ? 16 : 3);
      }
      let w = width - x;
      if (parts.length > 1) {
        const next = parts[i + 1];
        const after = (from: number) => parts.slice(from).reduce((sum, one) => sum + natural(one) + 8, -8);
        w = natural(part);
        if (part.kind === "press" && part.right) x = width - after(i);
        else if (next?.kind === "press" && next.right) w = width - after(i + 1) - 4 - x;
      }
      placed.push({ part, row: index, x, y, w, h, lines });
      x += w + 8;
      tall = Math.max(tall, h);
    });
    y += tall;
    if (words) said += tall;
  });
  keep("");
  return { placed, height: y };
}

/** Where the focus goes from one control: along its row, round the whole step, or to the nearest thing in the row above or below. */
export function move(placed: Placed[], from: Placed, way: Move): Placed | undefined {
  const controls = placed.filter((spot) => isControl(spot.part));
  const at = controls.indexOf(from);
  if (way === "next" || way === "previous") return controls[(at + (way === "next" ? 1 : -1) + controls.length) % controls.length];
  if (way === "left" || way === "right") {
    const beside = controls[at + (way === "right" ? 1 : -1)];
    return beside?.row === from.row ? beside : undefined;
  }
  const rows = [...new Set(controls.map((spot) => spot.row))];
  const row = rows[(rows.indexOf(from.row) + (way === "down" ? 1 : -1) + rows.length) % rows.length];
  return controls.filter((spot) => spot.row === row).reduce((a, b) => (Math.abs(b.x - from.x) < Math.abs(a.x - from.x) ? b : a));
}

/**
 * Where the top of a step stands, between `ceiling` and `bottom`, and how far it is scrolled.
 * `held` is where the step stood last frame and how far the line in focus has moved down in it
 * since: the step moves, or else scrolls, so that the line stays where it was.
 */
export function view(height: number, wish: number, ceiling: number, bottom: number, scroll: number, held?: { top: number; by: number }) {
  const top = Math.max(ceiling, Math.min(held ? held.top - held.by : wish, bottom - height));
  const most = Math.max(0, height - (bottom - top));
  return { top, scroll: Math.max(0, Math.min(most, scroll + (held ? top - held.top + held.by : 0))) };
}

/**
 * Whatever panel is open. A panel is a stack of steps, each a function that says what the
 * step holds right now; it is asked again every frame, so a panel only keeps its own state.
 * Every control is a real but invisible HTML control laid over its drawing, so the focus on
 * screen is the browser's own, and passwords, phone keyboards and screen readers work.
 */
export class Ui {
  /**
   * Each open step, with the room its words keep: laid out whole, with its rows alone, and with its foot alone. Laid out
   * whole, the words at the end of the rows come before the foot's first line, so they and the foot's own words share a room.
   */
  private steps: { build: () => Step; focus: string; wholeKept: Map<string, number>; kept: Map<string, number>; footKept: Map<string, number> }[] = [];
  private step: Step = { title: "", rows: [] };
  private parts = new Map<string, Control>();
  private controls = new Map<string, HTMLInputElement | HTMLButtonElement>();
  /** What was typed in the fields of steps that are not on screen, until the panel closes. */
  private kept = new Map<string, string>();
  private placed: Placed[] = [];
  /** Where the step on screen was last drawn: its top, and where each of its controls stood in it. */
  private held: { step: object; left: number; bottom: number; top: number; at: Map<string, number> } | null = null;
  private wanted = "";
  /** The divers of the step, where they were last laid over the sea. */
  private world: Placed[] = [];
  /** The control that had the focus when the step's chat was opened, to have it back when the chat closes. */
  private chatFrom = "";
  /** The step's name, which goes back, and the code, which copies it. */
  private leave = document.createElement("button");
  private copier = document.createElement("button");
  /** The form is the box a long step scrolls in; this gives it the step's height. */
  private sizer = document.createElement("div");
  /** The control the pointer gave the focus to, which is not scrolled to: it is under the pointer already. */
  private pointed: Element | null = null;
  /** The control the pointer last moved off, taking its focus with it: the next key that moves gives it back. */
  private parked: HTMLElement | null = null;
  /** The control that had the focus when the step was last drawn. */
  private seen = "";
  /** The control last pressed. */
  private pressing = "";
  /** The step waits for work given to `wait`. */
  private waiting = false;
  private grips = new Map<string, Grip>();
  /** A slider held down by the pointer: where and at what level, and whether it has been dragged since. */
  private gripped: { id: string; x: number; level: number; label: boolean; dragged: boolean } | null = null;
  /** The browser's own pointer handling of a range input is ignored: the pointer is read here, from the drawing. */
  private pointing = false;
  private scale = 1;

  /** `takeKeys` hands the keys back to the game when the panel closes. */
  constructor(
    private form: HTMLFormElement,
    private takeKeys: () => void,
  ) {
    Object.assign(this.leave, { type: "button", tabIndex: -1 });
    Object.assign(this.copier, { type: "button", tabIndex: -1 });
    // While the pointer is over nothing the form itself holds the focus: nothing is lit, and the keys still come here.
    form.tabIndex = -1;
    // The step's name and code stand above the box that scrolls.
    this.leave.style.position = this.copier.style.position = "fixed";
    this.sizer.className = "sizer";
    // A press on the form between its lines would take the focus from the line that has it.
    form.addEventListener("mousedown", (event) => event.target === form && event.preventDefault());
    this.leave.addEventListener("click", () => {
      this.retreat(true);
      this.sync();
      if (this.step.sure) return void this.leave.focus({ preventScroll: true });
      // The focus goes to the step it leads back to, not to the name of that step.
      if (document.activeElement !== this.leave) return;
      this.leave.blur();
      this.sync();
    });
    this.leave.addEventListener("blur", () => this.step.sure?.());
    this.copier.addEventListener("click", () => {
      this.copier.focus({ preventScroll: true });
      this.step.code?.copy();
      this.sync();
    });
    for (const control of [this.leave, this.copier]) this.hover(control);
    form.append(this.sizer, this.leave, this.copier);
    form.addEventListener("keydown", (event) => this.key(event));
    // A mouse wheel only turns up and down, so on a step that only a sideways row overflows it scrolls that row.
    form.addEventListener(
      "wheel",
      (event) => {
        if (form.scrollHeight > form.clientHeight || form.scrollWidth <= form.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
        form.scrollLeft += event.deltaY;
        event.preventDefault();
      },
      { passive: false },
    );
    // A browser presses a button as Space comes up; only Enter presses (owner, 2026-11-21).
    form.addEventListener("keyup", (event) => spaceOnControl(event) && event.preventDefault());
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.act((event.submitter as HTMLElement | null)?.dataset.id ?? "");
    });
  }

  get open(): boolean {
    return this.steps.length > 0;
  }

  get top(): (() => Step) | undefined {
    return this.steps.at(-1)?.build;
  }

  holds(build: () => Step): boolean {
    return this.steps.some((step) => step.build === build);
  }

  go(build: () => Step, focus = "") {
    const top = this.steps.at(-1);
    if (top) top.focus = (document.activeElement as HTMLElement | null)?.dataset.id ?? "";
    this.steps.push({ build, focus: "", wholeKept: new Map(), kept: new Map(), footKept: new Map() });
    this.wanted = focus;
    this.unpark();
    this.sync();
  }

  /** The player asks to go one step back. */
  private retreat(head = false) {
    if (this.step.back) this.step.back(head);
    else this.back();
  }

  back() {
    this.steps.pop();
    const top = this.steps.at(-1);
    if (!top) return this.close();
    this.wanted = top.focus;
    this.unpark();
    this.sync();
  }

  close() {
    this.steps = [];
    this.kept.clear();
    this.sync();
    this.takeKeys();
  }

  focus(id: string) {
    this.wanted = id;
  }

  /** Give the focus to the step's name, as when it asks "Sure?". */
  focusBack() {
    this.leave.focus({ preventScroll: true });
  }

  value(id: string): string {
    return this.controls.get(id)?.value ?? this.kept.get(id) ?? "";
  }

  focused(id: string): boolean {
    const control = this.controls.get(id);
    return !!control && control === document.activeElement;
  }

  clear(id: string) {
    this.kept.delete(id);
    const field = this.controls.get(id);
    if (field) field.value = "";
  }

  /**
   * Presses wait until `work` says whether it went well. Meanwhile the focus may be elsewhere (a phone's keyboard opens
   * only for a field focused during a press); if it went badly, the focus comes back to the line that was pressed.
   */
  async wait(work: Promise<boolean>): Promise<boolean> {
    this.waiting = true;
    const done = await work.catch(() => false);
    this.waiting = false;
    if (!done) {
      this.wanted = this.pressing;
      this.sync();
    }
    return done;
  }

  private get busy(): boolean {
    return !!this.step.busy || this.waiting;
  }

  private act(id: string) {
    const part = this.parts.get(id);
    if (!part || !pressed(part) || this.busy) return;
    this.pressing = id;
    if ("press" in part) part.press?.();
    this.sync();
  }

  /** Ask the step what it holds now, and make the controls on the page match. */
  private sync() {
    const top = this.steps.at(-1);
    this.form.hidden = !top;
    this.step = top?.build() ?? { title: "", rows: [] };
    const parts = [...(this.step.world ?? []), ...(this.step.chat ? [this.step.chat] : []), ...[...this.step.rows, ...(this.step.foot ?? [])].flat()].filter(isControl);
    this.parts = new Map(parts.map((part) => [part.id, part]));
    this.copier.hidden = !this.step.code;
    this.leave.ariaLabel = this.step.sure ? t().packs.sure : this.step.exit ? this.step.title : t().page.back;
    this.copier.ariaLabel = t().page.copyLink(this.step.code?.text ?? "");
    for (const [id, control] of this.controls) {
      const part = this.parts.get(id);
      if (part && kindOf(part) === control.dataset.kind) continue;
      if (control.dataset.kind === "field" && top) this.kept.set(id, control.value);
      control.remove();
      this.controls.delete(id);
    }
    let before: Element = this.copier;
    for (const part of parts) {
      const control = this.controls.get(part.id) ?? this.make(part);
      control.ariaLabel = part.kind === "diver" || part.kind === "suit" ? part.says : part.kind === "summary" ? (part.says ?? "") : part.kind === "press" || part.kind === "action" ? (part.says ?? part.label) : part.label;
      if (part.kind === "slider") {
        const at = String(Math.round(part.value * (part.steps ?? STEPS)));
        if (control.value !== at) control.value = at;
      }
      if (part.kind === "field" && control instanceof HTMLInputElement) control.autocomplete = part.autocomplete as AutoFill;
      // The controls stand in the page in reading order. One that is already in place is left alone: moving it would cost it the focus.
      if (control.previousElementSibling !== before) before.after(control);
      before = control;
    }
    const wanted = this.controls.get(this.wanted);
    this.wanted = "";
    const active = document.activeElement;
    // A step that opens with no focus asked for does not start typing in its chat.
    const first = parts.find((part) => part !== this.step.chat);
    // What is marked `data-keeps-focus` (developer mode's menu) keeps the focus it is given: taken back, its lists would close as they open.
    const kept = active instanceof HTMLElement && active.closest("[data-keeps-focus]");
    if (wanted) wanted.focus({ preventScroll: true });
    else if (top && !this.waiting && !kept && active !== this.form && active?.parentElement !== this.form) this.controls.get(first?.id ?? "")?.focus({ preventScroll: true });
  }

  private make(part: Control) {
    const id = part.id;
    const kind = kindOf(part);
    const control = document.createElement(kind === "press" || kind === "submit" ? "button" : "input");
    control.dataset.id = id;
    control.dataset.kind = kind;
    if (control instanceof HTMLButtonElement) {
      control.type = kind === "submit" ? "submit" : "button";
      // A tap does not give a button the focus on every phone; the mark should follow the finger.
      control.addEventListener("click", () => {
        control.focus({ preventScroll: true });
        if (kind === "press") this.act(id);
      });
    } else if (part.kind === "press") {
      Object.assign(control, { type: "file", accept: ".json,application/json", multiple: !!part.multiple });
      control.addEventListener("change", () => {
        const files = [...(control.files ?? [])];
        control.value = ""; // so that the same file can be chosen again once it is mended
        const now = this.parts.get(id);
        this.pressing = id;
        if (files.length && now?.kind === "press") now.file?.(files);
        this.sync();
      });
    } else if (part.kind === "slider") {
      // Counted in whole steps: a fractional step such as 1/6 is never met exactly, and the browser calls the value invalid.
      Object.assign(control, { type: "range", min: "0", max: String(part.steps ?? STEPS), step: "1" });
      control.addEventListener("input", () => {
        if (!this.pointing) this.level(id, Number(control.value));
      });
      control.addEventListener("keydown", () => (this.pointing = false));
      control.addEventListener("pointerdown", (event) => this.grab(control, id, event));
      control.addEventListener("pointermove", (event) => this.drag(control, id, event));
      control.addEventListener("pointerup", (event) => this.drop(control, id, event));
      control.addEventListener("pointercancel", () => (this.gripped = null));
    } else if (part.kind === "field") {
      Object.assign(control, { type: part.password ? "password" : "text", maxLength: part.max, autocapitalize: "off", spellcheck: false });
      control.value = this.kept.get(id) ?? part.start ?? "";
      this.kept.delete(id);
    }
    // A field takes the focus only when it is clicked (or reached by the keys): typing must be asked for (owner, after play).
    if (kind !== "field") this.hover(control);
    control.addEventListener("blur", () => {
      const now = this.parts.get(id);
      if (now?.kind === "press") now.left?.();
    });
    this.controls.set(id, control);
    return control;
  }

  private key(event: KeyboardEvent) {
    // While a keyboard is still composing a letter (as for Japanese or Chinese), its keys are its own.
    if (event.isComposing) return;
    const chat = this.step.chat && this.controls.get(this.step.chat.id);
    const active = document.activeElement as HTMLElement | null;
    if (chat && active === chat) return this.chatKey(event);
    if (spaceOnControl(event)) return event.preventDefault();
    // Starting to type, with no field in focus, opens the chat. Not Space, which does nothing outside a field.
    // An input method (as for Chinese) composes only into a field that has the focus before the key: for it Tab and "/"
    // open the chat with nothing typed, and so does a key the input method has already taken ("Process"), which is lost.
    // Tab is the key that opens it in a dive too (owner, 2026-11-21); Shift+Tab and the arrows still move through the step.
    const bare = !event.ctrlKey && !event.metaKey && !event.altKey && active?.dataset.kind !== "field";
    const opens = (event.key === "Tab" && !event.shiftKey) || event.key === "/" || event.key === "Process";
    if (chat && bare && (opens || (event.key.length === 1 && event.key !== " "))) {
      if (opens) event.preventDefault();
      this.chatFrom = active?.dataset.id ?? "";
      // The focus moves before the letter is typed, so the letter goes into the chat.
      chat.focus({ preventScroll: true });
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // A key that is held down acts once: the second Escape of a pair must be meant.
      if (event.repeat) return;
      return this.step.escape ? this.step.escape() : this.retreat();
    }
    if (active === this.form && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(steering(event))) {
      event.preventDefault();
      if (this.parked?.parentElement === this.form) this.parked.focus({ preventScroll: true });
      else {
        this.unpark();
        this.sync();
      }
      return;
    }
    const head = [this.leave, this.copier].indexOf(document.activeElement as HTMLButtonElement);
    if (head >= 0) return this.headKey(event, head === 1);
    const spots = [...this.world, ...this.placed];
    const here = spots.find((spot) => isControl(spot.part) && this.controls.get(spot.part.id) === document.activeElement);
    if (!here) return;
    const key = here.part.kind === "field" ? event.key : steering(event);
    const go = (way: Move) => {
      event.preventDefault();
      const to = move(spots, here, way)?.part;
      if (to && isControl(to)) this.controls.get(to.id)?.focus({ preventScroll: true });
    };
    if (event.key === "Tab") go(event.shiftKey ? "previous" : "next");
    else if (key === "ArrowUp") go("up");
    else if (key === "ArrowDown") go("down");
    else if (here.part.kind === "press" && here.part.shift && (key === "ArrowLeft" || key === "ArrowRight")) {
      event.preventDefault();
      if (!this.busy) here.part.shift(key === "ArrowLeft" ? -1 : 1);
      this.sync();
    }
    else if (isControl(here.part) && pressed(here.part) && key === "ArrowLeft") {
      if (move(spots, here, "left")) go("left");
      else {
        event.preventDefault();
        this.retreat();
      }
    }
    else if (isControl(here.part) && pressed(here.part) && key === "ArrowRight") go("right");
    else if (here.part.kind === "field" && event.key === "Enter") {
      // Enter in a field goes on to the next field, or after the last one presses what follows.
      event.preventDefault();
      const after = this.placed.slice(this.placed.indexOf(here) + 1).map((spot) => spot.part).filter(isControl);
      const next = after[0]?.kind === "field" ? after[0] : after.find((part) => part.kind === "press");
      const control = next && this.controls.get(next.id);
      if (next?.kind === "field") control?.focus({ preventScroll: true });
      else control?.click();
    }
  }

  private chatKey(event: KeyboardEvent) {
    const chat = this.step.chat!;
    if (event.key === "Enter") {
      event.preventDefault();
      if (chat.enter?.() !== false) this.closeChat();
    } else if (event.key === "Escape" || event.key === "Tab") {
      // Escape takes what was typed back; Tab keeps it for later, as in a dive.
      event.preventDefault();
      if (event.key === "Escape") this.clear(chat.id);
      this.closeChat();
    }
  }

  /** Open the step's chat, as though the player had started to type with `from` in focus. */
  openChat(from: string) {
    this.chatFrom = from;
    this.wanted = this.step.chat?.id ?? "";
  }

  private closeChat() {
    const back = this.controls.get(this.chatFrom);
    this.chatFrom = "";
    // With nothing to go back to, the step's first thing takes the focus, as when it opens.
    if (back) back.focus({ preventScroll: true });
    else (document.activeElement as HTMLElement | null)?.blur();
    this.sync();
  }

  /** Enter needs no handling here: the name and the code are buttons. */
  private headKey(event: KeyboardEvent, code: boolean) {
    const controls = this.placed.map((spot) => spot.part).filter(isControl);
    const over = this.world[0]?.part;
    const key = steering(event);
    const to =
      key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey) ? this.controls.get(controls[0]?.id ?? "")
      : key === "ArrowUp" && over && isControl(over) ? this.controls.get(over.id)
      : key === "ArrowUp" || event.key === "Tab" ? this.controls.get(controls.at(-1)?.id ?? "")
      : key === "ArrowRight" && !code && this.step.code ? this.copier
      : key === "ArrowLeft" && code ? this.leave
      : undefined;
    if (to) {
      event.preventDefault();
      to.focus({ preventScroll: true });
    } else if (key === "ArrowLeft" && !code) {
      event.preventDefault();
      this.retreat(true);
    }
  }

  /** `scale` is how many screen pixels a pixel of the frame takes. */
  draw(frame: Frame, scene: Scene, scale: number, time: number, dive: boolean) {
    scene.hush = null;
    scene.shade = null;
    scene.chosen = null;
    this.scale = scale;
    // Nothing in a glance can be pressed, so no panel is drawn.
    if (!this.open || scene.glance) return;
    this.sync();
    const { tiny } = FONTS;
    const { width: W, height: H } = frame;
    const wide = W >= 300;
    const docked = scene.lobby;
    const left = docked ? (wide ? 14 : 10) : wide ? (scene.crew ? 184 : 170) : 10;
    const width = W - left - (docked ? left : wide ? 8 : 10);
    const bottom = H - (dive ? 28 : 8);
    const step = this.steps.at(-1)!;
    const under = dive ? scene.hudBottom + 8 : 0;
    const wish = docked ? H : wide ? Math.max(dive ? 50 : scene.base - 4, under) : Math.max(scene.base + 38, under);
    const ceiling = Math.max(8, Math.min(docked ? scene.floor + 10 : wish, bottom - ROOM));
    // A line is tall enough for a fingertip (40 screen pixels), unless smaller lines spare the step from scrolling.
    const whole = { ...this.step, rows: [...this.step.rows, ...(this.step.foot ?? [])] };
    let line = Math.max(LINE, Math.ceil(40 / scale));
    let laid = lay(whole, width, line, step.wholeKept, docked);
    const small = laid.height > bottom - ceiling ? lay(whole, width, LINE, step.wholeKept, docked) : null;
    if (small && small.height <= bottom - ceiling) [laid, line] = [small, LINE];
    // A step that still has to scroll keeps its foot at the bottom, unless that would leave the rows above it too little room.
    let foot: Placed[] = [];
    let footHeight = 0;
    if (this.step.foot?.length && laid.height > bottom - ceiling) {
      const under = lay({ title: "", rows: this.step.foot }, width, line, step.footKept);
      if (bottom - ceiling - INSET - (under.height - HEAD) >= 2 * line) {
        laid = lay(this.step, width, line, step.kept, docked);
        foot = under.placed.map((spot) => ({ ...spot, row: spot.row + this.step.rows.length }));
        footHeight = under.height - HEAD;
      }
    }
    // While a step is open the line in focus stays where it is when the step changes, so that what the pointer is
    // over does not move away from it: the step moves within its room, or else scrolls. With no line in focus nothing
    // is held, or a step that grew and shrank again would stay where the growing pushed it.
    const held = this.held?.step === step && this.held.left === left && this.held.bottom === bottom ? this.held : null;
    const active = document.activeElement;
    const id = (active as HTMLElement | null)?.dataset.id ?? "";
    const focused = laid.placed.find((spot) => isControl(spot.part) && spot.part.id === id);
    const was = held?.at.get(id);
    const keep = held && focused && was !== undefined ? { top: held.top, by: focused.y - was } : undefined;
    const where = view(laid.height + footHeight, wish, ceiling, bottom, held ? this.form.scrollTop / scale : 0, keep);
    const top = where.top;
    let scroll = where.scroll;
    const across = Math.max(width, ...laid.placed.map((spot) => spot.x + spot.w));
    /** The rows too wide for the step, which alone scroll sideways. */
    const slid = new Set(laid.placed.filter((spot) => spot.x + spot.w > width).map((spot) => spot.row));
    let side = held ? Math.max(0, Math.min(across - width, this.form.scrollLeft / scale)) : 0;
    const shown = Math.min(laid.height + footHeight, bottom - top);
    /** Where the rows that scroll end, and the foot begins. */
    const fold = top + shown - footHeight;
    // A line given the focus by the keys is brought into view; one the pointer gave it to is in view already.
    if (focused && (id !== this.seen || !held)) {
      if (active !== this.pointed) {
        scroll = Math.max(focused.y + focused.h - (fold - top), Math.min(scroll, focused.y - INSET));
        side = Math.max(focused.x + focused.w - width, Math.min(side, focused.x));
      }
      this.pointed = null;
    }
    this.seen = id;
    this.held = { step, left, bottom, top, at: new Map(laid.placed.flatMap((spot) => (isControl(spot.part) ? [[spot.part.id, spot.y]] : []))) };
    this.placed = [...laid.placed, ...foot];
    if (!wide || docked) scene.hush = [top - 12, top + shown + 8];

    // The form is laid over the rows of the step and scrolls them: the wheel, a finger and a screen reader move it.
    const from = wide && !docked ? left - 12 : 0;
    Object.assign(this.form.style, { left: `${from * scale}px`, top: `${(top + INSET) * scale}px`, width: `${(W - from) * scale}px`, height: `${(fold - top - INSET) * scale}px` });
    this.sizer.style.height = `${(laid.height - INSET) * scale}px`;
    // A row too wide for the step makes the form as much wider, so a finger, a trackpad and Shift with the wheel move it sideways.
    this.sizer.style.width = across > width ? `${(W - from + across - width) * scale}px` : "";
    this.form.style.overflowX = across > width ? "auto" : "";
    if (scroll !== this.form.scrollTop / scale) this.form.scrollTop = scroll * scale;
    if (side !== this.form.scrollLeft / scale) this.form.scrollLeft = side * scale;
    const shift = Math.round(scroll);
    const sideShift = Math.round(side);

    scene.shade = { left: wide && !docked ? left - 12 : -99, top: top - 10, bottom: docked ? H + 99 : top + shown + 10 };

    const say = (text: string, x: number, y: number, color: number) => {
      const end = drawText(frame, tiny, text, x, y, color);
      if (y + 6 >= frame.clipTop && y < frame.clipBottom) scene.cover(x, end, y, y + 6);
      return end;
    };
    const cover = (control: HTMLElement, x: number, y: number, w: number, h: number) =>
      Object.assign(control.style, { left: `${x * scale}px`, top: `${y * scale}px`, width: `${w * scale}px`, height: `${h * scale}px` });
    const blink = Math.floor(time * 2.5) % 2 === 0;
    const waitingOn = this.busy && this.parts.has(this.pressing) ? this.pressing : null;
    const dots = (x: number, y: number) => {
      frame.emit = 150;
      for (let i = 0; i < Math.floor(time * 4) % 4; i++) frame.put(x + 2 + i * 3, y + 4, 15);
      frame.emit = 0;
    };

    const back = this.leave === document.activeElement;
    const head = this.step.sure ? 18 : back ? 16 : 6;
    frame.emit = back && !this.step.sure ? 70 : 0;
    if (this.step.exit) EXIT.forEach((row, j) => [...row].forEach((char, i) => char === "#" && frame.put(left + i, top + 1 + j, head)));
    else say("‹", left + 1, top + 1, head);
    const indent = this.step.exit ? 10 : INDENT;
    const named = say(plain(this.step.sure ? t().packs.sure : this.step.title), left + indent, top + 1, head);
    cover(this.leave, left - 3, top - 3, named - left + 5, 13);
    if (this.step.code) {
      const copying = this.copier === document.activeElement;
      const code = this.step.code.copied ? plain(t().rooms.copied) : this.step.code.text;
      const from = this.step.exit ? left + width - measure(tiny, code) : named + 3;
      frame.emit = copying ? 70 : 0;
      const end = say(code, from, top + 1, copying ? 16 : 7);
      cover(this.copier, from - 1, top - 3, end - from + 3, 13);
    }
    frame.emit = 0;

    // The divers are drawn by the scene; their controls are fixed over them, and the one in focus is marked there.
    this.world = (this.step.world ?? []).flatMap((part) => {
      const at = scene.places.get(part.name);
      return at ? [{ part, row: -1, x: at.x - left, y: at.y, w: at.w, h: at.h, lines: [] }] : [];
    });
    for (const spot of this.world) {
      const control = isControl(spot.part) ? this.controls.get(spot.part.id) : undefined;
      if (!control || spot.part.kind !== "diver") continue;
      control.style.position = "fixed";
      cover(control, spot.x + left, spot.y, spot.w, spot.h);
      if (control === document.activeElement) scene.chosen = spot.part.name;
    }

    // Closed, the chat lets the pointer through to the divers under it.
    const chat = this.step.chat && this.controls.get(this.step.chat.id);
    if (chat) {
      const box = chat === document.activeElement ? scene.speaking : null;
      chat.style.position = "fixed";
      chat.style.pointerEvents = box ? "" : "none";
      cover(chat, box?.x ?? 0, box?.y ?? 0, box?.w ?? 1, box?.h ?? 1);
    }

    const spots = [...laid.placed.map((spot) => ({ ...spot, py: top + spot.y - shift, pinned: false })), ...foot.map((spot) => ({ ...spot, py: fold + spot.y - HEAD, pinned: true }))];
    for (const { part, row, x, y, w, h, lines, py, pinned } of spots) {
      const sideways = !pinned && slid.has(row);
      frame.clipTop = pinned ? fold : top + INSET;
      frame.clipBottom = pinned ? bottom : fold;
      frame.clipLeft = sideways ? left : 0;
      frame.clipRight = sideways ? left + width : Infinity;
      // The controls of the rows scroll with the form; those of a foot that stays are fixed where they are drawn.
      const place = (control: HTMLElement, x: number, w: number) => {
        control.style.position = pinned ? "fixed" : "";
        if (pinned) cover(control, x, py, w, h);
        else cover(control, x + sideShift - from, y - INSET, w, h);
      };
      const px = left + x - (sideways ? sideShift : 0);
      const tx = px + INDENT;
      const ty = py + ((h - 5) >> 1);
      const control = isControl(part) ? this.controls.get(part.id) : undefined;
      const on = control !== undefined && (waitingOn ? isControl(part) && part.id === waitingOn : control === document.activeElement);
      const mark = (at: number) => on && drawMark(frame, px + 1, at);
      const lit = (text: string, color: number) => {
        frame.emit = on ? 70 : 0;
        const end = say(text, tx, ty, on ? 16 : color);
        frame.emit = 0;
        return end;
      };
      if (part.kind === "press") {
        const value = plain(part.value ?? "");
        const room = value ? measure(tiny, value) + (part.on === undefined ? 0 : 5) + 8 : 0;
        let label = plain(part.label);
        while (label.length > 1 && measure(tiny, label) > w - INDENT - room) label = label.slice(0, -1);
        mark(ty);
        const end = part.danger ? say(label, tx, ty, 18) : lit(label, part.quiet ? 6 : 7);
        if (on && waitingOn) dots(end, ty);
        if (value) {
          const end = px + w;
          const from = end - measure(tiny, value);
          const pale = part.on !== false && !part.quiet;
          frame.emit = on && pale ? 70 : 0;
          say(value, from, ty, pale ? (on ? 16 : 7) : 6);
          if (part.on !== undefined) {
            frame.emit = on && part.on ? 150 : 0;
            for (let j = 0; j < 6; j++) frame.put(from - 5 + (j & 1), ty + 1 + (j >> 1), part.on ? (on ? 15 : 6) : 4);
          }
          frame.emit = 0;
        }
        place(control!, px, w);
      } else if (part.kind === "field") {
        const value = plain(control!.value);
        const caret = (control as HTMLInputElement).selectionStart ?? value.length;
        const selected = selection(control!);
        const typed = py + h - 11;
        const room = w - INDENT;
        let at = tx;
        mark(typed);
        say(part.label, tx, py + 2, on ? 7 : 6);
        if (part.dots) {
          const dots = Math.min(value.length, Math.floor(room / 4));
          if (selected) for (let i = selected[0]; i < Math.min(selected[1], dots); i++) for (let j = -1; j <= 5; j++) for (let k = -1; k < 3; k++) frame.put(tx + i * 4 + k, typed + j, 5);
          for (let i = 0; i < dots; i++) for (let j = 0; j < 4; j++) frame.put(tx + i * 4 + (j & 1), typed + 2 + (j >> 1), 7);
          at += Math.min(caret, dots) * 4;
        } else {
          // Of typing too long for the line, the end is shown: the part being typed.
          let cut = 0;
          while (measure(tiny, value.slice(cut)) > room - 2) cut++;
          const shown = value.slice(cut);
          if (selected) drawSelection(frame, tiny, shown, [shown], selected[0] - cut, selected[1] - cut, tx, typed, 0);
          say(shown, tx, typed, 7);
          if (caret > cut) at += measure(tiny, value.slice(cut, caret)) + 1;
        }
        frame.emit = on ? 120 : 0;
        for (let i = tx; i < px + w; i++) frame.put(i, typed + 7, on ? 15 : 4);
        frame.emit = 200;
        if (on && blink && !selected) for (let j = -1; j < 6; j++) frame.put(at, typed + j, 16);
        frame.emit = 0;
        place(control!, px, w);
      } else if (part.kind === "slider") {
        const steps = part.steps ?? STEPS;
        const chosen = Math.round(part.value * steps);
        // The control takes the whole row, so the label is pressed and hovered too.
        place(control!, px, w);
        mark(ty);
        lit(part.label, 7);
        if (part.colors) {
          const track = px + w - part.colors.length * 9 + 2;
          part.colors.forEach((color, i) => {
            const x = track + i * 9;
            for (let j = 0; j < 25; j++) frame.put(x + (j % 5), ty + Math.floor(j / 5), color);
            if (i !== chosen) return;
            frame.emit = on ? 150 : 0;
            for (let k = -2; k < 7; k++) for (const j of [-2, 6]) frame.put(x + k, ty + j, on ? 15 : 7), frame.put(x + j, ty + k, on ? 15 : 7);
            frame.emit = 0;
          });
          const first = track - 2 - px;
          this.grips.set(part.id, { label: first, pitch: 9, first, lift: 0, end: first + part.colors.length * 9 });
          continue;
        }
        const text = plain(part.text ?? "");
        if (scene.touch) {
          // On a touch screen a level is a counter: a tap on the minus or the plus moves it one step.
          const value = text || `${Math.round((chosen / steps) * 100)}%`;
          const zone = Math.max(10, Math.ceil(40 / scale));
          const room = Math.max(measure(tiny, value), measure(tiny, "100%")) + 4;
          const more = px + w - zone;
          const less = more - room - zone;
          const sign = (rows: string[], x: number, live: boolean) => {
            const at = x + ((zone - 5) >> 1);
            frame.emit = on && live ? 150 : 0;
            rows.forEach((row, j) => [...row].forEach((char, i) => char === "#" && frame.put(at + i, ty + j, !live ? 4 : on ? 15 : 6)));
            frame.emit = 0;
            if (ty + 5 >= frame.clipTop && ty < frame.clipBottom) scene.cover(at, at + 5, ty, ty + 5);
          };
          sign(MINUS, less, chosen > 0);
          sign(PLUS, more, chosen < steps);
          frame.emit = on ? 70 : 0;
          say(value, less + zone + ((room - measure(tiny, value)) >> 1), ty, on ? 16 : 7);
          frame.emit = 0;
          this.grips.set(part.id, { label: less - px, pitch: 3, less: less + zone - px, more: more - px });
          continue;
        }
        let end = px + w;
        if (text) {
          frame.emit = on ? 70 : 0;
          say(text, end - measure(tiny, text), ty, on ? 16 : 7);
          frame.emit = 0;
          end -= measure(tiny, text) + 5;
        }
        const track = end - steps * 3;
        const tall = h > LINE ? 5 : 3;
        for (let i = 0; i < steps; i++) {
          const full = i < chosen;
          frame.emit = on && full ? 150 : 0;
          for (let j = 0; j < tall * 2; j++) frame.put(track + i * 3 + (j & 1), py + ((h - tall) >> 1) + (j >> 1), full ? (on ? 15 : 6) : 4);
        }
        frame.emit = 0;
        // A press just before the first pip empties the track.
        this.grips.set(part.id, { label: track - 3 - px, pitch: 3, first: track - px, lift: 1, end: end - px });
      } else if (part.kind === "summary") {
        const value = plain(part.value ?? "");
        const lines = factLines(part.facts, w - INDENT - valueRoom(part));
        // Lines are 5 tall.
        const gap = factGap(part);
        const first = py + ((h - (lines.length - 1) * gap - 5) >> 1);
        const middle = first + (((lines.length - 1) * gap) >> 1);
        mark(first);
        lines.forEach((line, j) => {
          let x = tx;
          line.forEach((i, k) => {
            if (k) x = say(" ~ ", x, first + j * gap, 6);
            const fact = part.facts[i]!;
            frame.emit = fact.hot || on ? 70 : 0;
            x = say(plain(fact.text), x, first + j * gap, fact.hot ? 15 : on ? 16 : 7);
            frame.emit = 0;
          });
        });
        if (value) say(value, px + w - measure(tiny, value), middle, on ? 16 : 6);
        if (control) place(control, px, w);
      } else if (part.kind === "action") {
        const { medium } = FONTS;
        const label = plain(part.label);
        const icon = part.icon ? part.icon.rows[0]!.length + 4 : 0;
        const wide = icon + measure(medium, label);
        const x = px + ((w - wide) >> 1);
        const y = py + ((h - medium.height) >> 1);
        if (on) drawMark(frame, x - 8, y + 1);
        if (part.icon) frame.sprite(part.icon.rows, x, y, part.icon.glow);
        frame.emit = on ? 90 : part.dim ? 0 : 40;
        const end = drawText(frame, medium, label, x + icon, y, part.dim ? (on ? 7 : 5) : on ? 16 : 15);
        frame.emit = 0;
        if (on && waitingOn) dots(end, y + medium.height - 5);
        if (y + medium.height >= frame.clipTop && y < frame.clipBottom) scene.cover(x, end, y, y + medium.height);
        place(control!, x - 10, wide + 20);
      } else if (part.kind === "suit") {
        // A silhouette lightens a shade in focus, as it cannot glow.
        const rows = part.dark ? part.rows.map((row) => row.replace(/[^.]/g, on ? "4" : "3")) : part.rows;
        const feet = py + h - 6;
        const sx = tx + ((w - INDENT - rows[0]!.length) >> 1);
        mark(feet - 14);
        frame.emit = on && !part.dark ? 40 : 0;
        frame.sprite(rows, sx, feet - rows.length);
        frame.emit = on ? 150 : 0;
        if (part.worn) for (let i = 4; i < 15; i++) frame.put(sx + i, feet + 2, on ? 15 : 6);
        frame.emit = 0;
        if (feet >= frame.clipTop && feet - rows.length < frame.clipBottom) scene.cover(sx, sx + rows[0]!.length, feet - rows.length, feet + 2);
        place(control!, px, w);
      } else if (part.kind === "note" || part.kind === "wait") {
        const text = plain(part.text);
        const gap = pitch(tiny, text, 8);
        const first = py + 1 + rise(tiny, text);
        lines.forEach((line, i) => say(line, tx, first + i * gap, part.kind === "wait" ? 7 : part.bad ? 18 : part.kind === "note" && part.warm ? 15 : 6));
        if (part.kind === "note") continue;
        // Past 10 pieces a pip stands for a tenth of the work.
        const pips = first - 1 + lines.length * gap + 5;
        const count = Math.min(part.of, 10);
        const done = Math.floor((part.done * count) / part.of);
        for (let i = 0; i < count; i++) {
          const color = i < done ? 10 : i === done && blink ? 9 : 4;
          frame.emit = color === 4 ? 0 : 150;
          for (let j = 0; j < 12; j++) frame.put(tx + i * 6 + (j & 3), pips + (j >> 2), color);
        }
        frame.emit = 0;
        say(t().packs.progress(Math.min(part.of, part.done + 1), part.of), tx + count * 6 + 4, pips - 1, 6);
      }
    }
    frame.clipLeft = 0;
    frame.clipRight = Infinity;
    if (laid.height > fold - top) {
      const room = fold - top - INSET;
      const thumb = Math.max(4, Math.round((room * room) / (laid.height - INSET)));
      const at = top + INSET + Math.round(((room - thumb) * scroll) / (laid.height - (fold - top)));
      for (let y = top + INSET; y < fold; y++) frame.put(left + width + 3, y, y >= at && y < at + thumb ? 6 : 4);
    }
    if (across > width) {
      // The bar that shows how far a row is scrolled sideways lies under it, and scrolls away with it.
      frame.clipTop = top + INSET;
      frame.clipBottom = fold;
      const y = top - shift + Math.max(...laid.placed.filter((spot) => slid.has(spot.row)).map((spot) => spot.y + spot.h)) - 1;
      const thumb = Math.max(4, Math.round((width * width) / across));
      const at = left + Math.round(((width - thumb) * side) / (across - width));
      for (let x = left; x < left + width; x++) frame.put(x, y, x >= at && x < at + thumb ? 6 : 4);
    }
    frame.clipTop = 0;
    frame.clipBottom = Infinity;
  }

  private level(id: string, to: number) {
    const part = this.parts.get(id);
    if (part?.kind !== "slider") return;
    const steps = part.steps ?? STEPS;
    const level = Math.max(0, Math.min(steps, to));
    if (level !== Math.round(part.value * steps)) part.set(level / steps);
  }

  /** Where the pointer is along a slider's row, in pixels of the frame. */
  private along(control: HTMLElement, event: PointerEvent) {
    return (event.clientX - control.getBoundingClientRect().left) / this.scale;
  }

  /** A press on the track sets the level at once; anywhere else waits to see whether it is a click or a drag. */
  private grab(control: HTMLElement, id: string, event: PointerEvent) {
    const grip = this.grips.get(id);
    const part = this.parts.get(id);
    if (!grip || part?.kind !== "slider" || event.button !== 0) return;
    this.pointing = true;
    control.focus({ preventScroll: true });
    control.setPointerCapture(event.pointerId);
    const x = this.along(control, event);
    // A counter waits for the finger to be lifted, which it may not be if the step is scrolled instead.
    if (!("first" in grip && x >= grip.label && x < grip.end)) {
      this.gripped = { id, x, level: Math.round(part.value * (part.steps ?? STEPS)), label: x < grip.label, dragged: false };
      return;
    }
    const pip = Math.floor((x - grip.first) / grip.pitch);
    this.level(id, pip + grip.lift);
    // `part.value` stays old until the step is built again. Measured from the middle of the pressed pip, a drag follows the pointer.
    this.gripped = { id, x: grip.first + (pip + 0.5) * grip.pitch, level: pip + grip.lift, label: false, dragged: false };
  }

  private drag(control: HTMLElement, id: string, event: PointerEvent) {
    const grip = this.grips.get(id);
    const gripped = this.gripped;
    if (!grip || gripped?.id !== id) return;
    const by = Math.round((this.along(control, event) - gripped.x) / grip.pitch);
    if (!by && !gripped.dragged) return;
    gripped.dragged = true;
    this.level(id, gripped.level + by);
  }

  /**
   * A click on the label sets the lowest level (owner, 2026-11-20), or on a choice of colours goes on to the next, round
   * to the first (owner, 2026-11-21); one on a counter's minus or plus moves it a step.
   */
  private drop(control: HTMLElement, id: string, event: PointerEvent) {
    const grip = this.grips.get(id);
    const gripped = this.gripped;
    this.gripped = null;
    if (!grip || gripped?.id !== id || gripped.dragged) return;
    const x = this.along(control, event);
    const colors = (this.parts.get(id) as Slider | undefined)?.colors;
    if (gripped.label) this.level(id, colors ? (gripped.level + 1) % colors.length : 0);
    else if ("less" in grip && x < grip.less) this.level(id, gripped.level - 1);
    else if ("less" in grip && x >= grip.more) this.level(id, gripped.level + 1);
  }

  /**
   * A pointer that only rests over a control does not take the focus back from the keys. One that moves off the control
   * it lit takes the focus away, so that nothing looks pressable where a click does nothing (owner, 2026-11-21).
   * An open chat keeps the focus until another control is clicked: losing it closes the chat (owner, 2026-11-21).
   */
  private hover(control: HTMLElement) {
    control.addEventListener("pointermove", (event) => {
      if (!(event.pointerType === "mouse" && (event.movementX || event.movementY) && document.activeElement !== control)) return;
      if (this.step.chat && document.activeElement === this.controls.get(this.step.chat.id)) return;
      this.pointed = control;
      control.focus({ preventScroll: true });
    });
    control.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "mouse" || document.activeElement !== control) return;
      this.parked = control;
      this.form.focus({ preventScroll: true });
    });
  }

  /** Let the next sync give the focus as it does when a step opens. */
  private unpark() {
    if (document.activeElement === this.form) this.form.blur();
  }
}
