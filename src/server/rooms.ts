import {
  BAR_FULL, CHAT_EVERY, CHAT_MAX, HEARTS, airRange, defaultAir, DEFAULT_SETTINGS, DIVE_PROMPTS, MAX_GHOSTS, MAX_PLAYERS, MODES, ROOM_CODE_LENGTH,
  type ClientMessage, type Finish, type Gone, type Hearts, type Mode, type Refusal, type RoomPlayer, type RoomSettings, type RoomView, type ServerMessage,
} from "../shared/room";
import { SUITS } from "../shared/suits";
import { isLanguage, type Language } from "../shared/language";
import { NICKNAME, type GamePrompt, type Pack } from "../shared/types";
import { heard } from "./counts";
import { listPacks, loadPack } from "./custom";
import { Dive, enoughFor, realClock, type Clock } from "./dive";
import { MARKET, OWN, buildIndex, pickPrompts, playable, shuffle, type PromptIndex } from "./game";
import { loadKey } from "./keys";
import { judgeLive } from "./live";
import { addedMarketIds, loadAddedPacks } from "./market";
import { Swarm } from "./swarm";

/**
 * One connection. `accountId` is who was signed in when it was opened, not now; `browser` is the id the browser keeps in a
 * cookie; `closed` is set once the connection has closed.
 */
export type Member = { accountId: string | null; browser: string; language: Language; closed?: boolean; send(message: ServerMessage): void };

/** `chatted` is when they last said something to the room, by the clock, in milliseconds. */
type Player = RoomPlayer & { member: Member; chatted?: number };
/**
 * `last` is how the dive before ended. `banned` holds the browsers and accounts the host banned, for as long as the room lasts.
 * `asked` holds the prompts the room has been asked since every prompt last had its turn, and `asking` the one on screen.
 */
type Room = {
  code: string;
  players: Player[];
  settings: RoomSettings;
  nextId: number;
  /** The dive under way, or the swarm in that mode. */
  dive: Dive | Swarm | null;
  last: RoomView["last"];
  banned: Set<string>;
  asked: Set<string>;
  asking: string | null;
};

/** Letters the game's small capitals cannot mix up: no I or O (1 and 0), Q (O), B (R), V (U) or X (K). */
const LETTERS = "ACDEFGHJKLMNPRSTUWYZ";
const rooms = new Map<string, Room>();
const places = new Map<Member, Room>();
/** The room of each Discord channel the game is open in, by Discord's id for that launch of the game, which ends with it. */
const channels = new Map<string, string>();
let builtIn: PromptIndex = new Map();
let builtInPacks: string[] = [];
/** The ids of each language's built-in packs: a new room plays those of its host's language. */
let packsIn: Partial<Record<Language, string[]>> = {};
let clock: Clock = realClock;

/** A line of a room's story for the server's log, to follow a player who lost their connection. Quiet in the tests. */
function log(room: Room, player: Pick<Player, "id" | "nickname">, what: string) {
  if (process.env.NODE_ENV !== "test") console.log(`${new Date().toISOString()} room ${room.code}: ${player.nickname} (#${player.id}) ${what}`);
}

const isSuit = (suit: number) => Number.isInteger(suit) && suit >= 0 && suit < SUITS;
const packOf = (promptId: string) => promptId.slice(0, promptId.indexOf("/"));
const isHost = (member: Member, room: Room) => room.players.some((player) => player.host && player.member === member);
const diversOf = (room: Room) => room.players.filter((player) => !player.ghost);
/** What a ban holds on to: the browser, and the account if one is signed in. */
const marks = ({ browser, accountId }: Member) => [`browser:${browser}`, ...(accountId ? [`account:${accountId}`] : [])];

/** The built-in packs of every language, and in the tests a clock moved by hand. A room may play packs of any language. */
export function usePrompts(packs: Record<Language, Pack[]>, time: Clock = realClock) {
  builtIn = buildIndex(Object.values(packs).flat());
  builtInPacks = [...new Set([...builtIn.keys()].map(packOf))];
  packsIn = Object.fromEntries(Object.entries(packs).map(([language, list]) => [language, list.map((pack) => pack.id)]));
  clock = time;
}

function newCode(): string {
  for (;;) {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH)), (n) => LETTERS[n % LETTERS.length]).join("");
    if (!rooms.has(code)) return code;
  }
}

