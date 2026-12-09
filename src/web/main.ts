import { CHAT_MAX, MAX_PLAYERS } from "../shared/room";
import { MAX_ANSWER_LENGTH, TIERS, type Config, type DailyStanding } from "../shared/types";
import { showDevMenu } from "./devmenu";
import { connect, glancing, inDiscord, instanceId, openLink, present, siteAddress, useSite, type Presence } from "./discord";
import { t } from "./language";
import { Sound } from "./sound";
import { createGame, keepCard, leave, lostDive, pressEnter, start, startDaily, tick, type Chosen, type Kind, type Phase } from "./state";
import { AccountPanel } from "./pixel/account";
import { AdminPanel } from "./pixel/admin";
import { CustomPanel } from "./pixel/choice";
import { drawable } from "./pixel/other";
import { formatMeters } from "./depth";
import { Ending, FADE_SECONDS, type Log } from "./pixel/ending";
import { Display, Frame, visible, type Light } from "./pixel/frame";
import { Glitch, strength } from "./pixel/glitch";
import { MultiplayerPanel } from "./pixel/multiplayer";
import { PacksPanel } from "./pixel/packs";
import { Scene, type Menu } from "./pixel/scene";
import { drawDropHint } from "./pixel/drop";
import { drawAdmin, drawCog, drawUpdate, overIcon } from "./pixel/icons";
import { settingsStep } from "./pixel/settings";
import { caret, selection, steering, Ui, type Part, type Step } from "./pixel/ui";
import { Wardrobe, recordOf } from "./pixel/wardrobe";

const REPO = "https://github.com/seriaati/hadal";
/** How often an open page asks whether a newer version of the game is out, in milliseconds. */
const VERSION_EVERY = 5 * 60 * 1000;
const ARROWS: Record<string, "up" | "down" | "left" | "right"> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

// The whole game is drawn on canvas. A hidden text field takes the typing, so phones get a keyboard.
const stage = document.querySelector<HTMLElement>(".stage")!;
const canvas = document.querySelector<HTMLCanvasElement>(".pixels")!;
const input = document.querySelector<HTMLInputElement>(".keys")!;
// Whatever panel is open: `Ui` fills it with the controls of the step on screen.
const form = document.querySelector<HTMLFormElement>(".panel")!;
input.maxLength = MAX_ANSWER_LENGTH;
// In a dive what the player says has a line of its own, opened by Tab: letters type the answer, and "/" may be in one.
const talk = document.querySelector<HTMLInputElement>(".talk")!;
talk.maxLength = CHAT_MAX;
const talking = () => document.activeElement === talk;
// A phone has no Tab: a button opens it, and closes it again.
const talkButton = document.querySelector<HTMLButtonElement>(".talk-button")!;
talkButton.addEventListener("click", () => (talking() ? takeKeys() : talk.focus()));
// Screen readers are told what the others say; the game only draws it.
const said = document.querySelector<HTMLElement>(".said")!;
const game = createGame();
const scene = new Scene();
scene.touch = matchMedia("(pointer: coarse)").matches;
const frame = new Frame();
const display = new Display(canvas, document.querySelector<HTMLCanvasElement>(".glow")!);
const sound = new Sound();
const glitch = new Glitch();
const ui = new Ui(form, () => takeKeys());
const settings = () => settingsStep(sound, display, () => ui.go(credits));
const account: AccountPanel = new AccountPanel(ui, () => void packs.load());
const packs = new PacksPanel(ui, account, sound, (pack) => void dive("descend", { builtIn: [], own: [pack] }));
const wardrobe = new Wardrobe(ui, account);
const multiplayer = new MultiplayerPanel(ui, account, sound, wardrobe);
const admin = new AdminPanel(ui);
multiplayer.announce = (words) => {
  said.append(Object.assign(document.createElement("p"), { textContent: words }));
  while (said.childElementCount > 20) said.firstElementChild!.remove();
};
// Wait for the account so the signed-in name can be filled in.
const linked = new URLSearchParams(location.search).get("room");
if (linked) {
  history.replaceState(null, "", location.pathname);
  void account.loaded.finally(() => multiplayer.joinByLink(linked));
}
// The website is back from Discord's sign-in page.
const fromDiscord = new URLSearchParams(location.search).get("discord");
if (fromDiscord) {
  history.replaceState(null, "", location.pathname);
  void account.loaded.finally(() => account.landed(fromDiscord));
}
let ending: Ending | null = null;
const closeEnding = () => {
  // A dive that unlocked suits shows them after its lamps. Not at once, in case Enter was pressed during the ascent.
  const now = performance.now() / 1000;
  if (ending && done && now - doneAt > 1 && ending.unveil(now)) return sound.chime(TIERS.gem);
  return multiplayer.ending ? multiplayer.closeEnding() : pressEnter(game);
};
let shown = game;
// A phone opens its keyboard for whatever field has the focus, so there the field takes it only in a dive.
const takeKeys = () => {
  if (!scene.touch || (!ending && (multiplayer.diving || game.phase !== "title"))) input.focus();
};
takeKeys();
// The panel stays until the prompts have come, so the title does not show in between. Says whether the dive began.
const dive = (kind: Kind, packs?: Chosen) => {
  input.focus();
  return ui.wait(start(game, packs, kind)).then((started) => {
    if (started) ui.close();
    return started;
  });
};
const custom = new CustomPanel(ui, account, (packs, kind) => dive(kind, packs));
/**
 * Whether this instance offers the daily dive, and how the player stands with today's. Asked for before the panel opens
 * (at the start and after every dive), so its note does not change length on the screen; and again as it opens, for a new day.
 */
