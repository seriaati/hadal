import { FONTS, drawText, measure, rise } from "./font";
import { dither, type Frame } from "./frame";

const INSET = 6;
const DASH = 3;
const PAD = 4;

/** While a file is held over the game: the sea dims, a dashed amber edge rims it, and the words say what letting go does. */
export function drawDropHint(frame: Frame, text: string) {
  const { width, height } = frame;
  frame.block = 255;
  const font = FONTS.tiny;
  const textWidth = measure(font, text);
  const textX = Math.round((width - textWidth) / 2);
  const textY = Math.round((height - font.height) / 2);
  // A solid band behind the words, so that the title's words under it do not show through.
  const top = textY - rise(font, text) - PAD;
  const band = (x: number, y: number) => x >= textX - PAD && x < textX + textWidth + PAD && y >= top && y < textY + font.height + PAD;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!band(x, y) && !dither(x, y, 0.6)) continue;
      frame.put(x, y, 0);
      frame.clearFine(x, y);
    }
  }
  frame.block = -1;
  const right = width - 1 - INSET;
  const bottom = height - 1 - INSET;
  for (let x = INSET; x <= right; x++) {
    if (((x - INSET) / DASH) % 2 >= 1) continue;
    frame.put(x, INSET, 15);
    frame.put(x, bottom, 15);
  }
  for (let y = INSET; y <= bottom; y++) {
    if (((y - INSET) / DASH) % 2 >= 1) continue;
    frame.put(INSET, y, 15);
    frame.put(right, y, 15);
  }
  frame.emit = 70;
  drawText(frame, font, text, textX, textY, 16);
  frame.emit = 0;
}
