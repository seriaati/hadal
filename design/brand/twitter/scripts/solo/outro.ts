// Injected into the running game, to fit a short clip: the swarm's air is cut down (its gauge drawn full at the start),
// "Time's up" stands for less, and soon after the last answer is played back the playback is held there and the end
// screen's dim laid over it, then the title's wordmark with the site's address.
import { SWARM_PAUSE, SWARM_STEP } from "../../../../../src/shared/room";
import { FONTS, drawText, measure } from "../../../../../src/web/pixel/font";
import { dither, hash, type Frame, type Light } from "../../../../../src/web/pixel/frame";

const AIR = 10;
const PAUSE = 1;
/** Seconds the last answer stands before the dim. */
const HOLD = 0.45;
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

const hadal = (window as any).hadal;
const scene = hadal.scene;
const display = hadal.display;
const present = display.present.bind(display);
const draw = scene.draw.bind(scene);
let asked: number | null = null;
let shortened = false;
let start: number | null = null;
let hold = 0;
(window as any).outro = {
  askedAt: () => asked,
  started: () => start !== null,
  since: () => (start === null ? 0 : performance.now() / 1000 - start),
};

// Scene.full is private: an own property stands in for it, so the gauge reads full at AIR.
scene.full = () => AIR;
// Drawing comes after the tick, so the first frame of the prompt already shows the shorter air.
scene.draw = (...args: unknown[]) => {
  const game = hadal.game;
  if (game.phase === "ask" && asked === null) {
    asked = Date.now() / 1000;
    game.air = AIR;
  }
  if (game.swarm?.spentAt != null && !shortened) {
    game.swarm.spentAt -= SWARM_PAUSE - PAUSE;
    shortened = true;
  }
  return draw(...args);
};

display.present = (frame: Frame, lights: Light[]) => {
  const game = hadal.game;
  const played = game.swarm?.played;
  const now = performance.now() / 1000;
  if (start === null && game.phase === "verdict" && played) {
    const end = played.scored.length * SWARM_STEP + HOLD;
    if (game.phaseTime >= end) {
      start = now;
      hold = end;
    }
  }
  if (start === null) return present(frame, lights);
  // Held short of the playback's end, which would move on to the ascent.
  game.phaseTime = hold;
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
