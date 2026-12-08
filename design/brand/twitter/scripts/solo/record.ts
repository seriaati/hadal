import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";

// Plays one swarm prompt in headless Chrome against `bun dev`, with the prompt and its verdicts served from here (nothing
// reaches the server's counts), and records the frames and the game's own sound in real time. The air and the pauses
// are cut short in outro.ts, to fit a short clip. Usage: bun record.ts [game url] [out.mp4]
const HERE = import.meta.dir;
const GAME = process.argv[2] ?? "http://localhost:3000";
const OUT = process.argv[3] ?? `${homedir()}/Downloads/hadal-clip.mp4`;
const [WIDTH, HEIGHT] = [1280, 720];
const OUTRO_SECONDS = 3.2;

const PROMPT = { id: "ionia", text: "Name a League of Legends champion from Ionia (to 2025)", pack: "League of Legends" };
const TIER_POINTS = { common: 10, familiar: 30, uncommon: 60, rare: 85, gem: 100 } as const;
const IONIA: Record<string, keyof typeof TIER_POINTS> = {
  Yasuo: "common", "Lee Sin": "common", "Master Yi": "common", Ahri: "common",
  Zed: "familiar", Akali: "familiar", Irelia: "familiar", Shen: "familiar", Yone: "familiar",
  Karma: "uncommon", Wukong: "uncommon", Kennen: "uncommon", Syndra: "uncommon", Jhin: "uncommon", Varus: "uncommon",
  Xayah: "uncommon", Rakan: "uncommon", Kayn: "uncommon", Sett: "uncommon",
  Lillia: "rare", Hwei: "rare", Yunara: "rare", Udyr: "rare", Riven: "rare",
  Ivern: "gem", Soraka: "gem",
};
// [answer, seconds of thought before typing it]. Garen and Jinx are champions, but not from Ionia.
const PLAY: [string, number][] = [
  ["Yasuo", 0.6], ["Ahri", 0.35], ["Zed", 0.35], ["Garen", 0.5], ["Jhin", 0.45],
  ["Syndra", 0.35], ["Jinx", 0.5], ["Kayn", 0.4], ["Riven", 0.5], ["Ivern", 0.6],
];

function verdict(typed: string) {
  const name = Object.keys(IONIA).find((one) => one.toLowerCase() === typed.trim().toLowerCase());
  return name ? { answer: name, rarity: TIER_POINTS[IONIA[name]!] } : { answer: null, rarity: 0 };
}

// Copies every node's sound that reaches the speakers into a stream a MediaRecorder can take.
const TAP = `(() => {
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    const out = connect.call(this, to, ...rest);
    if (to instanceof AudioDestinationNode) {
      window.tap ??= this.context.createMediaStreamDestination();
      connect.call(this, window.tap, ...rest);
    }
    return out;
  };
})();`;

await $`bun build ${HERE}/outro.ts --outfile=${tmpdir()}/hadal-outro.js --format=iife`.quiet();
const outro = await Bun.file(`${tmpdir()}/hadal-outro.js`).text();

