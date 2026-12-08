import type { Language } from "./language";

export type Pack = { id: string; name: string; prompts: Prompt[] };
export type Prompt = { id: string; text: string; play?: Play[]; answers: Answer[] };
/**
 * The kinds of play a prompt can be asked in, its `play` naming those it is: "normal" is every mode with one answer to a
 * prompt (single dives, rooms' deepest, longest and chaos, the daily dive), "swarm" is swarm. A prompt without `play` is
 * asked in normal play, and in swarm too when its answers pass `unmarkedPlay` in game.ts.
 */
export const PLAYS = ["normal", "swarm"] as const;
export type Play = (typeof PLAYS)[number];
/**
 * How rare an answer is, from what nearly everyone says first to what almost nobody thinks of, and the
 * points each scores. Every prompt has at least one gem: the most satisfying of its rarest answers.
 */
export const TIERS = { common: 10, familiar: 30, uncommon: 60, rare: 85, gem: 100 } as const;
export type Tier = keyof typeof TIERS;
export type Answer = { text: string; aliases?: string[]; tier: Tier };

/** No spelling in a pack may be longer, or it could not be typed. */
export const MAX_ANSWER_LENGTH = 40;
// A pack's name shares one line of the screen with the round count.
export const MAX_NAME_LENGTH = 24;

/** For an uploaded pack: room for prompts with thousands of answers. */
export const MAX_PACK_BYTES = 5_000_000;
/** As the browser sees it: no prompts or answers. */
export type PackSummary = { id: string; name: string; prompts: number; plays: Record<Play, number> };
export type SystemPackSummary = PackSummary & { language: Language };
/** A player's own pack, with when it was added and last changed (ISO times), and how it was last published, if it is on the marketplace. */
export type OwnPackSummary = PackSummary & { created: string; updated: string; market: { id: string; published: string; language: Language; downloadable: boolean } | null };
/** The marketplace lists the packs published last first, or those the most players added. */
export const MARKET_SORTS = ["new", "used"] as const;
export type MarketSort = (typeof MARKET_SORTS)[number];
/**
 * A pack on the marketplace. `id` is the marketplace's, not its author's pack id. `adds` is how many players added it,
 * `added` whether the player looking did, and `mine` whether they published it. `published` is when it last was (ISO).
 */
export type MarketPackSummary = PackSummary & { author: string; language: Language; downloadable: boolean; adds: number; added: boolean; mine: boolean; published: string };
/**
 * What a month's update of the prompts that grow did to one: the answers it added (in English, or in the language of a
 * pack only it asks), the cut-off it moved, whether it mended the sources, the rows it skipped and why; or why it failed.
 */
export type Updated = { pack: string; prompt: string; text: string; added: string[]; until: [number, number] | null; mended: boolean; skipped: string[]; failed: string | null };
/** A month's update, as `YYYY-MM`, and what it used of the instance's key. */
export type UpdateSummary = {
  month: string;
  prompts: Updated[];
  problems: string[];
  used: { input: number; cacheWrite: number; cacheRead: number; output: number; searches: number };
};

/** A prompt as the browser sees it: no answers. */
export type GamePrompt = { id: string; text: string; pack: string };
/**
 * `answer` is the pack's spelling of a correct answer, or null when wrong. `rarity` is the points of its tier, 0 when
 * wrong. `suit` is the suit the answer unlocks, if any.
 */
export type Verdict = { answer: string | null; rarity: number; suit?: number };

/** `version` changes whenever the game's own code does: an open page that sees a new one offers to update. `daily`: the daily dive is offered. */
/**
 * `discord` is the client id of the instance's Discord app, which the game needs to run as an Activity, and
 * `discordSignIn` whether players may sign in with Discord. `site` is the game's own address, which a link from inside
 * Discord goes to.
 */
export type Config = { devMode: boolean; version: string; daily: boolean; discord: string | null; discordSignIn: boolean; site: string };
/**
 * Who signed in with Discord inside it: `access` lets the page act for them there, and `account` is theirs, or null
 * while they have none linked. `name` is their name on Discord.
 */
export type DiscordEntry = { access: string; account: Account | null; name: string };
/** Set by the page when it runs inside Discord, so the server knows to set its cookies for an iframe of another site. */
export const DISCORD_COOKIE = "discord";

/** How the player stands with today's daily dive: whether they have dived it, and how deep their scored dive went (null until it ends). */
export type DailyStanding = { number: number; dived: boolean; depth: number | null };
/** A daily dive begun on `day`: `scored` only for the player's first of the day; `depth` is that one's, as in `DailyStanding`. */
/** `streak` is how many days in a row, today among them, the player has dived the daily dive. */
export type DailyDive = { day: string; number: number; scored: boolean; depth: number | null; streak: number; prompts: GamePrompt[] };
/** Said once the scored dive's depth is kept: `beaten` is the percent of the day's other divers it went deeper than, or null. */
export type DailyRecorded = { beaten: number | null };

/** A correct answer scores its rarity in points; each point is this many metres. */
export const METERS_PER_POINT = 11;

/** Whose API keys a player may keep: Anthropic's (Claude writes packs and judges answers) and TypeSafe's (Jev judges answers). */
export const PROVIDERS = ["anthropic", "jev"] as const;
export type Provider = (typeof PROVIDERS)[number];
/**
 * Why the last request the live judge made with a key failed: the provider refused the key,
 * it is out of credit or over its rate limit, or no answer came (a timeout, an outage).
 */
export type KeyFailure = "refused" | "limited" | "unanswered";
/**
 * A signed-in player, as the browser sees them. `keys` is which API keys of theirs are kept: the keys themselves stay on the server.
 * `failed` is why the last use of each kept key failed, or null if it worked.
 */
/** `admin` may change the built-in packs. */
/** `suit` is the one worn and `suits` the curated ones unlocked: the colour suits are everyone's. */
/** `discord` is whether a Discord account is linked to it, and `password` whether it has one (one made from Discord has none). */
export type Account = { username: string; admin: boolean; keys: Record<Provider, boolean>; failed: Record<Provider, KeyFailure | null>; suit: number; suits: number[]; discord: boolean; password: boolean };
/** The suits a guest kept in their browser, which come with them into the account they make. */
export type GuestSuits = { suit: number; suits: number[] };
export const MAX_KEY_LENGTH = 300;
export const MAX_TOPIC_LENGTH = 60;
export const MAX_INSTRUCTIONS_LENGTH = 300;
/** How many prompts a player may ask Claude for. A dive asks 10 of them, picked at random. */
export const WRITTEN_PROMPTS = [10, 20, 30, 40, 50];
/** What a player asks Claude for: `instructions` are their own words on top of the game's. */
export type WriteOrder = { topic: string; instructions: string; prompts: number; search: boolean };
/**
 * How a pack Claude is writing stands: `done` prompts of `of` are written, and `spent` dollars of the
 * player's key used so far. `failed` is why it stopped.
 */
export type Writing = { topic: string; done: number; of: number; spent: number; failed?: string };
/** Lower-case letters and digits only: what the pixel fonts can draw. */
export const USERNAME = /^[a-z0-9]{3,16}$/;
export const USERNAME_MAX = 16;
/** A name in a room: letters and digits of any script (and the marks some scripts set on their letters), drawn in the fetched font where the pixel fonts have none. */
export const NICKNAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}]{0,15}$/u;
export const NICKNAME_MAX = 16;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 100;