function tell(room: Room) {
  const players = room.players.map(({ member, ...player }) => player);
  const dive = room.dive instanceof Dive ? room.dive.view() : null;
  const swarm = room.dive instanceof Swarm ? room.dive : null;
  const prompt = room.dive?.prompt;
  if (prompt && prompt.id !== room.asking) {
    room.asking = prompt.id;
    // A prompt comes back only once every one has been asked: then they all start over.
    if (room.asked.has(room.asking)) room.asked.clear();
    room.asked.add(room.asking);
  }
  for (const { member, id } of room.players) {
    member.send({ type: "room", room: { code: room.code, you: id, players, settings: room.settings, dive, swarm: swarm?.view(id) ?? null, last: room.last } });
  }
}

/**
 * A new room's settings: the host's language's built-in packs, or what the host's browser remembers of their last
 * room, as far as it still holds (packs that are gone, or live judging without a key, are left out).
 */
async function remembered(member: Member, saved: unknown): Promise<RoomSettings> {
  const settings: RoomSettings = { ...DEFAULT_SETTINGS, builtIn: packsIn[member.language] ?? [] };
  if (!saved || typeof saved !== "object") return settings;
  const { mode, air, hearts, builtIn, ownPacks, marketPacks, judging } = saved as Record<string, unknown>;
  if (MODES.includes(mode as Mode)) Object.assign(settings, { mode, air: defaultAir(mode as Mode, member.language) });
  const [least, most] = airRange(settings.mode);
  if (Number.isInteger(air) && (air as number) >= least && (air as number) <= most) settings.air = air as number;
  if (HEARTS.includes(hearts as Hearts)) settings.hearts = hearts as Hearts;
  const known = Array.isArray(builtIn) ? [...new Set(builtIn)].filter((id) => builtInPacks.includes(id)) : [];
  if (Array.isArray(builtIn) && (known.length || !builtIn.length)) settings.builtIn = known;
  const { accountId } = member;
  if (!accountId) return settings;
  if (Array.isArray(ownPacks) && ownPacks.length) {
    const own = new Set((await listPacks(accountId)).map((pack) => pack.id));
    settings.ownPacks = [...new Set(ownPacks)].filter((id) => own.has(id));
  }
  if (Array.isArray(marketPacks) && marketPacks.length) {
    const added = new Set(await addedMarketIds(accountId));
    settings.marketPacks = [...new Set(marketPacks)].filter((id) => added.has(id));
  }
  if (judging === true) settings.judging = await keyed(accountId);
  return settings;
}

/** `to` is the code of the room to join, or the settings of a new one (and its code, if it is one coming back), whose host the player becomes. */
function enter(member: Member, message: { nickname: string; suit: number; ghost?: boolean }, to: string | { code?: string; settings: RoomSettings }): Refusal | void {
  const nickname = String(message.nickname ?? "").trim().normalize("NFC").toLowerCase();
  if (!NICKNAME.test(nickname)) return "bad-name";
  if (!isSuit(message.suit)) return "bad-suit";
  const room: Room | undefined =
    typeof to === "string"
      ? rooms.get(to.trim().toUpperCase())
      : { code: to.code ?? newCode(), players: [], settings: to.settings, nextId: 0, dive: null, last: null, banned: new Set(), asked: new Set(), asking: null };
  if (!room) return "no-room";
  if (marks(member).some((mark) => room.banned.has(mark))) return "banned";
  // One who closed the page and opened it again has no id to come back with: their name and browser say whose place it is.
  const kept = room.players.find((player) => player.nickname === nickname && player.member.closed && player.member.browser === member.browser);
  if (kept) return retake(member, room, kept);
  const ghost = message.ghost === true;
  if (ghost ? room.players.length - diversOf(room).length >= MAX_GHOSTS : diversOf(room).length >= MAX_PLAYERS) return ghost ? "ghosts-full" : "full";
  if (room.players.some((player) => player.nickname === nickname)) return "name-taken";
  const player: Player = { id: room.nextId++, nickname, suit: message.suit, ready: false, host: !room.players.length, muted: false, ghost, reading: false, member };
  room.players.push(player);
  rooms.set(room.code, room);
  places.set(member, room);
  log(room, player, `${player.host ? "opened the room" : "joined"}${ghost ? " as a ghost" : ""}`);
  tell(room);
}

