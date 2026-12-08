// Injected into the host's page of a room swarm: soon after the last diver's answers have been played back, the room is
// held as it is (its updates dropped) and the end screen's dim laid over it, then the title's wordmark with the site's address.
import { SWARM_STEP } from "../../../../../src/shared/room";
import { FONTS, drawText, measure } from "../../../../../src/web/pixel/font";
import { dither, hash, type Frame, type Light } from "../../../../../src/web/pixel/frame";

/** Seconds the last answer stands before the dim. */
const HOLD = 0.5;
const FADE = 0.45;
const LOGO_AT = 0.5;
const LOGO_REVEAL = 0.45;
const SITE = "hadal.seria.moe";

// Ending.dark from src/web/pixel/ending.ts, which is private there.
function dark(frame: Frame, fade: number, time: number) {
  const { width: W, height: H } = frame;
  frame.block = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) if (fade >= 1 || dither(x, y, fade)) frame.put(x, y, dither(x, y, 0.5 + 0.5 * Math.abs(y / H - 0.4)) ? 0 : 1);
  }
  for (let i = 0; i < (W * H) / 160; i++) {
    const k = hash(i, 7);
    const x = Math.floor(hash(i, 1) * W + Math.sin(time * 0.4 + k * 20) * 1.5);
    const y = Math.floor((hash(i, 2) * H + time * (2 + k * 4)) % H);
    if (fade >= 1 || dither(x, y, fade)) frame.put(x, y, k < 0.22 ? 4 : 3);
  }
  frame.block = -1;
}

const page = window as any;
const hadal = page.hadal;
const display = hadal.display;
const present = display.present.bind(display);
let asked: number | null = null;
let lastShowing: number | null = null;
let start: number | null = null;
page.outro = {
  askedAt: () => asked,
  started: () => start !== null,
  since: () => (start === null ? 0 : performance.now() / 1000 - start),
};

display.present = (frame: Frame, lights: Light[]) => {
  const swarm = hadal.room.view?.swarm;
  const now = performance.now() / 1000;
  if (asked === null && swarm?.phase === "typing") asked = Date.now() / 1000;
  if (start === null && swarm?.phase === "playback" && swarm.showing === swarm.order.at(-1)) {
    lastShowing ??= now;
    const diver = swarm.divers.find((one: { id: number }) => one.id === swarm.showing);
    if (now - lastShowing >= swarm.lead + (diver?.scored?.length ?? 0) * SWARM_STEP + HOLD) {
      start = now;
      page.freezeRoom = true;
    }
  }
  if (start === null) return present(frame, lights);
  const since = now - start;
  const fade = Math.min(1, since / FADE);
  dark(frame, fade, now);
  const shown = lights.map((light) => ({ ...light, strength: light.strength * (1 - fade) }));
  const { width: W, height: H } = frame;
  const huge = FONTS.huge;
  const logoY = Math.round(H / 2 - huge.height / 2 - 8);
  const share = (since - LOGO_AT) / LOGO_REVEAL;
  if (share > 0) {
    frame.veil = share >= 1 ? null : (x, y) => !dither(x, y, share);
    frame.emit = 110;
    drawText(frame, huge, "HADAL", Math.round((W - measure(huge, "HADAL")) / 2), logoY, (row: number) => (row < huge.height * 0.3 ? 16 : row < huge.height * 0.8 ? 15 : 14));
    frame.emit = 0;
    drawText(frame, FONTS.medium, SITE, Math.round((W - measure(FONTS.medium, SITE)) / 2), logoY + huge.height + 12, 7);
    frame.veil = null;
  }
  present(frame, shown);
};
