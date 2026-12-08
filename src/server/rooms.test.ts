import { afterAll, expect, test } from "bun:test";
import { CHAT_EVERY, CHAT_MAX, DEFAULT_SETTINGS as SHARED_DEFAULTS, type ClientMessage, type RoomView, type ServerMessage } from "../shared/room";
import { SUITS } from "../shared/suits";
import type { Pack, Prompt } from "../shared/types";
import { accountIdOf, signUp } from "./accounts";
import { savePack } from "./custom";
import { addMarketPack, publishPack, unpublishPack } from "./market";
import { en } from "../shared/words/en";
import { migrate, sql } from "./db";
import { saveKey } from "./keys";
import { channelHasRoom, leave, lost, receive, usePrompts, type Member } from "./rooms";

type Fake = Member & { sent: ServerMessage[] };
const member = (accountId: string | null = null, browser: string = crypto.randomUUID()): Fake => {
  const sent: ServerMessage[] = [];
  return { accountId, browser, language: "en", sent, send: (message) => sent.push(message) };
};
const say = (from: Fake, message: ClientMessage) => receive(from, JSON.stringify(message));
/** The room as the member was last sent it. */
const seen = (who: Fake): RoomView => {
  const last = who.sent.at(-1)!;
  if (last.type !== "room") throw new Error(`last sent ${JSON.stringify(last)}`);
  return last.room;
};
const names = (who: Fake) => seen(who).players.map((player) => player.nickname);
/** A room with its host, and the guests named, already in it. */
const room = async (hostAccount: string | null = null, ...guests: string[]) => {
  const host = member(hostAccount);
  await say(host, { type: "create", nickname: "host", suit: 0 });
  const others = guests.map(() => member());
  for (const [i, guest] of others.entries()) await say(guest, { type: "join", code: seen(host).code, nickname: guests[i]!, suit: 1 });
  return { host, others, code: seen(host).code };
};

const inEnglish = (packs: Pack[]) => ({ en: packs, "zh-CN": [], "zh-TW": [] });
const ocean: Prompt = { id: "two", text: "Name an ocean", answers: [{ text: "Pacific", tier: "common" }, { text: "Indian", tier: "uncommon" }] };
const lake: Prompt = { id: "one", text: "Name a lake", answers: [{ text: "Baikal", tier: "common" }, { text: "Titicaca", tier: "uncommon" }] };
usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "lakes", name: "Lakes", prompts: [lake] }]));
const DEFAULT_SETTINGS = { ...SHARED_DEFAULTS, builtIn: ["seas", "lakes"] };