/** Whether the host may make these changes: only packs of their own or that they added, and judging only with a key of theirs to pay for it. */
async function allowed(accountId: string | null, changes: Partial<RoomSettings>): Promise<boolean> {
  if (Array.isArray(changes.ownPacks) && changes.ownPacks.length) {
    const own = new Set(accountId ? (await listPacks(accountId)).map((pack) => pack.id) : []);
    if (!changes.ownPacks.every((id) => own.has(id))) return false;
  }
  if (Array.isArray(changes.marketPacks) && changes.marketPacks.length) {
    const added = new Set(accountId ? await addedMarketIds(accountId) : []);
    if (!changes.marketPacks.every((id) => added.has(id))) return false;
  }
  if (changes.judging) return !!accountId && (await keyed(accountId));
  return true;
}

async function keyed(accountId: string): Promise<boolean> {
  return ((await loadKey(accountId, "jev")) ?? (await loadKey(accountId, "anthropic"))) !== null;
}

async function change(member: Member, room: Room, changes: Partial<RoomSettings>): Promise<Refusal | void> {
  if (!isHost(member, room)) return "not-host";
  if (room.dive) return;
  if (!(await allowed(member.accountId, changes))) return "bad-settings";
  // The host may have left while the database was asked. The settings are read only now, so that two changes sent close together both count.
  if (places.get(member) !== room || room.dive) return;
  const old = room.settings;
  const settings: RoomSettings = {
    mode: changes.mode ?? old.mode,
    air: changes.air ?? (changes.mode ? defaultAir(changes.mode, member.language) : old.air),
    hearts: changes.hearts ?? old.hearts,
    builtIn: changes.builtIn ?? old.builtIn,
    ownPacks: changes.ownPacks ?? old.ownPacks,
    marketPacks: changes.marketPacks ?? old.marketPacks,
    judging: changes.judging ?? old.judging,
  };
  const sound =
    MODES.includes(settings.mode) && Number.isInteger(settings.air) && settings.air >= airRange(settings.mode)[0] && settings.air <= airRange(settings.mode)[1] &&
    HEARTS.includes(settings.hearts) && typeof settings.judging === "boolean" &&
    Array.isArray(settings.builtIn) && new Set(settings.builtIn).size === settings.builtIn.length && settings.builtIn.every((id) => builtInPacks.includes(id)) &&
    Array.isArray(settings.ownPacks) && new Set(settings.ownPacks).size === settings.ownPacks.length &&
    Array.isArray(settings.marketPacks) && new Set(settings.marketPacks).size === settings.marketPacks.length;
  if (!sound) return "bad-settings";
  room.settings = settings;
  // Whoever was ready had agreed to the settings as they were.
  for (const player of room.players) player.ready = false;
  tell(room);
}

/**
 * Marketplace packs are played as last published, so a room plays an update from its next dive. A pack of the host's,
 * or one taken off the marketplace, that is gone by now is left out, and without a key any more the answers are judged only by the
 * pack and kept rulings.
 */
async function start(member: Member, room: Room): Promise<Refusal | void> {
  if (!isHost(member, room)) return "not-host";
  if (room.dive) return;
  if (!diversOf(room).length) return "no-divers";
  if (diversOf(room).some((player) => !player.host && !player.ready)) {
    for (const player of room.players) player.member.send({ type: "called" });
    return;
  }
  // A room may be set up with no pack while the host chooses, but not dive without one.
  if (!room.settings.builtIn.length && !room.settings.ownPacks.length && !room.settings.marketPacks.length) return "no-packs";
  const { accountId } = member;
  const own = accountId ? (await Promise.all(room.settings.ownPacks.map((id) => loadPack(accountId, id)))).filter((pack) => pack !== null) : [];
  const market = accountId ? await loadAddedPacks(accountId, room.settings.marketPacks) : [];
  const judgeAs = accountId && room.settings.judging && (await keyed(accountId)) ? accountId : null;
  if (places.get(member) !== room || room.dive) return;
  const stillThere = new Set(market.map((pack) => pack.id));
  room.settings = { ...room.settings, ownPacks: own.map((pack) => pack.id), marketPacks: room.settings.marketPacks.filter((id) => stillThere.has(id)), judging: judgeAs !== null };
  const chosen = new Map([...[...builtIn].filter(([id]) => room.settings.builtIn.includes(packOf(id))), ...buildIndex(own, OWN), ...buildIndex(market, MARKET)]);
  const { mode } = room.settings;
  const index = mode === "swarm" ? playable(chosen, "swarm") : enoughFor(playable(chosen, "normal"), diversOf(room).length);
  if (!index.size) return "no-prompts";
  room.last = null;
  const order = shuffle(diversOf(room).map((player) => player.id));
  const ended = (divers: Finish[]) => {
    room.dive = null;
    room.last = { mode, divers };
    for (const player of room.players) {
      player.ready = false;
      // Only a dive with divers in it has an end screen.
      player.reading = divers.length > 0;
    }
    tell(room);
  };
  // A swarm is judged by the packs alone.
  if (mode === "swarm") {
    room.dive = new Swarm({ index, prompts: unasked(room, index, DIVE_PROMPTS), order, air: room.settings.air, clock, heard, changed: () => tell(room), ended });
    return room.dive.start();
  }
  room.dive = new Dive({
    mode,
    index,
    // "Longest" and "chaos" go on until the prompts run out.
    prompts: unasked(room, index, mode === "deepest" ? DIVE_PROMPTS : index.size),
    order,
    air: room.settings.air,
    barFull: BAR_FULL[room.settings.hearts],
    // A host who leaves takes their key with them.
    live: (entry, typed) => judgeLive(entry, typed, isHost(member, room) ? judgeAs : null),
    heard,
    clock,
    changed: () => tell(room),
    ended,
  });
  room.dive.start();
}