let offersDaily = false;
/** Whether this instance has a Discord app, whose /share posts the result of the player's daily dive. */
let hasDiscord = false;
let daily: DailyStanding | null = null;
const loadDaily = () => {
  if (!offersDaily) return;
  void fetch("/api/daily")
    .then((res) => (res.ok ? (res.json() as Promise<DailyStanding>) : null))
    .then((standing) => (daily = standing), () => {});
};
const diveDaily = () => {
  input.focus();
  void ui.wait(startDaily(game)).then((started) => started && ui.close());
};
const dailyNote = () => {
  if (!daily?.dived) return t().single.dailyHow;
  return daily.depth === null ? t().single.dailyLeft : t().single.dailyDived(formatMeters(daily.depth));
};
const openSingle = () => {
  loadDaily();
  ui.go(single);
};
const single = (): Step => ({
  title: t().title.single,
  rows: [
    ...(offersDaily
      ? [
          { kind: "press", id: "mode:daily", label: t().single.daily(daily?.number ?? null), press: diveDaily } satisfies Part,
          { kind: "note", text: dailyNote() } satisfies Part,
        ]
      : []),
    { kind: "press", id: "mode:descend", label: t().single.descend, press: () => void dive("descend") },
    { kind: "note", text: t().single.descendHow },
    { kind: "press", id: "mode:swarm", label: t().single.swarm, press: () => void dive("swarm") },
    { kind: "note", text: t().single.swarmHow },
    { kind: "press", id: "mode:chaos", label: t().single.chaos, press: () => void dive("chaos") },
    { kind: "note", text: t().single.chaosHow },
    { kind: "note", text: t().horror, bad: true },
    { kind: "press", id: "mode:custom", label: t().single.custom, press: () => custom.show() },
    { kind: "note", text: t().single.customHow },
  ],
});
const credits = (): Step => ({
  title: t().settings.credits,
  rows: [
    { kind: "note", text: t().about.madeBy },
    { kind: "note", text: t().about.creatures },
    { kind: "press", id: "source", label: t().about.link, says: t().about.source, press: () => openLink(REPO) },
    { kind: "press", id: "terms", label: t().about.terms, press: () => openLink(`${siteAddress()}/terms`) },
    { kind: "press", id: "privacy", label: t().about.privacy, press: () => openLink(`${siteAddress()}/privacy`) },
  ],
});
/** The version the page was loaded with, and whether a newer one is out: a running game is never reloaded unasked. */
let version = "";
let newer = false;
const menuItems = () => {
  const words = t().title;
  return [words.single, words.multiplayer, words.packs, words.suits, account.account ? words.account : words.signIn];
};
const menu: Menu = { items: menuItems(), choice: 0 };
/** Whether the pointer chose the menu's line, and which line it took away when it moved off: Up or Down gives it back. */
let menuPointed = false;
let menuParked = 0;
const choose = (line: number) => {
  if (line === 0) openSingle();
  else if (line === 1) multiplayer.show();
  else if (line === 2) packs.show();
  else if (line === 3) wardrobe.show();
  else account.show();
};
/** Only at the title, where reloading loses no dive. */
const offersUpdate = () => newer && shown.phase === "title" && !ui.open;
/** Not in a room, whose panel it would cover. */
const offersAdmin = () => !!account.account?.admin && shown.phase === "title" && !multiplayer.lobby;
const updateSlot = () => (offersAdmin() ? 2 : 1);
const leaveDive = () => {
  if (multiplayer.diving) multiplayer.leaveDive();
  else leave(game);
  ui.close();
  input.value = "";
};
/** Ending the dive for everyone asks "Sure?": the second press in a row does it. */
let endAsked = false;
const endDive = () => {
  endAsked = !endAsked;
  if (endAsked) return;
  multiplayer.endDive();
  ui.close();
};
const leaving = (): Step => ({
  title: t().leaving.title,
  escape: leaveDive,
  rows: [
    { kind: "press", id: "stay", label: t().leaving.stay, press: () => ui.back() },
    { kind: "press", id: "settings", label: t().settings.title, press: () => ui.go(settings) },
    ...(multiplayer.ends
      ? [{ kind: "press" as const, id: "end", label: endAsked ? t().packs.sure : t().leaving.end, danger: endAsked, press: endDive, left: () => (endAsked = false) }]
      : []),
    { kind: "press", id: "leave", label: t().leaving.leave, press: leaveDive },
  ],
});
const openMenu = () => {
  if (shown.phase === "title") ui.go(settings);
  else if (shown.phase === "drop" || shown.phase === "ask" || shown.phase === "verdict") ui.go(leaving);
};
if (process.env.NODE_ENV !== "production") Object.assign(window, { hadal: { game, scene, frame, display, sound, glitch, ui, account, admin, packs, custom, multiplayer, wardrobe, room: multiplayer.client } });