// The tests of the host's packs and keys need the database (`docker compose up -d db`). Their accounts are removed afterwards.
await migrate();
const made: string[] = [];
const account = async () => {
  const name = `test${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  made.push(name);
  const entry = await signUp(name, "correct horse");
  if ("error" in entry) throw new Error(entry.error);
  return (await accountIdOf(entry.token))!;
};
afterAll(async () => {
  await sql`delete from accounts where username in ${sql(made)}`;
  // The answers given in these rooms are counted like any others, under the test packs' ids.
  await sql`delete from answer_counts where split_part(prompt, '/', 1) in ('hu', 'lakes', 'seas', 'desserts')`;
  await sql`delete from swarm_counts where split_part(prompt, '/', 1) in ('hu', 'lakes', 'seas', 'desserts')`;
});

test("a new room plays the built-in packs of its host's language", async () => {
  usePrompts({ en: [{ id: "seas", name: "Seas", prompts: [ocean] }], "zh-CN": [{ id: "hu", name: "湖泊", prompts: [lake] }], "zh-TW": [] });
  const host = { ...member(), language: "zh-CN" as const };
  await say(host, { type: "create", nickname: "host", suit: 0 });
  expect(seen(host).settings.builtIn).toEqual(["hu"]);
  // Packs of another language may still be chosen.
  await say(host, { type: "settings", settings: { builtIn: ["hu", "seas"] } });
  expect(seen(host).settings.builtIn).toEqual(["hu", "seas"]);
  leave(host);
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "lakes", name: "Lakes", prompts: [lake] }]));
});

test("a host who changes language plays its built-in packs, unless the room plays some already, and so does their next room", async () => {
  usePrompts({ en: [{ id: "seas", name: "Seas", prompts: [ocean] }], "zh-CN": [], "zh-TW": [{ id: "hu", name: "湖泊", prompts: [lake] }] });
  const { host, others } = await room(null, "ben");
  await say(others[0]!, { type: "ready", ready: true });
  await say(host, { type: "language", language: "zh-TW" });
  expect(seen(host).settings.builtIn).toEqual(["hu"]);
  expect(seen(others[0]!).players[1]!.ready).toBe(false);
  await say(host, { type: "settings", settings: { builtIn: ["hu", "seas"] } });
  await say(host, { type: "language", language: "en" });
  expect(seen(host).settings.builtIn).toEqual(["hu", "seas"]);
  // A guest's language is theirs alone.
  await say(others[0]!, { type: "language", language: "zh-TW" });
  await say(host, { type: "settings", settings: { builtIn: ["seas"] } });
  await say(others[0]!, { type: "language", language: "en" });
  expect(seen(host).settings.builtIn).toEqual(["seas"]);
  await say(host, { type: "language", language: "zh-TW" });
  await say(host, { type: "leave" });
  leave(others[0]!);
  await say(host, { type: "create", nickname: "host", suit: 0 });
  expect(seen(host).settings.builtIn).toEqual(["hu"]);
  leave(host);
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "lakes", name: "Lakes", prompts: [lake] }]));
});

test("creating a room makes its host, with a code and the settings a room starts with", async () => {
  const host = member();
  await say(host, { type: "create", nickname: " Ana ", suit: 3 });
  const view = seen(host);
  expect(view.code).toMatch(/^[ACDEFGHJKLMNPRSTUWYZ]{5}$/);
  expect(view.players).toEqual([{ id: view.you, nickname: "ana", suit: 3, ready: false, host: true, muted: false, ghost: false, reading: false }]);
  expect(view.settings).toEqual(DEFAULT_SETTINGS);
});

test("a player joins with the code in any case, and everyone is sent the room", async () => {
  const { host, code } = await room();
  const guest = member();
  await say(guest, { type: "join", code: ` ${code.toLowerCase()} `, nickname: "ben", suit: 2 });
  expect(names(host)).toEqual(["host", "ben"]);
  expect(names(guest)).toEqual(["host", "ben"]);
  expect(seen(guest).you).not.toBe(seen(host).you);
  expect(seen(guest).players[1]).toMatchObject({ id: seen(guest).you, suit: 2, host: false });
});

test("joining is refused with the reason", async () => {
  const { code } = await room(null, "ben");
  const refused = async (message: ClientMessage) => {
    const guest = member();
    await say(guest, message);
    return guest.sent;
  };
  expect(await refused({ type: "join", code: "ZZZZZZ", nickname: "cal", suit: 0 })).toEqual([{ type: "refused", reason: "no-room" }]);
  expect(await refused({ type: "join", code, nickname: "BEN", suit: 0 })).toEqual([{ type: "refused", reason: "name-taken" }]);
  expect(await refused({ type: "join", code, nickname: "c al", suit: 0 })).toEqual([{ type: "refused", reason: "bad-name" }]);
  expect(await refused({ type: "join", code, nickname: "ben!", suit: 0 })).toEqual([{ type: "refused", reason: "bad-name" }]);
  expect(await refused({ type: "join", code, nickname: "a".repeat(17), suit: 0 })).toEqual([{ type: "refused", reason: "bad-name" }]);
  expect(await refused({ type: "join", code, nickname: "cal", suit: SUITS })).toEqual([{ type: "refused", reason: "bad-suit" }]);
  expect(await refused({ type: "create", nickname: "cal", suit: 1.5 })).toEqual([{ type: "refused", reason: "bad-suit" }]);
});

test("a name in a room may be in any script", async () => {
  const { host, code } = await room();
  for (const nickname of ["小明", "Ана", "Bo"]) await say(member(), { type: "join", code, nickname, suit: 0 });
  expect(names(host)).toEqual(["host", "小明", "ана", "bo"]);
});

test("a room holds six", async () => {
  const { host, code } = await room(null, "pal1", "pal2", "pal3", "pal4", "pal5");
  const seventh = member();
  await say(seventh, { type: "join", code, nickname: "pal6", suit: 0 });
  expect(seventh.sent).toEqual([{ type: "refused", reason: "full" }]);
  expect(names(host)).toHaveLength(6);
});

test("a full room takes up to ten ghosts besides its six divers", async () => {
  const { host, code } = await room(null, "pal1", "pal2", "pal3", "pal4", "pal5");
  for (let i = 0; i < 10; i++) {
    const ghost = member();
    await say(ghost, { type: "join", code, nickname: `ghost${i}`, suit: 0, ghost: true });
    expect(seen(ghost).players.find((player) => player.id === seen(ghost).you)).toMatchObject({ ghost: true, suit: 0 });
  }
  const last = member();
  await say(last, { type: "join", code, nickname: "ghost10", suit: 0, ghost: true });
  expect(last.sent).toEqual([{ type: "refused", reason: "ghosts-full" }]);
  expect(seen(host).players.filter((player) => player.ghost)).toHaveLength(10);
});

test("a connection is in one room at a time", async () => {
  const { others: [guest], code } = await room(null, "ben");
  const before = guest!.sent.length;
  await say(guest!, { type: "create", nickname: "ben", suit: 0 });
  await say(guest!, { type: "join", code, nickname: "ben2", suit: 0 });
  expect(guest!.sent).toHaveLength(before);
});

test("a guest says they are ready; the host has no ready to give", async () => {
  const { host, others: [guest] } = await room(null, "ben");
  await say(guest!, { type: "ready", ready: true });
  await say(host, { type: "ready", ready: true });
  expect(seen(host).players.map((player) => player.ready)).toEqual([false, true]);
  await say(guest!, { type: "ready", ready: false });
  expect(seen(host).players.map((player) => player.ready)).toEqual([false, false]);
});

test("a player joins in the suit they chose, even one another diver wears", async () => {
  const { host } = await room(null, "ben", "cal");
  expect(seen(host).players.map((player) => player.suit)).toEqual([0, 1, 1]);
  leave(host);
});

test("between dives a player puts on another suit", async () => {
  const { host, others } = await room(null, "ben");
  await say(others[0]!, { type: "suit", suit: 4 });
  expect(seen(host).players.map((player) => player.suit)).toEqual([0, 4]);
  await say(others[0]!, { type: "suit", suit: SUITS });
  expect(seen(host).players[1]!.suit).toBe(4);
  await say(others[0]!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  await say(others[0]!, { type: "suit", suit: 2 });
  expect(seen(host).players[1]!.suit).toBe(4);
  leave(host);
});

test("a player whose connection closes keeps their place, and takes it back from the same browser", async () => {
  const { host, others: [ben], code } = await room(null, "ben");
  const id = seen(ben!).you;
  lost(ben!);
  expect(names(host)).toEqual(["host", "ben"]);
  const stranger = member();
  await say(stranger, { type: "back", code, id, nickname: "ben", suit: 1, settings: {} });
  expect(stranger.sent.at(-1)).toEqual({ type: "refused", reason: "name-taken" });
  const again = member(null, ben!.browser);
  await say(again, { type: "back", code, id, nickname: "ben", suit: 1, settings: {} });
  expect(seen(again).you).toBe(id);
  expect(names(again)).toEqual(["host", "ben"]);
  // The old connection's place is the new one's: closing it again does nothing more.
  lost(ben!);
  await say(again, { type: "ready", ready: true });
  expect(seen(host).players[1]!.ready).toBe(true);
  leave(again);
  expect(names(host)).toEqual(["host"]);
  leave(host);
});

test("a player who closed the page joins again under their name and takes their place back, the crown with it", async () => {
  const { host, others: [ben], code } = await room(null, "ben");
  const id = seen(host).you;
  // While their old page is still connected, a second page of the same browser cannot take its place.
  const second = member(null, host.browser);
  await say(second, { type: "join", code, nickname: "host", suit: 0 });
  expect(second.sent.at(-1)).toEqual({ type: "refused", reason: "name-taken" });
  lost(host);
  const stranger = member();
  await say(stranger, { type: "join", code, nickname: "host", suit: 0 });
  expect(stranger.sent.at(-1)).toEqual({ type: "refused", reason: "name-taken" });
  const again = member(null, host.browser);
  await say(again, { type: "join", code, nickname: "host", suit: 0 });
  expect(seen(again).you).toBe(id);
  expect(seen(ben!).players).toMatchObject([{ nickname: "host", host: true }, { nickname: "ben", host: false }]);
  // The old connection's place is the new one's: closing it again does nothing more.
  lost(host);
  leave(again);
  expect(seen(ben!).players).toMatchObject([{ nickname: "ben", host: true }]);
  leave(ben!);
});

test("a ping is answered at once, in a room or out of one", async () => {
  const stranger = member();
  await say(stranger, { type: "ping" });
  expect(stranger.sent).toEqual([{ type: "pong" }]);
  const { host } = await room();
  await say(host, { type: "ping" });
  expect(host.sent.at(-1)).toEqual({ type: "pong" });
  leave(host);
});

test("a room the server no longer has is opened again under its code by the first player back", async () => {
  const code = "ACDEF";
  const ana = member();
  await say(ana, { type: "back", code, id: 3, nickname: "ana", suit: 2, settings: { mode: "longest" } });
  expect(seen(ana)).toMatchObject({ code, players: [{ nickname: "ana", suit: 2, host: true }], dive: null });
  expect(seen(ana).settings.mode).toBe("longest");
  const ben = member();
  await say(ben, { type: "back", code, id: 0, nickname: "ben", suit: 2, settings: {} });
  expect(names(ana)).toEqual(["ana", "ben"]);
  expect(seen(ana).settings.mode).toBe("longest");
  const odd = member();
  await say(odd, { type: "back", code: "AB0", id: 0, nickname: "cal", suit: 0, settings: {} });
  expect(odd.sent.at(-1)).toEqual({ type: "refused", reason: "no-room" });
  leave(ana);
  leave(ben);
});

test("what a player says goes to everyone in the room, tidied and short, at most once a second", async () => {
  const { host, others: [ben] } = await room(null, "ben");
  const [hostId, benId] = [seen(host).you, seen(ben!).you];
  await say(ben!, { type: "chat", text: "  so\n  close  " });
  expect(host.sent.at(-1)).toEqual({ type: "chat", id: benId, text: "so close" });
  expect(ben!.sent.at(-1)).toEqual({ type: "chat", id: benId, text: "so close" });
  const before = host.sent.length;
  await say(host, { type: "chat", text: "   " });
  await say(ben!, { type: "chat", text: "again" });
  expect(host.sent).toHaveLength(before);
  await say(host, { type: "chat", text: "x".repeat(CHAT_MAX + 20) });
  expect(ben!.sent.at(-1)).toEqual({ type: "chat", id: hostId, text: "x".repeat(CHAT_MAX) });
  leave(host);
  leave(ben!);
});

test("the host mutes another player, who cannot talk until unmuted or crowned", async () => {
  const { host, others: [ben] } = await room(null, "ben");
  const benId = seen(ben!).you;
  await say(ben!, { type: "mute", id: seen(host).you, muted: true });
  expect(seen(host).players.every((player) => !player.muted)).toBe(true);
  await say(host, { type: "mute", id: benId, muted: true });
  expect(seen(host).players.find((player) => player.id === benId)?.muted).toBe(true);
  await say(ben!, { type: "chat", text: "hello?" });
  expect(ben!.sent.at(-1)).toEqual({ type: "refused", reason: "muted" });
  await say(host, { type: "mute", id: benId, muted: false });
  await say(ben!, { type: "chat", text: "thanks" });
  expect(host.sent.at(-1)).toEqual({ type: "chat", id: benId, text: "thanks" });
  await say(host, { type: "mute", id: benId, muted: true });
  await say(host, { type: "host", id: benId });
  expect(seen(ben!).players.find((player) => player.id === benId)).toMatchObject({ host: true, muted: false, ghost: false });
  leave(host);
  leave(ben!);
});

test("in a dive what names an answer to the prompt that nobody has taken is refused, and the rest goes out", async () => {
  const { host, others: [ben] } = await room(null, "ben");
  await say(ben!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  const { dive, you: hostId } = seen(host);
  const [first, second] = dive!.prompt.text === ocean.text ? ["Pacific", "Indian"] : ["Baikal", "Titicaca"];
  const said = (who: Fake, text: string) => who.sent.some((message) => message.type === "chat" && message.text === text);
  await say(ben!, { type: "chat", text: "good luck" });
  expect(said(host, "good luck")).toBe(true);
  await Bun.sleep(CHAT_EVERY * 1000);
  await say(host, { type: "chat", text: `maybe the ${second!.toUpperCase()}?` });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "gives-answer" });
  expect(said(ben!, `maybe the ${second!.toUpperCase()}?`)).toBe(false);
  // Inside another word it names nothing.
  await say(host, { type: "chat", text: `${first!.toLowerCase()}ish` });
  expect(said(ben!, `${first!.toLowerCase()}ish`)).toBe(true);
  // Once an answer is taken it is no secret.
  const turner = dive!.turn === hostId ? host : ben!;
  await say(turner, { type: "answer", text: first! });
  await Bun.sleep(CHAT_EVERY * 1000);
  await say(host, { type: "chat", text: `nice, ${first}` });
  expect(said(ben!, `nice, ${first}`)).toBe(true);
  leave(host);
  leave(ben!);
});

test("only the host changes the settings, and a change takes back every ready", async () => {
  const { host, others: [guest] } = await room(null, "ben");
  await say(guest!, { type: "ready", ready: true });
  await say(guest!, { type: "settings", settings: { air: 20 } });
  expect(guest!.sent.at(-1)).toEqual({ type: "refused", reason: "not-host" });
  await say(host, { type: "settings", settings: { air: 20 } });
  expect(seen(guest!).settings).toEqual({ ...DEFAULT_SETTINGS, air: 20 });
  expect(seen(guest!).players[1]!.ready).toBe(false);
});

test("a new mode brings its own air unless the air is given too", async () => {
  const { host } = await room();
  await say(host, { type: "settings", settings: { mode: "longest" } });
  expect(seen(host).settings).toMatchObject({ mode: "longest", air: 15 });
  await say(host, { type: "settings", settings: { mode: "deepest", air: 45 } });
  expect(seen(host).settings).toMatchObject({ mode: "deepest", air: 45 });
});

test("a swarm brings more air in Chinese", async () => {
  const host = { ...member(), language: "zh-TW" as const };
  await say(host, { type: "create", nickname: "host", suit: 0 });
  await say(host, { type: "settings", settings: { mode: "swarm" } });
  expect(seen(host).settings.air).toBe(60);
  leave(host);
  const english = await room();
  await say(english.host, { type: "settings", settings: { mode: "swarm" } });
  expect(seen(english.host).settings.air).toBe(30);
  leave(english.host);
});

test("the host sets how easily new hearts are won, medium at first", async () => {
  const { host } = await room();
  expect(seen(host).settings.hearts).toBe("medium");
  await say(host, { type: "settings", settings: { hearts: "hard" } });
  expect(seen(host).settings.hearts).toBe("hard");
});

test("settings that cannot be are refused and change nothing", async () => {
  const { host } = await room();
  const bad = [{ air: 4 }, { air: 61 }, { air: 20.5 }, { air: "20" }, { mode: "widest" }, { builtIn: false }, { builtIn: "yes" }, { builtIn: ["rivers"] }, { builtIn: [1] }, { builtIn: ["seas", "seas"] }, { ownPacks: "rivers" }, { marketPacks: "1" }, { judging: 1 }, { hearts: "extreme" }, { hearts: 2 }];
  for (const settings of bad) {
    await say(host, { type: "settings", settings: settings as never });
    expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  }
  await say(host, { type: "settings", settings: {} });
  expect(seen(host).settings).toEqual(DEFAULT_SETTINGS);
});

test("a host without an account has no packs of their own and no judge", async () => {
  const { host } = await room();
  await say(host, { type: "settings", settings: { ownPacks: ["rivers"] } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  await say(host, { type: "settings", settings: { judging: true } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
});

test("the host plays packs of their own, and only those", async () => {
  const id = await account();
  const pack = { id: "rivers", name: "Rivers", prompts: [{ id: "africa", text: "Name a river in Africa", answers: [{ text: "Nile", tier: "common" }, { text: "Okavango", tier: "gem" }] }] };
  expect(await savePack(id, JSON.stringify(pack))).toEqual([]);
  const { host } = await room(id);
  await say(host, { type: "settings", settings: { builtIn: [], ownPacks: ["rivers"] } });
  expect(seen(host).settings).toMatchObject({ builtIn: [], ownPacks: ["rivers"] });
  await say(host, { type: "settings", settings: { ownPacks: ["rivers", "lakes"] } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  await say(host, { type: "settings", settings: { ownPacks: ["rivers", "rivers"] } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
});

test("a new room starts with the settings the host's browser remembers, as far as they still hold", async () => {
  const host = member();
  const settings = { mode: "longest", air: 25, hearts: "hard", builtIn: ["lakes", "rivers", "lakes"], ownPacks: ["mine"], judging: true } as const;
  await say(host, { type: "create", nickname: "host", suit: 0, settings: { ...settings, builtIn: [...settings.builtIn], ownPacks: [...settings.ownPacks] } });
  expect(seen(host).settings).toEqual({ mode: "longest", air: 25, hearts: "hard", builtIn: ["lakes"], ownPacks: [], marketPacks: [], judging: false });
  leave(host);
  const odd = member();
  await say(odd, { type: "create", nickname: "host", suit: 0, settings: { mode: "chaos", air: 99, builtIn: ["gone"] } as never });
  expect(seen(odd).settings).toEqual({ ...DEFAULT_SETTINGS, mode: "chaos", air: 8 });
  leave(odd);
});

test("a host's remembered packs of their own and judge come back while they still have them", async () => {
  const id = await account();
  const pack = { id: "rivers", name: "Rivers", prompts: [{ id: "africa", text: "Name a river in Africa", answers: [{ text: "Nile", tier: "common" }, { text: "Okavango", tier: "gem" }] }] };
  expect(await savePack(id, JSON.stringify(pack))).toEqual([]);
  expect(await saveKey(id, "jev", "jev-test-0123456789")).toBeNull();
  const host = member(id);
  await say(host, { type: "create", nickname: "host", suit: 0, settings: { ownPacks: ["rivers", "gone"], judging: true } });
  expect(seen(host).settings).toMatchObject({ ownPacks: ["rivers"], judging: true });
  leave(host);
});

/** A pack another account published, added by `host`: its marketplace id, and how its author publishes it again. */
const published = async (host: string) => {
  const author = await account();
  const pack = (text: string) => JSON.stringify({ id: "rivers", name: "Rivers", prompts: [{ id: "africa", text, answers: [{ text: "Nile", tier: "common" }, { text: "Okavango", tier: "gem" }] }] });
  await savePack(author, pack("Name a river in Africa"));
  await publishPack(author, "rivers", "en", true, en, null);
  const [{ id }] = await sql`select id::text from market_packs where account_id = ${author}`;
  expect(await addMarketPack(host, id)).toEqual([]);
  const republish = async (text: string) => {
    await savePack(author, pack(text));
    await publishPack(author, "rivers", "en", true, en, null);
  };
  return { id: id as string, republish, unpublish: () => unpublishPack(author, id) };
};

test("the host plays marketplace packs they added, and only those", async () => {
  const id = await account();
  const market = await published(id);
  const { host } = await room(id);
  await say(host, { type: "settings", settings: { builtIn: [], marketPacks: [market.id] } });
  expect(seen(host).settings).toMatchObject({ builtIn: [], marketPacks: [market.id] });
  const other = await published(await account());
  await say(host, { type: "settings", settings: { marketPacks: [market.id, other.id] } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  const guest = await room();
  await say(guest.host, { type: "settings", settings: { marketPacks: [market.id] } });
  expect(guest.host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  leave(host);
  leave(guest.host);
});

test("a room plays a marketplace pack as last published, and not once it is taken off", async () => {
  const id = await account();
  const market = await published(id);
  const { host } = await room(id);
  await say(host, { type: "settings", settings: { builtIn: [], marketPacks: [market.id] } });
  await say(host, { type: "start" });
  expect(seen(host).dive!.prompt).toMatchObject({ id: `market:${market.id}/africa`, text: "Name a river in Africa", pack: "Rivers" });
  await say(host, { type: "end" });
  await market.republish("Name an African river");
  await say(host, { type: "start" });
  expect(seen(host).dive!.prompt.text).toBe("Name an African river");
  await say(host, { type: "end" });
  await market.unpublish();
  await say(host, { type: "start" });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "no-prompts" });
  leave(host);
});

test("a host's remembered marketplace packs come back while they still have them", async () => {
  const id = await account();
  const market = await published(id);
  const host = member(id);
  await say(host, { type: "create", nickname: "host", suit: 0, settings: { marketPacks: [market.id, "999999999"] } as never });
  expect(seen(host).settings.marketPacks).toEqual([market.id]);
  leave(host);
});

test("the host's marketplace packs go with them when the crown passes", async () => {
  const id = await account();
  const market = await published(id);
  const { host, others: [ben] } = await room(id, "ben");
  await say(host, { type: "settings", settings: { marketPacks: [market.id] } });
  await say(host, { type: "host", id: seen(ben!).you });
  expect(seen(ben!).settings.marketPacks).toEqual([]);
  leave(host);
  leave(ben!);
});

test("the host chooses which built-in packs to play, and may choose none until the dive starts", async () => {
  const { host, others } = await room(null, "ben");
  await say(host, { type: "settings", settings: { builtIn: ["lakes"] } });
  expect(seen(host).settings.builtIn).toEqual(["lakes"]);
  await say(host, { type: "settings", settings: { builtIn: [] } });
  expect(seen(host).settings.builtIn).toEqual([]);
  await say(others[0]!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "no-packs" });
  await say(host, { type: "settings", settings: { builtIn: ["lakes"] } });
  await say(others[0]!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  expect(seen(host).dive!.prompt.text).toBe("Name a lake");
  leave(host);
});

test("judging can be turned on only by a host who keeps a key", async () => {
  process.env.HADAL_SECRET = "a secret for the tests, long enough";
  const id = await account();
  const { host } = await room(id);
  await say(host, { type: "settings", settings: { judging: true } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  expect(await saveKey(id, "jev", "jev-test-0123456789")).toBeNull();
  await say(host, { type: "settings", settings: { judging: true } });
  expect(seen(host).settings.judging).toBe(true);
});

test("a guest who leaves or drops is gone from the room", async () => {
  const { host, others: [ben, cal] } = await room(null, "ben", "cal");
  await say(ben!, { type: "leave" });
  expect(names(host)).toEqual(["host", "cal"]);
  leave(cal!);
  expect(names(host)).toEqual(["host"]);
  // Having left, a player can join again, under the same name.
  await say(ben!, { type: "join", code: seen(host).code, nickname: "ben", suit: 0 });
  expect(names(host)).toEqual(["host", "ben"]);
});

test("when the host goes the crown passes to the player after them, and the room closes when the last one goes", async () => {
  const { host, others: [ben, cal], code } = await room(null, "ben", "cal");
  await say(cal!, { type: "ready", ready: true });
  await say(host, { type: "host", id: seen(cal!).you });
  const calId = seen(cal!).you;
  leave(cal!);
  expect(ben!.sent.at(-2)).toEqual({ type: "gone", id: calId, how: "left" });
  // After the last player comes the first.
  expect(seen(ben!).players.map(({ nickname, host }) => [nickname, host])).toEqual([["host", true], ["ben", false]]);
  leave(host);
  expect(seen(ben!).players).toMatchObject([{ nickname: "ben", host: true }]);
  leave(ben!);
  const late = member();
  await say(late, { type: "join", code, nickname: "cal", suit: 0 });
  expect(late.sent).toEqual([{ type: "refused", reason: "no-room" }]);
});

test("the host passes the crown", async () => {
  const { host, others: [ben, cal] } = await room(null, "ben", "cal");
  const benId = seen(ben!).you;
  await say(ben!, { type: "ready", ready: true });
  await say(cal!, { type: "ready", ready: true });
  await say(cal!, { type: "host", id: seen(cal!).you });
  expect(seen(host).players.map((player) => player.host)).toEqual([true, false, false]);
  await say(host, { type: "host", id: benId });
  // The new host has no ready of their own; the others keep theirs, since the settings did not change.
  expect(seen(cal!).players.map(({ host, ready }) => [host, ready])).toEqual([[false, false], [true, false], [false, true]]);
  await say(host, { type: "settings", settings: { air: 20 } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "not-host" });
  await say(ben!, { type: "settings", settings: { air: 20 } });
  expect(seen(cal!).settings.air).toBe(20);
  leave(host);
  expect(names(cal!)).toEqual(["ben", "cal"]);
  leave(ben!);
  leave(cal!);
});

test("the host's own packs and judge stay theirs when the crown passes", async () => {
  process.env.HADAL_SECRET = "a secret for the tests, long enough";
  const id = await account();
  const pack = { id: "rivers", name: "Rivers", prompts: [{ id: "africa", text: "Name a river in Africa", answers: [{ text: "Nile", tier: "common" }, { text: "Okavango", tier: "gem" }] }] };
  expect(await savePack(id, JSON.stringify(pack))).toEqual([]);
  expect(await saveKey(id, "jev", "jev-test-0123456789")).toBeNull();
  const { host, others: [ben, cal] } = await room(id, "ben", "cal");
  await say(host, { type: "settings", settings: { ownPacks: ["rivers"], judging: true } });
  await say(cal!, { type: "ready", ready: true });
  await say(host, { type: "host", id: seen(ben!).you });
  expect(seen(cal!).settings).toMatchObject({ ownPacks: [], judging: false });
  expect(seen(cal!).players.map((player) => player.ready)).toEqual([false, false, false]);
});

test("the host removes a player, who may come back with the code", async () => {
  const { host, others: [ben], code } = await room(null, "ben");
  await say(ben!, { type: "remove", id: seen(host).you, ban: false });
  expect(names(host)).toEqual(["host", "ben"]);
  const benId = seen(ben!).you;
  await say(host, { type: "remove", id: benId, ban: false });
  expect(ben!.sent.at(-1)).toEqual({ type: "removed", banned: false });
  // The others are told how ben went, then sent the room without him.
  expect(host.sent.at(-2)).toEqual({ type: "gone", id: benId, how: "removed" });
  expect(names(host)).toEqual(["host"]);
  await say(ben!, { type: "join", code, nickname: "ben", suit: 0 });
  expect(names(host)).toEqual(["host", "ben"]);
});

test("a banned player cannot come back, by another name or another connection, until the room is gone", async () => {
  const id = await account();
  const { host, code } = await room();
  const ben = member(id, "bens-browser");
  await say(ben, { type: "join", code, nickname: "ben", suit: 0 });
  await say(host, { type: "remove", id: seen(ben).you, ban: true });
  expect(ben.sent.at(-1)).toEqual({ type: "removed", banned: true });
  expect(host.sent.at(-2)).toMatchObject({ type: "gone", how: "banned" });
  const again = async (who: Fake, to = code) => {
    await say(who, { type: "join", code: to, nickname: "notben", suit: 0 });
    return who.sent.at(-1);
  };
  expect(await again(member(null, "bens-browser"))).toEqual({ type: "refused", reason: "banned" });
  expect(await again(member(id))).toEqual({ type: "refused", reason: "banned" });
  expect(names(host)).toEqual(["host"]);
  // Another room of the same host's is free to them.
  leave(host);
  await say(host, { type: "create", nickname: "host", suit: 0 });
  expect(await again(member(id, "bens-browser"), seen(host).code)).toMatchObject({ type: "room" });
});

test("during a dive the host may crown, and one removed leaves the dive", async () => {
  const { host, others: [ben] } = await room(null, "ben");
  await say(ben!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  const { you: hostId } = seen(host);
  const benId = seen(ben!).you;
  await say(host, { type: "host", id: benId });
  expect(seen(ben!).players.find((player) => player.id === benId)?.host).toBe(true);
  await say(ben!, { type: "remove", id: hostId, ban: true });
  expect(host.sent).toContainEqual({ type: "removed", banned: true });
  expect(seen(ben!).dive!.order).toEqual([benId]);
  leave(ben!);
});

test("the host ends a dive or a swarm for everyone, who are back in the room with no ending, and nobody else may", async () => {
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "desserts", name: "Desserts", prompts: [dessert] }]));
  const { host, others: [ben] } = await room(null, "ben");
  for (const mode of ["deepest", "swarm"] as const) {
    await say(host, { type: "settings", settings: { mode } });
    await say(ben!, { type: "ready", ready: true });
    await say(host, { type: "start" });
    await say(ben!, { type: "end" });
    expect(seen(ben!).dive ?? seen(ben!).swarm).not.toBeNull();
    await say(host, { type: "end" });
    expect(seen(ben!)).toMatchObject({ dive: null, swarm: null, last: null });
    expect(seen(ben!).players.map((player) => player.ready)).toEqual([false, false]);
  }
  // The room dives again.
  await say(ben!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  expect(seen(ben!).swarm).not.toBeNull();
  leave(host);
  leave(ben!);
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "lakes", name: "Lakes", prompts: [lake] }]));
});

test("nonsense is ignored", async () => {
  const { host } = await room();
  const before = host.sent.length;
  for (const text of ["", "{", "null", "7", '"join"', "[]", '{"type":"dance"}', '{"type":"settings","settings":null}', '{"type":"settings","settings":"x"}']) await receive(host, text);
  const stranger = member();
  for (const text of ['{"type":"ready","ready":true}', '{"type":"leave"}', '{"type":"settings","settings":{"air":20}}', '{"type":"join"}']) await receive(stranger, text);
  expect(stranger.sent).toEqual([{ type: "refused", reason: "bad-name" }]);
  // The two empty changes of settings are the only ones that count as a change.
  expect(host.sent.slice(before).map((message) => message.type)).toEqual(["room", "room"]);
  expect(seen(host).settings).toEqual(DEFAULT_SETTINGS);
});

test("a dive starts once every guest is ready, from prompts with an answer for each of them", async () => {
  usePrompts(
    inEnglish([
      {
        id: "seas",
        name: "Seas",
        prompts: [
          { id: "one", text: "Name a sea", answers: [{ text: "Baltic", tier: "uncommon" }] },
          { id: "two", text: "Name an ocean", answers: [{ text: "Pacific", tier: "common" }, { text: "Indian", tier: "uncommon" }] },
        ],
      },
    ]),
  );
  const { host, others } = await room(null, "ben");
  const guest = others[0]!;
  await say(guest, { type: "start" });
  expect(guest.sent.at(-1)).toEqual({ type: "refused", reason: "not-host" });
  await say(host, { type: "start" });
  // Starting while a guest is not ready calls them, for everyone to see, and starts nothing.
  expect(host.sent.at(-1)).toEqual({ type: "called" });
  expect(guest.sent.at(-1)).toEqual({ type: "called" });
  await say(guest, { type: "ready", ready: true });
  await say(host, { type: "start" });
  const dive = seen(guest).dive!;
  expect(dive.prompt.text).toBe("Name an ocean");
  expect(dive.rounds).toBe(1);
  expect(dive.order.toSorted()).toEqual(seen(host).players.map((player) => player.id).toSorted());
  // In a dive the room's settings stand still, and only the diver whose turn it is is heard.
  await say(host, { type: "settings", settings: { air: 20 } });
  expect(seen(host).settings.air).toBe(DEFAULT_SETTINGS.air);
  const [first, second] = dive.turn === seen(host).you ? [host, guest] : [guest, host];
  await say(second, { type: "typing", text: "pac" });
  expect(seen(host).dive!.typing).toBe("");
  await say(first!, { type: "typing", text: "pac" });
  expect(seen(second!).dive!.typing).toBe("pac");
  await say(first!, { type: "answer", text: "Pacific" });
  expect(seen(second!).dive!.verdict).toEqual({ answer: "Pacific", rarity: 10 });
  leave(host);
});

test("a dive in deepest asks 10 prompts, and one in longest every prompt there is", async () => {
  const many = Array.from({ length: 14 }, (_, i): Prompt => ({ id: `p${i}`, text: `Name sea ${i}`, answers: [{ text: "Baltic", tier: "uncommon" }, { text: "North", tier: "uncommon" }] }));
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: many }]));
  const { host, others } = await room(null, "ben");
  const play = async () => {
    await say(others[0]!, { type: "ready", ready: true });
    await say(host, { type: "start" });
    return seen(host).dive!.rounds;
  };
  expect(await play()).toBe(10);
  leave(others[0]!);
  leave(host);
  const again = await room(null, "ben");
  await say(again.host, { type: "settings", settings: { mode: "longest" } });
  await say(again.others[0]!, { type: "ready", ready: true });
  await say(again.host, { type: "start" });
  expect(seen(again.host).dive!.rounds).toBe(14);
  leave(again.host);
});

test("a room is asked no prompt twice until it has been asked every one", async () => {
  const many = Array.from({ length: 14 }, (_, i): Prompt => ({ id: `p${i}`, text: `Name sea ${i}`, answers: [{ text: "Baltic", tier: "uncommon" }, { text: "North", tier: "uncommon" }] }));
  // Time moves only when the test says: the last timer set is the pause after the turn just ended.
  const timers: (() => void)[] = [];
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: many }]), { now: () => 0, after: (_, then) => (timers.push(then), () => {}) });
  const { host } = await room();
  const asked: string[] = [];
  for (const _ of [1, 2]) {
    await say(host, { type: "start" });
    while (seen(host).dive) {
      asked.push(seen(host).dive!.prompt.id);
      await say(host, { type: "out", text: "" });
      timers.pop()!();
    }
  }
  expect(asked).toHaveLength(20);
  expect(new Set(asked.slice(0, 14)).size).toBe(14);
  leave(host);
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "lakes", name: "Lakes", prompts: [lake] }]));
});

test("everyone is on the end screen of a dive until they close it, but not of one the host ended", async () => {
  const timers: (() => void)[] = [];
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }]), { now: () => 0, after: (_, then) => (timers.push(then), () => {}) });
  const { host, others } = await room(null, "ben");
  const ben = others[0]!;
  const reading = () => seen(host).players.map((player) => player.reading);
  await say(ben, { type: "ready", ready: true });
  await say(host, { type: "start" });
  await say(host, { type: "end" });
  expect(reading()).toEqual([false, false]);
  await say(ben, { type: "ready", ready: true });
  await say(host, { type: "start" });
  while (seen(host).dive) {
    await say(seen(host).dive!.turn === seen(host).you ? host : ben, { type: "out", text: "" });
    timers.pop()!();
  }
  expect(reading()).toEqual([true, true]);
  await say(ben, { type: "seen" });
  expect(reading()).toEqual([true, false]);
  leave(host);
  leave(ben);
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "lakes", name: "Lakes", prompts: [lake] }]));
});

test("a dive is refused when no prompt has an answer for every diver", async () => {
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [{ id: "one", text: "Name a sea", answers: [{ text: "Baltic", tier: "uncommon" }] }] }]));
  const { host, others } = await room(null, "ben");
  await say(others[0]!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "no-prompts" });
  leave(host);
});

test("a guest who leaves during a dive is taken out of it, and one who joins watches", async () => {
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [{ id: "two", text: "Name an ocean", answers: [{ text: "Pacific", tier: "common" }, { text: "Indian", tier: "uncommon" }, { text: "Arctic", tier: "rare" }] }] }]));
  const { host, others, code } = await room(null, "ben", "cal");
  for (const guest of others) await say(guest, { type: "ready", ready: true });
  await say(host, { type: "start" });
  const late = member();
  await say(late, { type: "join", code, nickname: "dee", suit: 0 });
  expect(seen(late).dive!.order).not.toContain(seen(late).you);
  leave(others[0]!);
  expect(seen(host).dive!.order).toHaveLength(2);
  expect(seen(host).dive!.divers).toHaveLength(2);
  leave(host);
});

test("a host who leaves during a dive is taken out of it, and the others dive on under the next host", async () => {
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [{ id: "two", text: "Name an ocean", answers: [{ text: "Pacific", tier: "common" }, { text: "Indian", tier: "uncommon" }, { text: "Arctic", tier: "rare" }] }] }]));
  const { host, others: [ben, cal] } = await room(null, "ben", "cal");
  await say(ben!, { type: "ready", ready: true });
  await say(cal!, { type: "ready", ready: true });
  await say(host, { type: "start" });
  leave(host);
  expect(seen(cal!).dive!.order).toHaveLength(2);
  expect(seen(cal!).players).toMatchObject([{ nickname: "ben", host: true }, { nickname: "cal", host: false }]);
  leave(ben!);
  leave(cal!);
});

/** A prompt six divers can all answer. */
const seven: Prompt = { id: "seven", text: "Name a sea", answers: ["Baltic", "North", "Red", "Black", "Dead", "Coral", "Java"].map((text) => ({ text, tier: "common" as const })) };

test("between dives a player becomes a ghost, freeing their place, and a diver again only while a place is free", async () => {
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [seven] }]));
  const { host, others, code } = await room(null, "pal1", "pal2", "pal3", "pal4", "pal5");
  const pal1 = others[0]!;
  await say(pal1, { type: "ready", ready: true });
  await say(pal1, { type: "ghost", ghost: true });
  expect(seen(host).players[1]).toMatchObject({ nickname: "pal1", ghost: true, ready: false });
  // A ghost has no lantern to light.
  await say(pal1, { type: "ready", ready: true });
  expect(seen(host).players[1]!.ready).toBe(false);
  // Their place is free: a newcomer takes it, in the suit pal1 wore, and pal1 cannot come back.
  const newcomer = member();
  await say(newcomer, { type: "join", code, nickname: "pal6", suit: 1 });
  expect(seen(newcomer).players.at(-1)).toMatchObject({ ghost: false, suit: 1 });
  await say(pal1, { type: "ghost", ghost: false });
  expect(pal1.sent.at(-1)).toEqual({ type: "refused", reason: "no-place" });
  // Once a place is free again they come back, in the suit they wore.
  leave(newcomer);
  await say(pal1, { type: "ghost", ghost: false });
  expect(seen(host).players.find((player) => player.nickname === "pal1")).toMatchObject({ ghost: false, suit: 1 });
  // Nobody changes over during a dive.
  for (const guest of others) await say(guest, { type: "ready", ready: true });
  await say(host, { type: "start" });
  expect(seen(host).dive).not.toBeNull();
  await say(pal1, { type: "ghost", ghost: true });
  expect(seen(host).players.find((player) => player.nickname === "pal1")!.ghost).toBe(false);
  leave(host);
});

test("the host may make another player a ghost, but not a diver, and nobody else may", async () => {
  const { host, others } = await room(null, "ben", "cal");
  const [ben, cal] = others as [Fake, Fake];
  const [benId, calId] = [seen(ben).you, seen(cal).you];
  const ghostly = (id: number) => seen(host).players.find((player) => player.id === id)!.ghost;
  await say(cal, { type: "ghost", ghost: true, id: benId });
  expect(ghostly(benId)).toBe(false);
  await say(ben, { type: "ready", ready: true });
  await say(host, { type: "ghost", ghost: true, id: benId });
  expect(seen(host).players.find((player) => player.id === benId)).toMatchObject({ ghost: true, ready: false });
  await say(host, { type: "ghost", ghost: false, id: benId });
  expect(ghostly(benId)).toBe(true);
  await say(cal, { type: "ghost", ghost: true });
  await say(host, { type: "ghost", ghost: false, id: calId });
  expect(ghostly(calId)).toBe(true);
  leave(host);
});

test("only the divers dive: ghosts are not waited for and only watch, and a room of ghosts cannot dive", async () => {
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [seven] }]));
  const { host, others } = await room(null, "ben", "cal");
  const [ben, cal] = others as [Fake, Fake];
  await say(host, { type: "ghost", ghost: true });
  await say(cal, { type: "ghost", ghost: true });
  await say(host, { type: "start" });
  expect(host.sent.at(-1)).toEqual({ type: "called" });
  await say(ben, { type: "ghost", ghost: true });
  await say(host, { type: "start" });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "no-divers" });
  // The host, a ghost, still starts the dive, of the divers alone.
  await say(ben, { type: "ghost", ghost: false });
  await say(ben, { type: "ready", ready: true });
  await say(host, { type: "start" });
  expect(seen(host).dive!.order).toEqual([seen(ben).you]);
  leave(host);
});

const DESSERTS = ["Cake", "Pudding", "Pavlova", "Baklava", "Tiramisu", "Mochi", "Flan", "Brownie", "Cheesecake", "Gelato", "Macaron", "Eclair", "Churro",
  "Crepe", "Trifle", "Sorbet", "Strudel", "Cannoli", "Halva", "Kulfi"];
const dessert: Prompt = { id: "any", text: "Name a dessert", answers: DESSERTS.map((text, i) => ({ text, tier: i < 10 ? "familiar" : "rare" })) };

test("a swarm has more air to choose from, and asks only prompts fit for one", async () => {
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "desserts", name: "Desserts", prompts: [dessert] }]));
  const { host } = await room();
  await say(host, { type: "settings", settings: { mode: "swarm" } });
  expect(seen(host).settings).toMatchObject({ mode: "swarm", air: 30 });
  await say(host, { type: "settings", settings: { air: 120 } });
  expect(seen(host).settings.air).toBe(120);
  for (const air of [9, 121]) {
    await say(host, { type: "settings", settings: { air } });
    expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  }
  // Air enough for a swarm is too much for a turn.
  await say(host, { type: "settings", settings: { mode: "deepest", air: 120 } });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "bad-settings" });
  await say(host, { type: "settings", settings: { builtIn: ["seas"] } });
  await say(host, { type: "start" });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "no-prompts" });
  await say(host, { type: "settings", settings: { builtIn: ["seas", "desserts"] } });
  await say(host, { type: "start" });
  expect(seen(host).swarm).toMatchObject({ prompt: { text: "Name a dessert" }, rounds: 1, phase: "typing" });
  expect(seen(host).dive).toBeNull();
  leave(host);
});

test("a prompt asked only in swarms is not asked in a dive of another mode", async () => {
  usePrompts(inEnglish([{ id: "desserts", name: "Desserts", prompts: [{ ...dessert, play: ["swarm"] }] }]));
  const { host } = await room();
  await say(host, { type: "settings", settings: { builtIn: ["desserts"] } });
  await say(host, { type: "start" });
  expect(host.sent.at(-1)).toEqual({ type: "refused", reason: "no-prompts" });
  await say(host, { type: "settings", settings: { mode: "swarm" } });
  await say(host, { type: "start" });
  expect(seen(host).swarm).toMatchObject({ prompt: { text: "Name a dessert" } });
  leave(host);
});

test("in a swarm each player is sent only their own answers, chat may name no answer, and answers are counted apart", async () => {
  usePrompts(inEnglish([{ id: "desserts", name: "Desserts", prompts: [dessert] }]));
  const { host, others } = await room(null, "ben", "cal");
  const [ben, cal] = others as [Fake, Fake];
  await say(cal, { type: "ghost", ghost: true });
  await say(host, { type: "settings", settings: { mode: "swarm" } });
  await say(ben, { type: "ready", ready: true });
  await say(host, { type: "start" });
  await say(host, { type: "answer", text: "cake" });
  await say(ben, { type: "answer", text: "pavlova" });
  await say(ben, { type: "answer", text: "custard" });
  // What is typed is nobody else's business, and an answer of a ghost is no answer.
  await say(ben, { type: "typing", text: "tira" });
  await say(cal, { type: "answer", text: "mochi" });
  expect(seen(host).swarm!.mine).toEqual([{ text: "cake", answer: "Cake" }]);
  expect(seen(ben).swarm!.mine).toEqual([{ text: "pavlova", answer: "Pavlova" }, { text: "custard", answer: null }]);
  expect(seen(cal).swarm!.mine).toEqual([]);
  expect(seen(cal).swarm!.divers.map((diver) => diver.count).toSorted()).toEqual([1, 2]);
  const said = (who: Fake, text: string) => who.sent.some((message) => message.type === "chat" && message.text === text);
  await say(cal, { type: "chat", text: "anyone thought of mochi?" });
  expect(cal.sent.at(-1)).toEqual({ type: "refused", reason: "gives-answer" });
  await say(cal, { type: "chat", text: "go go go" });
  expect(said(host, "go go go")).toBe(true);
  await Bun.sleep(50);
  expect([...(await sql`select 1 from answer_counts where split_part(prompt, '/', 1) = 'desserts'`)]).toEqual([]);
  const apart = await sql`select answer, judged from swarm_counts where split_part(prompt, '/', 1) = 'desserts' order by answer`;
  expect([...apart]).toEqual([{ answer: "cake", judged: "Cake" }, { answer: "custard", judged: null }, { answer: "pavlova", judged: "Pavlova" }]);
  leave(host);
  leave(ben);
  leave(cal);
  usePrompts(inEnglish([{ id: "seas", name: "Seas", prompts: [ocean] }, { id: "lakes", name: "Lakes", prompts: [lake] }]));
});

test("players who open the game in the same Discord channel share its room, which ends with them", async () => {
  const instance = `i-${crypto.randomUUID()}`;
  const [first, second, elsewhere] = [member(), member(), member()];
  expect(channelHasRoom(instance)).toBe(false);
  await say(first, { type: "channel", instance, nickname: "first", suit: 0 });
  expect(channelHasRoom(instance)).toBe(true);
  await say(second, { type: "channel", instance, nickname: "second", suit: 0 });
  await say(elsewhere, { type: "channel", instance: `i-${crypto.randomUUID()}`, nickname: "elsewhere", suit: 0 });
  expect(seen(second).code).toBe(seen(first).code);
  expect(names(first)).toEqual(["first", "second"]);
  expect(seen(first).players[0]!.host).toBe(true);
  expect(seen(elsewhere).code).not.toBe(seen(first).code);
  leave(first);
  leave(second);
  expect(channelHasRoom(instance)).toBe(false);
  const later = member();
  await say(later, { type: "channel", instance, nickname: "later", suit: 0 });
  expect(names(later)).toEqual(["later"]);
  expect(seen(later).code).not.toBe(seen(first).code);
});