/** A dive the host ends has no ending and nobody wins it: everyone is back in the room, not ready. */
function end(member: Member, room: Room) {
  if (!isHost(member, room) || !room.dive) return;
  room.dive.close();
  room.dive = null;
  for (const player of room.players) player.ready = false;
  log(room, room.players.find((player) => player.member === member)!, "ended the dive");
  tell(room);
}

/** The prompts of a dive: first those the room has not been asked yet, then, once they run out, those it has. */
function unasked(room: Room, index: PromptIndex, count: number): GamePrompt[] {
  const asked = (yes: boolean) => new Map([...index].filter(([id]) => room.asked.has(id) === yes));
  const fresh = pickPrompts(asked(false), count);
  return fresh.length < count ? [...fresh, ...pickPrompts(asked(true), count - fresh.length)] : fresh;
}

/**
 * The crown passes to `player`, who may talk again if they were muted. The host's own packs, those they added and their judge go
 * with the old host, and without them whoever was ready had agreed to other settings.
 */
function pass(room: Room, player: Player) {
  for (const one of room.players) one.host = one === player;
  player.ready = false;
  player.muted = false;
  const { ownPacks, marketPacks, judging } = room.settings;
  if (ownPacks.length || marketPacks.length || judging) {
    room.settings = { ...room.settings, ownPacks: [], marketPacks: [], judging: false };
    for (const one of room.players) one.ready = false;
  }
}

function crown(member: Member, room: Room, id: number) {
  const player = room.players.find((one) => one.id === id);
  if (!isHost(member, room) || !player || player.member === member) return;
  pass(room, player);
  tell(room);
}

/**
 * Between dives a player becomes a ghost, or a diver again while a place is free, with their lantern out. The host may
 * make another player, `id`, a ghost, but not a diver: that is theirs to choose.
 */
function haunt(member: Member, room: Room, ghost: boolean, id?: number): Refusal | void {
  const self = room.players.find((one) => one.member === member)!;
  const player = id === undefined ? self : room.players.find((one) => one.id === id);
  if (!player || (player !== self && (!self.host || !ghost))) return;
  if (room.dive || player.ghost === ghost) return;
  if (ghost && room.players.length - diversOf(room).length >= MAX_GHOSTS) return "ghosts-full";
  if (!ghost && diversOf(room).length >= MAX_PLAYERS) return "no-place";
  player.ghost = ghost;
  player.ready = false;
  log(room, player, !ghost ? "became a diver" : player === self ? "became a ghost" : "was made a ghost");
  tell(room);
}

/** Between dives a player may put on another suit. */
function dress(member: Member, room: Room, suit: number) {
  const player = room.players.find((one) => one.member === member)!;
  if (room.dive || !isSuit(suit) || player.suit === suit) return;
  player.suit = suit;
  tell(room);
}

function seen(member: Member, room: Room) {
  const player = room.players.find((one) => one.member === member)!;
  if (!player.reading) return;
  player.reading = false;
  tell(room);
}

/**
 * The player's language changes. The host can choose only among the built-in packs of their language, so a room of theirs
 * that plays none of them plays all of them instead, as a new room would.
 */