const config = () => fetch("/api/config", { cache: "no-store" }).then((res) => res.json() as Promise<Config>);
void config().then((config) => {
  version = config.version;
  offersDaily = config.daily;
  hasDiscord = !!config.discord;
  loadDaily();
  account.discordSignIn = config.discordSignIn;
  useSite(config.site);
  if (inDiscord && config.discord) {
    connect(config.discord);
    const signedIn = config.discordSignIn ? account.throughDiscord() : undefined;
    // "Join" on someone in the channel opens the game in their instance: if its room is open, show its join screen,
    // once the name to fill in is known.
    const open = fetch(`/api/channel/${encodeURIComponent(instanceId)}`).then((res) => res.ok && (res.json() as Promise<{ open: boolean }>).then((body) => body.open));
    void Promise.all([open, account.loaded, signedIn]).then(([open]) => {
      if (open && game.phase === "title" && !ui.open) multiplayer.show();
    }, () => {});
  }
  if (config.devMode) showDevMenu(stage, { game, scene, frame, multiplayer, wardrobe, takeKeys });
});
/** What Discord shows the player doing: in a room, its divers make the party. */
const presence = (): Presence => {
  const words = t();
  const view = multiplayer.client.view;
  const party = view ? { id: view.code, size: [view.players.filter((player) => !player.ghost).length, MAX_PLAYERS] as [number, number] } : undefined;
  if (view && multiplayer.diving) return { details: words.rooms.modes[view.settings.mode][0], state: formatMeters(shown.depth), party };
  if (view) return { details: words.presence.room, party };
  if (game.phase === "title") return { details: words.presence.surface };
  const mode = game.daily ? words.single.daily(game.daily.number) : game.swarm ? words.single.swarm : game.chaos ? words.single.chaos : words.single.descend;
  return { details: mode, state: formatMeters(game.depth) };
};
const checkVersion = () => {
  if (version && !newer && document.visibilityState === "visible") void config().then((config) => (newer = config.version !== version), () => {});
};
setInterval(checkVersion, VERSION_EVERY);
document.addEventListener("visibilitychange", checkVersion);