const dir = await mkdtemp(`${tmpdir()}/hadal-chrome-`);
const port = 9334;
const flags = [
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  "--autoplay-policy=no-user-gesture-required", "--mute-audio", "--lang=en-US",
];
const chrome = Bun.spawn(["google-chrome", "--headless=new", ...flags, `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
let address: string | undefined;
while (!address) {
  address = await fetch(`http://127.0.0.1:${port}/json/version`).then((res) => res.json() as Promise<{ webSocketDebuggerUrl: string }>).then((v) => v.webSocketDebuggerUrl).catch(() => undefined);
  if (!address) await Bun.sleep(100);
}
const socket = new WebSocket(address);
await new Promise((open) => socket.addEventListener("open", open, { once: true }));
let id = 0;
const answers = new Map<number, (message: any) => void>();
const frames: { at: number; data: string }[] = [];
let sessionId = "";
const send = (method: string, params: object = {}, session?: string) =>
  new Promise<any>((answer, fail) => {
    answers.set(++id, (message) => (message.error ? fail(new Error(`${method}: ${message.error.message}`)) : answer(message.result)));
    socket.send(JSON.stringify({ id, method, params, sessionId: session }));
  });
const to = (method: string, params: object = {}) => send(method, params, sessionId);
const run = async <T>(expression: string): Promise<T> => {
  const reply = await to("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (reply.exceptionDetails) throw new Error(JSON.stringify(reply.exceptionDetails));
  return reply.result.value;
};
const until = async (expression: string) => {
  while (!(await run<boolean>(expression))) await Bun.sleep(20);
};
const json = (body: unknown) => Buffer.from(JSON.stringify(body)).toString("base64");

socket.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id) return answers.get(message.id)?.(message);
  const { method, params } = message;
  if (method === "Page.screencastFrame") {
    frames.push({ at: params.metadata.timestamp, data: params.data });
    void to("Page.screencastFrameAck", { sessionId: params.sessionId });
  } else if (method === "Fetch.requestPaused") {
    const url = new URL(params.request.url);
    const body = url.pathname === "/api/game" ? { prompts: [PROMPT] } : verdict(JSON.parse(params.request.postData).answer);
    void to("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/json" }], body: json(body) });
  }
});

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
await to("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
await to("Page.enable");
await to("Page.bringToFront");
await to("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("hadal.glow", "high");\n${TAP}` });
await to("Fetch.enable", { patterns: [{ urlPattern: "*/api/game?*swarm=1*" }, { urlPattern: "*/api/answer" }] });
await to("Page.navigate", { url: GAME });
await until("!!window.hadal");
await Bun.sleep(2500);
await run(`document.querySelector(".dev")?.remove()`);
await run(outro);

const key = async (name: string) => {
  for (const type of ["keyDown", "keyUp"]) await to("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: name === "Enter" ? 13 : 0 });
};
await key("Enter"); // opens the single player's panel, and wakes the sound
await Bun.sleep(800);
await until("!!window.tap");
await run(`(() => {
  window.chunks = [];
  window.recorder = new MediaRecorder(tap.stream, { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 256000 });
  recorder.ondataavailable = (event) => chunks.push(event.data);
  recorder.onstart = () => (window.heardFrom = Date.now() / 1000);
  recorder.start(1000);
})()`);
await to("Page.startScreencast", { format: "png", everyNthFrame: 1 });
await Bun.sleep(1000);
await run(`hadal.ui.top().rows.flat().find((row) => row.id === "mode:swarm").press()`);
await until(`hadal.game.phase === "ask"`);

const random = (() => {
  let seed = 7;
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
})();
for (const [answer, think] of PLAY) {
  await Bun.sleep(think * 1000);
  for (const letter of answer) {
    await to("Input.insertText", { text: letter });
    await Bun.sleep(55 + random() * 35);
  }
  await Bun.sleep(60 + random() * 40);
  await key("Enter");
}
console.log(`last answer at ${(Date.now() / 1000 - (await run<number>("outro.askedAt()"))).toFixed(1)} s`);
await until("outro.started()");
await until(`outro.since() > ${OUTRO_SECONDS + 0.3}`);
await to("Page.stopScreencast");
const askedAt = await run<number>("outro.askedAt()");
const heardFrom = await run<number>("heardFrom");
const audio = await run<string>(`new Promise((done) => {
  recorder.onstop = async () => {
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    done(btoa(text));
  };
  recorder.stop();
})`);
const outroAt = await run<number>(`Date.now() / 1000 - outro.since()`);
chrome.kill();
await chrome.exited;
await rm(dir, { recursive: true, force: true });

const work = await mkdtemp(`${tmpdir()}/hadal-frames-`);
await Bun.write(`${work}/audio.webm`, Buffer.from(audio, "base64"));
const end = outroAt + OUTRO_SECONDS;
const kept = frames.filter((frame, i) => (frames[i + 1]?.at ?? Infinity) > askedAt && frame.at < end);
const list = await Promise.all(
  kept.map(async (frame, i) => {
    const name = `${work}/${String(i).padStart(5, "0")}.png`;
    await Bun.write(name, Buffer.from(frame.data, "base64"));
    const from = Math.max(frame.at, askedAt);
    const until = Math.min(kept[i + 1]?.at ?? end, end);
    return `file '${name}'\nduration ${(until - from).toFixed(4)}`;
  }),
);
await Bun.write(`${work}/frames.txt`, `${list.join("\n")}\nfile '${work}/${String(kept.length - 1).padStart(5, "0")}.png'\n`);
const length = end - askedAt;
await $`ffmpeg -y -loglevel error -f concat -safe 0 -i ${work}/frames.txt -i ${work}/audio.webm -filter_complex ${`[0:v]fps=60,format=yuv420p[v];[1:a]atrim=start=${(askedAt - heardFrom).toFixed(3)},asetpts=PTS-STARTPTS,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,afade=t=in:d=0.1,afade=t=out:st=${(length - 2).toFixed(2)}:d=2[a]`} -map [v] -map [a] -t ${length.toFixed(3)} -c:v libx264 -preset slow -crf 16 -profile:v high -pix_fmt yuv420p -maxrate 12M -bufsize 24M -g 120 -c:a aac -b:a 192k -ar 48000 -movflags +faststart ${OUT}`;
await rm(work, { recursive: true, force: true });
console.log(JSON.stringify({ out: OUT, length: length.toFixed(2), fps: (kept.length / length).toFixed(1), outroAt: (outroAt - askedAt).toFixed(2) }));