function speak(member: Member, room: Room | undefined, language: unknown) {
  if (!isLanguage(language)) return;
  member.language = language;
  if (!room || room.dive || !isHost(member, room)) return;
  const theirs = packsIn[language] ?? [];
  const { builtIn } = room.settings;
  if (!builtIn.length || builtIn.some((id) => theirs.includes(id))) return;
  room.settings = { ...room.settings, builtIn: theirs };
  for (const player of room.players) player.ready = false;
  tell(room);
}

/** The host stops another player talking to the room, or lets them again. */
function mute(member: Member, room: Room, id: number, muted: boolean) {
  const player = room.players.find((one) => one.id === id);
  if (!isHost(member, room) || !player || player.member === member) return;
  player.muted = muted;
  tell(room);
}

function farewell(room: Room, id: number, how: Gone) {
  for (const { member } of room.players) member.send({ type: "gone", id, how });
}

/**
 * In a dive, what names an answer nobody has taken yet is refused, so that nobody is told one; in a swarm, what names any
 * answer to the prompt. The words are not logged.
 */
function chat(member: Member, room: Room, text: unknown): Refusal | void {
  const player = room.players.find((one) => one.member === member)!;
  const said = String(text ?? "").normalize("NFC").replace(/\s+/g, " ").trim().slice(0, CHAT_MAX).trim();
  const now = clock.now();
  if (!said || now - (player.chatted ?? -Infinity) < CHAT_EVERY * 1000) return;
  if (player.muted) return "muted";
  if (room.dive?.gives(said)) return "gives-answer";
  player.chatted = now;
  for (const { member } of room.players) member.send({ type: "chat", id: player.id, text: said });
}

/** One banned cannot come back while the room lasts. */
function remove(member: Member, room: Room, id: number, ban: boolean) {
  const player = room.players.find((one) => one.id === id);
  if (!isHost(member, room) || !player || player.member === member) return;
  if (ban) for (const mark of marks(player.member)) room.banned.add(mark);
  room.players = room.players.filter((one) => one !== player);
  places.delete(player.member);
  player.member.send({ type: "removed", banned: ban });
  log(room, player, ban ? "was banned by the host" : "was removed by the host");
  farewell(room, player.id, ban ? "banned" : "removed");
  room.dive?.drop(player.id);
  tell(room);
}

/** Seconds a player whose connection closed keeps their place in the room, for their page to connect again and take it back. */
export const AWAY_SECONDS = 30;
const away = new Map<Member, Timer>();

/** The connection closed, with this WebSocket close code: the player leaves the room unless they are back in time. */
export function lost(member: Member, code?: number) {
  member.closed = true;
  const room = places.get(member);
  if (!room) return;
  const player = room.players.find((one) => one.member === member)!;
  log(room, player, `lost their connection (close code ${code ?? "none"}${room.dive ? ", in a dive" : ""}), their place is kept ${AWAY_SECONDS} s`);
  away.set(
    member,
    setTimeout(() => {
      log(room, player, `did not come back within ${AWAY_SECONDS} s`);
      leave(member);
    }, AWAY_SECONDS * 1000),
  );
}

/** Whether the Discord channel the game is open in, by Discord's id for that launch of the game, has a room. */
export function channelHasRoom(instance: string): boolean {
  const code = channels.get(instance);
  return !!code && rooms.has(code);
}

/** The channel's room is the one its first player opened. */
async function channel(member: Member, message: Extract<ClientMessage, { type: "channel" }>): Promise<Refusal | void> {
  const instance = String(message.instance ?? "");
  const open = () => {
    const code = channels.get(instance);
    return code && rooms.has(code) ? code : undefined;
  };
  if (!instance) return "no-room";
  const code = open();
  if (code) return enter(member, message, code);
  const settings = await remembered(member, message.settings);
  if (places.has(member) || member.closed) return;
  // Another player in the channel may have opened its room meanwhile.
  const opened = open();
  if (opened) return enter(member, message, opened);
  const refusal = enter(member, message, { settings });
  if (!refusal) channels.set(instance, places.get(member)!.code);
  return refusal;
}

/**
 * A page whose connection closed takes its player's place back. If the room is not there, the server has started
 * again since (a new version of the game): the first player back opens it again under its code, without the dive
 * that was under way, and the others join it as they come back.
 */
