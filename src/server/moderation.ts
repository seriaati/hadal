import Anthropic from "@anthropic-ai/sdk";
import type { Pack } from "../shared/types";
import type { Words } from "../shared/words/en";
import { normalize } from "./game";
import { INSTANCE_KEY, INSTANCE_MODEL } from "./research";

// Only words that almost never mean anything else in a trivia pack: "cock" (a bird), "xxx" (Super Bowl XXX) and anatomy
// are left to Claude, which reads them in context. Nothing political: see docs/PACKS.md.
const ENGLISH = new Set([
  "porn", "porno", "pornography", "pornographic", "pornhub", "xvideos", "xhamster", "brazzers", "hentai", "nsfw", "rule34",
  "cumshot", "blowjob", "handjob", "rimjob", "footjob", "titjob", "deepthroat", "dildo", "buttplug", "fleshlight",
  "bukkake", "gangbang", "creampie", "milf", "fellatio", "cunnilingus", "cunt", "twat", "clit", "jizz", "futanari",
  "ahegao", "camgirl", "masturbate", "masturbating", "masturbation", "orgy",
]);
/** In simplified characters, as `normalize` leaves Chinese; matched anywhere, since Chinese is written without spaces. */
const CHINESE = [
  "色情", "黄片", "成人影片", "黄色网站", "做爱", "性交", "口交", "肛交", "手淫", "自慰", "鸡巴", "肏", "屄", "淫秽", "淫荡",
  "乱伦", "轮奸", "援交", "裸照", "骚货", "婊子", "情色", "操你妈",
];

/** Every spelling a pack holds: its name, its prompts and every answer with its aliases. */
const textsOf = (pack: Pack) => [pack.name, ...pack.prompts.flatMap((prompt) => [prompt.text, ...prompt.answers.flatMap((answer) => [answer.text, ...(answer.aliases ?? [])])])];

/** The words of the list the pack holds, as the list writes them. */
export function bannedWords(pack: Pack): string[] {
  const found = new Set<string>();
  for (const text of textsOf(pack)) {
    const words = text.split(/[^\p{L}\p{N}\p{M}]+/u).map(normalize).filter(Boolean);
    // Each word with the next run together too, so that "blow job" is found as "blowjob".
    for (const word of [...words, ...words.slice(1).map((next, i) => words[i]! + next)]) {
      const one = [word, word.replace(/e?s$/, "")].find((form) => ENGLISH.has(form));
      if (one) found.add(one);
    }
    const whole = normalize(text);
    for (const word of CHINESE) if (whole.includes(word)) found.add(word);
  }
  return [...found];
}

/** Why the pack is unfit for the marketplace, in the player's language, or null if it is fit. */
export type Review = (pack: Pack, words: Words) => Promise<string | null>;

/** About 50,000 tokens: a pack larger than this is read in several requests, so none of it goes unread. */
const MAX_REVIEWED = 200_000;
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["fit", "reason"],
  properties: { fit: { type: "boolean" }, reason: { type: "string" } },
};
const SYSTEM = [
  "You review trivia packs before they are published on the marketplace of Hadal, a trivia game anyone may play, children too.",
  "A pack is unfit if its prompts or answers are sexual or pornographic, or are slurs or hate speech.",
  "A pack is fit if such words only appear in their ordinary, innocent sense (a rooster, anatomy in a biology pack, a film title), and politics, history, crime or war are fit subjects.",
  "Answer whether the pack is fit. When it is not, give the reason in one short sentence without a full stop, for its author, in the language you are told.",
].join("\n");

/** The pack as text, in parts of at most `MAX_REVIEWED` characters, each starting with its name. */
function parts(pack: Pack): string[] {
  const head = `Pack name: ${pack.name}\n`;
  const chunks: string[] = [];
  let chunk = head;
  for (const prompt of pack.prompts) {
    const lines = `Prompt: ${prompt.text}\nAnswers: ${prompt.answers.map((answer) => answer.text).join("; ")}\n`;
    if (chunk !== head && chunk.length + lines.length > MAX_REVIEWED) {
      chunks.push(chunk);
      chunk = head;
    }
    chunk += lines;
  }
  return [...chunks, chunk];
}

/** Claude reads the pack on the instance's key. A request that fails lets the pack through, as no key at all does. */
export const reviewWithClaude: Review = async (pack, words) => {
  const client = new Anthropic({ apiKey: INSTANCE_KEY });
  for (const part of parts(pack)) {
    let message: Anthropic.Message;
    try {
      message = await client.messages.create({
        model: INSTANCE_MODEL,
        max_tokens: 4000,
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: "user", content: `Give the reason in ${words.name}.\n\n${part}` }],
      });
    } catch (error) {
      console.error(`the marketplace review failed: ${(error as { status?: number }).status ?? (error as Error).name}`);
      return null;
    }
    if (message.stop_reason === "refusal") return words.market.declinedReview;
    const written = message.content.find((block) => block.type === "text");
    if (message.stop_reason !== "end_turn" || !written) continue;
    const { fit, reason } = JSON.parse(written.text) as { fit: boolean; reason: string };
    if (!fit) return reason;
  }
  return null;
};

/** Why the pack may not be published: the words of the list it holds, or else what Claude found, when the instance has a key. */
export async function moderate(pack: Pack, words: Words, review: Review | null = INSTANCE_KEY ? reviewWithClaude : null): Promise<string[]> {
  const banned = bannedWords(pack);
  if (banned.length) return [words.market.banned(banned)];
  const unfit = await review?.(pack, words);
  return unfit ? [words.market.unfit(unfit)] : [];
}