const onKey = (event: KeyboardEvent) => {
  // While a keyboard is still composing a letter (as for Japanese or Chinese), Enter picks the letter; it sends nothing.
  if (event.isComposing) return;
  const key = steering(event);
  const way = ARROWS[key];
  if (ending && done && way) {
    event.preventDefault();
    ending.move(way, frame);
    return;
  }
  // An open panel has the focus and its own keys; these come here while it waits for a dive to begin, and are not for the title.
  if (ui.open) return;
  if (event.key === "Tab" && multiplayer.talking) {
    event.preventDefault();
    talk.focus();
    return;
  }
  if (shown.phase === "title" && (key === "ArrowUp" || key === "ArrowDown")) {
    menuPointed = false;
    if (menu.choice < 0) menu.choice = menuParked;
    else menu.choice = (menu.choice + (key === "ArrowUp" ? -1 : 1) + menu.items.length) % menu.items.length;
  }
  if (event.key !== "Enter" && event.key !== "Escape") return;
  event.preventDefault();
  if (ending) return event.repeat || (event.key === "Enter" && ending.enter()) ? undefined : closeEnding();
  if (event.key === "Escape") return event.repeat ? undefined : openMenu();
  if (multiplayer.diving) {
    if (multiplayer.answer(input.value)) input.value = "";
    return;
  }
  if (game.phase === "title") return menu.choice >= 0 ? choose(menu.choice) : undefined;
  if (game.phase === "ask") game.input = input.value; // include keys typed since the last frame
  pressEnter(game);
  if (game.phase === "ask") input.value = game.input; // an answer that was sent leaves the field empty
};
const keepFocus = (event: MouseEvent) => {
  // The controls of an open panel take the focus themselves.
  if (form.contains(event.target as Node)) return;
  if (event.target !== input) event.preventDefault();
  if (!ui.open && !talking()) takeKeys();
};
// Enter sends what is said, unless it must wait out the last; Escape takes it back, and Tab goes back to the answer with it kept.
talk.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key !== "Enter" && event.key !== "Escape" && event.key !== "Tab") return;
  event.preventDefault();
  const text = talk.value.trim();
  if (event.key === "Enter" && text && !multiplayer.talk(text)) return;
  if (event.key !== "Tab") talk.value = "";
  takeKeys();
});
// The cog and the title menu are drawn, not page controls, so the pointer is tested against them here.
let hovered: "cog" | "admin" | "update" | null = null;
const framePoint = (event: MouseEvent) => {
  const at = canvas.getBoundingClientRect();
  return { x: (event.clientX - at.left) / display.scale, y: (event.clientY - at.top) / display.scale };
};
const onPointer = (event: PointerEvent) => {
  const { x, y } = framePoint(event);
  if (ending && done) {
    const spot = ending.at(x, y);
    canvas.style.cursor = spot ? "pointer" : "";
    // As in ui.ts: a pointer that only rests over a lamp does not take the focus back from the keys.
    if (event.type === "pointermove" && !(event.pointerType === "mouse" && (event.movementX || event.movementY))) return;
    if (spot) ending.choose(spot);
    if (event.type !== "pointermove" && spot === "back") closeEnding();
    else if (event.type !== "pointermove" && spot && spot !== "share") ending.enter();
    return;
  }
  const cog = overIcon(frame, x, y, 0);
  const update = offersUpdate() && overIcon(frame, x, y, updateSlot());
  const key = offersAdmin() && overIcon(frame, x, y, 1);
  // Only a mouse rests over an icon: a finger lifted off it leaves it unlit.
  hovered = event.pointerType !== "mouse" ? null : cog ? "cog" : key ? "admin" : update ? "update" : null;
  const line = shown.phase === "title" && !ui.open && menu.items[scene.menuAt(x, y)] ? scene.menuAt(x, y) : -1;
  const named = ui.open ? undefined : multiplayer.pickable(scene.nameAt(x, y));
  canvas.style.cursor = cog || update || key || line >= 0 || named ? "pointer" : "";
  if (event.type === "pointermove") {
    // Moving the pointer over a line of the menu chooses it, and moving off takes the choice away, as with a control of a panel.
    if (!(event.pointerType === "mouse" && (event.movementX || event.movementY))) return;
    if (line >= 0) {
      menu.choice = line;
      menuPointed = true;
    } else if (menuPointed && shown.phase === "title" && !ui.open) {
      menuParked = menu.choice;
      menu.choice = -1;
      menuPointed = false;
    }
  } else if (update) location.reload();
  else if (key) {
    if (admin.showing) ui.back();
    else admin.show();
  }
  else if (cog) {
    if (ui.top === settings || ui.top === leaving) ui.back();
    else openMenu();
  }
  // A click on nothing does nothing (owner, 2026-11-21): the controls of a panel are page elements, and take their own clicks.
  else if (ui.open) return;
  else if (named) multiplayer.pick(named);
  else if (line >= 0) choose(line);
  // A tap anywhere does what Enter does after a verdict: a phone's keyboard may be closed.
  else if (!multiplayer.diving && game.phase === "verdict" && event.pointerType !== "mouse") pressEnter(game);
};
/** dragover comes several times a second while a file is held still; a drag that ends outside the page sends no dragleave in some browsers. */
const FILE_OVER_MS = 1000;
/** When a file was last held over the game, in milliseconds. Not 0 for "none": the first second of the page would count as held. */
let fileOver = -Infinity;
/** At the title only: a drop in a dive or a room would carry the player off into the packs. */
const takesDrop = () => shown.phase === "title" && !multiplayer.lobby && !ending;
const holdsFile = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");
// Every drop is stopped, even one not taken: the browser would leave the game to show the file, or hand it to a
// hidden file control under the pointer.
addEventListener("dragover", (event: DragEvent) => {
  if (!holdsFile(event)) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = takesDrop() ? "copy" : "none";
  fileOver = performance.now();
});
addEventListener("dragleave", (event: DragEvent) => {
  if (!event.relatedTarget) fileOver = -Infinity;
});
addEventListener("drop", (event: DragEvent) => {
  if (!holdsFile(event)) return;
  event.preventDefault();
  fileOver = -Infinity;
  const files = [...event.dataTransfer!.files];
  if (files.length && takesDrop()) void packs.drop(files);
});
input.addEventListener("keydown", onKey);
addEventListener("mousedown", keepFocus);
/**
 * A finger presses the game as it lifts, on the click that follows, where a mouse presses as it goes down. Pressed as it
 * touched, the game could open a panel under the finger, and the browser sends that click to whatever control is there.
 * It also lets the page share only once the finger lifts.
 */