async function back(member: Member, message: Extract<ClientMessage, { type: "back" }>): Promise<Refusal | void> {
  const code = String(message.code ?? "").trim().toUpperCase();
  const room = rooms.get(code);
  if (room) {
    // The server may not have noticed yet that the old connection closed: the browser's cookie says whose place it is.
    const player = room.players.find((one) => one.id === message.id && one.member.browser === member.browser);
    return player ? retake(member, room, player) : enter(member, message, code);
  }
  if (code.length !== ROOM_CODE_LENGTH || [...code].some((letter) => !LETTERS.includes(letter))) return "no-room";
  const settings = await remembered(member, message.settings);
  if (places.has(member) || member.closed) return;
  // Another player may have opened it again meanwhile.
  return enter(member, message, rooms.has(code) ? code : { code, settings });
}

/** A new connection takes the place a player kept in the room, as it was: host, ghost, suit and all. */
function retake(member: Member, room: Room, player: Player) {
  clearTimeout(away.get(player.member));
  away.delete(player.member);
  places.delete(player.member);
  player.member = member;
  places.set(member, room);
  log(room, player, "came back");
  tell(room);
}

/** When the host goes, the crown passes to the player after them. When the last player goes, so does the room. */
export function leave(member: Member) {
  clearTimeout(away.get(member));
  away.delete(member);
  const room = places.get(member);
  if (!room) return;
  places.delete(member);
  const at = room.players.findIndex((player) => player.member === member);
  const [gone] = room.players.splice(at, 1);
  log(room, gone!, "left");
  if (!room.players.length) {
    rooms.delete(room.code);
    for (const [instance, code] of channels) if (code === room.code) channels.delete(instance);
    return room.dive?.close();
  }
  farewell(room, gone!.id, "left");
  if (gone!.host) pass(room, room.players[at % room.players.length]!);
  room.dive?.drop(gone!.id);
  tell(room);
}

/** A message that makes no sense where it arrives is ignored. */
export async function receive(member: Member, text: string) {
  let message: ClientMessage;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  if (message?.type === "ping") return member.send({ type: "pong" });
  const room = places.get(member);
  if (message?.type === "language") return speak(member, room, message.language);
  const refuse = (reason: Refusal | void) => reason && member.send({ type: "refused", reason });
  if (message?.type === "create" && !room) {
    const settings = await remembered(member, message.settings);
    // The player may have made or joined a room, or gone, while the database was asked.
    if (!places.has(member) && !member.closed) refuse(enter(member, message, { settings }));
  }
  else if (message?.type === "join" && !room) refuse(enter(member, message, String(message.code ?? "")));
  else if (message?.type === "back" && !room) refuse(await back(member, message));
  else if (message?.type === "channel" && !room) refuse(await channel(member, message));
  else if (message?.type === "settings" && room) refuse(await change(member, room, message.settings ?? {}));
  else if (message?.type === "start" && room) refuse(await start(member, room));
  else if (message?.type === "end" && room) end(member, room);
  else if (message?.type === "host" && room) crown(member, room, message.id);
  else if (message?.type === "remove" && room) remove(member, room, message.id, message.ban === true);
  else if (message?.type === "mute" && room) mute(member, room, message.id, message.muted === true);
  else if (message?.type === "chat" && room) refuse(chat(member, room, message.text));
  else if (message?.type === "suit" && room) dress(member, room, message.suit);
  else if (message?.type === "seen" && room) seen(member, room);
  else if (message?.type === "ghost" && room) refuse(haunt(member, room, message.ghost === true, message.id));
  else if ((message?.type === "typing" || message?.type === "answer" || message?.type === "out") && room?.dive) {
    const id = room.players.find((player) => player.member === member)!.id;
    // In a swarm nobody sees what the others type, and the air runs out for everyone at once.
    if (room.dive instanceof Swarm) {
      if (message.type === "answer") room.dive.answer(id, message.text);
    } else if (message.type === "typing") room.dive.type(id, message.text);
    else if (message.type === "out") room.dive.out(id, message.text);
    else await room.dive.answer(id, message.text);
  } else if (message?.type === "ready" && room) {
    const player = room.players.find((player) => player.member === member)!;
    // The host has no ready of their own: starting the game is it. A ghost has none either.
    if (player.host || player.ghost || room.dive) return;
    player.ready = message.ready === true;
    tell(room);
  } else if (message?.type === "leave") leave(member);
}
