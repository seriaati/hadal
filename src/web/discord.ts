import { Common, DiscordSDK } from "@discord/embedded-app-sdk";
import { DISCORD_COOKIE, type DiscordEntry } from "../shared/types";

const query = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
/** Discord opens an Activity with `frame_id` in its address; the game opened anywhere else has none. */
export const inDiscord = query.has("frame_id");
/** Discord's id for this launch of the game in a channel, which everyone who opens it there shares. */
export const instanceId = query.get("instance_id") ?? "";

/**
 * Inside Discord the game is in an iframe of another site, where browsers keep only cookies that are SameSite=None and
 * Partitioned (https://discord.com/developers/docs/activities/development-guides/networking#using-cookies).
 */
export const cookieAttributes = inDiscord ? "samesite=none; secure; partitioned" : "samesite=lax";

// Tells the server to set its own cookies that way too.
if (inDiscord) document.cookie = `${DISCORD_COOKIE}=1; path=/; ${cookieAttributes}`;

/** The game's own address. Inside Discord the page's is Discord's proxy, which is no address to give a friend. */
let site = typeof location !== "undefined" ? location.origin : "";
export const siteAddress = () => site;
export const siteHost = () => site.replace(/^https?:\/\//, "");

/** The address the server gives for the game, used inside Discord. */
export function useSite(address: string) {
  if (inDiscord) site = address;
}

let discord: Promise<DiscordSDK> | null = null;

/**
 * Whether Discord shows the game in its small floating window (picture-in-picture). Nothing there can be pressed, as
 * the game never asks Discord for an interactive one: a press takes the player back to the game.
 */
let pip = false;
export const glancing = () => pip;
/** For developer mode, which has no Discord to say so. */
export const setGlancing = (on: boolean) => (pip = on);

/** Shakes hands with the Discord client. */
export function connect(clientId: string) {
  const sdk = new DiscordSDK(clientId);
  discord = sdk.ready().then(() => {
    // Clients older than this event never send it, and stay in the full layout.
    void sdk.subscribe("ACTIVITY_LAYOUT_MODE_UPDATE", ({ layout_mode }) => (pip = layout_mode === Common.LayoutModeTypeObject.PIP)).catch(() => {});
    return sdk;
  });
}

/** Discord blocks other sites in an Activity: a link leaves it only through Discord, which asks the player first. */
export function openLink(url: string) {
  if (discord) void discord.then((sdk) => sdk.commands.openExternalLink({ url }));
  else open(url, "_blank", "noopener");
}

/** Whether Discord lets the page show what the player is doing. */
let presenting = false;

/**
 * Asks Discord who the player is, and signs the page in to their account if one has their Discord. The first time,
 * Discord asks the player to allow it; later it does not ask again.
 */
export async function signInThroughDiscord(): Promise<DiscordEntry | { error: string }> {
  const sdk = await discord!;
  const { code } = await sdk.commands.authorize({ client_id: sdk.clientId, response_type: "code", state: "", prompt: "none", scope: ["identify", "rpc.activities.write"] });
  const res = await fetch("/api/discord/activity", { method: "POST", body: JSON.stringify({ code }) });
  const entry = (await res.json()) as DiscordEntry | { error: string };
  if ("error" in entry) return entry;
  await sdk.commands.authenticate({ access_token: entry.access });
  presenting = true;
  flush();
  return entry;
}

export type Presence = { details: string; state?: string; party?: { id: string; size: [number, number] } };

/** The Game SDK's docs give Discord's limit as 5 updates of the presence in 20 seconds. */
const PRESENCE_EVERY = 4000;
/** Sent with every update: without it Discord restarts the elapsed timer at each one. Milliseconds, as the gateway's activity timestamps are. */
const opened = Date.now();
let wanted: Presence | null = null;
let sent = "";
let cooling = false;

/** What Discord shows the player doing. Called as often as is handy: only a change goes to Discord, and not too often. */
export function present(presence: Presence) {
  wanted = presence;
  if (!cooling) flush();
}

function flush() {
  const text = JSON.stringify(wanted);
  if (!presenting || !wanted || text === sent) return;
  sent = text;
  cooling = true;
  const activity = { type: 0, ...wanted, timestamps: { start: opened } };
  void discord!.then((sdk) => sdk.commands.setActivity({ activity })).catch(() => {});
  setTimeout(() => {
    cooling = false;
    flush();
  }, PRESENCE_EVERY);
}