let finger = false;
canvas.addEventListener("pointerdown", (event) => {
  finger = event.pointerType !== "mouse";
  if (!finger) onPointer(event);
});
canvas.addEventListener("pointermove", onPointer);
canvas.addEventListener("pointerleave", () => (hovered = null));
canvas.addEventListener("click", (event) => {
  if (finger) onPointer(event);
  const { x, y } = framePoint(event);
  if (ending && done && ending.at(x, y) === "share") ending.enter();
});

let ended: Log | null = null;
let done = false;
/** In seconds. */
let doneAt = 0;
let last = performance.now();
let phase: Phase = "title";
let yours = false;
requestAnimationFrame(function loop(now) {
  requestAnimationFrame(loop);
  const elapsed = (now - last) / 1000;
  const dt = Math.min(0.05, elapsed);
  last = now;
  // The words of a turn that has ended are not kept for the next.
  if (yours && !multiplayer.yours) input.value = "";
  yours = multiplayer.yours;
  if (game.phase === "ask") game.input = input.value;
  else if (yours) multiplayer.type(input.value);
  else if (!multiplayer.ahead) input.value = "";
  // A prompt in another script keeps its air until the font that draws it has arrived.
  const prompt = game.phase === "ask" && game.prompts[game.round];
  // The air runs on the clock, not on frames: a browser draws none for a tab out of sight, and the diver must not keep
  // their breath while the player looks the answer up elsewhere.
  if (!prompt || drawable(prompt.text)) tick(game, elapsed);
  const log = multiplayer.ending?.log ?? (game.phase === "ascent" || game.phase === "lost" || game.phase === "done" ? game : null);
  if (log !== ended) {
    ended = log;
    // The suits a dive unlocks are the player's as it ends, and shown on its end screen.
    const fresh = log ? wardrobe.earn(recordOf(log, multiplayer.ending?.you)) : [];
    ending = log && new Ending(log, multiplayer.ending?.follow, fresh, wardrobe);
    if (ending && hasDiscord) ending.keep = keepCard;
    if (log) ui.close(); // the settings, if the dive ended while they were open
  }
  const up = multiplayer.ending ? multiplayer.surfaced : game.phase === "done";
  if (up !== done) {
    done = up;
    doneAt = now / 1000;
  }
  // The game stands in the part of the page that can be seen: a phone's keyboard hides the rest, and may have scrolled it.
  const seen = visible();
  Object.assign(stage.style, { width: `${seen.width}px`, height: `${seen.height}px`, transform: `translate(${seen.left}px, ${seen.top}px)` });
  display.fit(frame);
  menu.items = menuItems();
  input.ariaLabel = t().page.answer;
  talk.ariaLabel = t().rooms.say;
  // The player's own turn closes what they were saying, kept for later: every key is for the answer while their air runs.
  if (talking() && !multiplayer.talking) takeKeys();
  if (!multiplayer.diving) talk.value = "";
  form.ariaLabel = t().page.menu;
  menu.note = account.trouble();
  multiplayer.update();
  shown = multiplayer.game(now / 1000) ?? game;
  if (inDiscord) present(presence());
  // The diver whose turn it is sees their own typing at once, not as it comes back from the server.
  if (multiplayer.yours) shown.input = input.value;
  scene.crew = multiplayer.crew();
  scene.suit = wardrobe.worn;
  scene.lobby = multiplayer.lobby;
  scene.glance = glancing();
  scene.chat = multiplayer.chat();
  scene.draft = multiplayer.draft(talking() ? talk.value : null);
  scene.selection = selection(document.activeElement);
  scene.caret = caret(document.activeElement);
  scene.turn = multiplayer.turn(input.value);
  scene.talkButton = scene.touch && multiplayer.talking ? (talking() ? "open" : "closed") : null;
  talkButton.ariaLabel = t().rooms.sayIt;
  let lights: Light[] = [];
  const closing = done ? ending : null;
  // Once the end screen has faded in it hides the sea, which need not be drawn.
  if (!done || now / 1000 - doneAt < FADE_SECONDS) {
    // A glance draws no panel, so the words a panel stands in place of are shown, except in a room, which has none.
    lights = scene.draw(frame, shown, menu, dt, now / 1000, ui.open && (!scene.glance || scene.lobby));
    // The screen of a lost chaos dive is dark already when its end screen comes.
    if (shown.phase === "done" && lostDive(shown)) {
      frame.clear();
      lights.length = 0;
    }
  }
  if (closing) closing.glance = scene.glance;
  if (closing) lights = closing.draw(frame, lights, now / 1000 - doneAt, now / 1000);
  // A chaos dive opens with a hard glitch.
  if (shown.phase === "drop" && phase !== "drop") glitch.cut(frame.height, scene.focus);
  // A dive may have used the player's keys: refresh so the menu can tell of any that failed.
  if (shown.phase === "title" && phase !== "title") {
    account.refresh();
    loadDaily();
    if (scene.touch) input.blur();
  }
  phase = shown.phase;
  const focus = closing ? closing.point : scene.focus;
  const faults = glitch.count;
  glitch.update(dt, strength(shown, scene.depth, scene.panic), frame.height, focus, shown);
  if (!closing && glitch.count > faults && Math.random() < 0.5) scene.ambient.jolt(frame.width, frame.height);
  glitch.apply(frame, closing ? closing.wordsFrom : scene.wordsFrom, closing ? closing.wordsTo : scene.wordsTo, now / 1000, focus, !closing);
  if (glitch.blackout) lights.length = 0;
  const icons = !closing && !scene.glance;
  if (icons) drawCog(frame, hovered === "cog");
  if (icons && offersAdmin()) drawAdmin(frame, hovered === "admin");
  if (icons && offersUpdate()) drawUpdate(frame, updateSlot(), hovered === "update");
  const box = closing ? null : scene.talkBox;
  talkButton.hidden = !box;
  if (box) {
    const s = display.scale;
    Object.assign(talkButton.style, { left: `${box.x * s}px`, top: `${box.y * s}px`, width: `${box.w * s}px`, height: `${box.h * s}px` });
  }
  ui.draw(frame, scene, display.scale, now / 1000, shown.phase !== "title");
  if (now - fileOver < FILE_OVER_MS && takesDrop()) drawDropHint(frame, t().packs.dropHint);
  display.pace(elapsed);
  display.present(frame, lights);
  sound.update(shown, scene, dt, glitch);
});
