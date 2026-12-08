import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";

// Plays one swarm prompt in a room of four against a dev server: the host is a headless Chrome page whose frames and
// sound are recorded in real time, the three guests are bare WebSocket clients. The prompt must be a built-in pack's
// (PACK) that the server loaded at start-up. Exits with 3 when the host's answers would not be played back last.
// Usage: bun record.ts [game url] [out.mp4]
const HERE = import.meta.dir;
const GAME = process.argv[2] ?? "http://localhost:3000";
const OUT = process.argv[3] ?? `${homedir()}/Downloads/hadal-clip.mp4`;
const [WIDTH, HEIGHT] = [1280, 720];
const PACK = "genshin-demo";
const AIR = 17;
/** Seconds of the room shown before the prompt, and of the end card. */
const LEAD_IN = 1.5;
const OUTRO_SECONDS = 3.2;

/** By their numbers in src/shared/suits.ts. */
const SUITS = { captain: 23, jellyfish: 18, shark: 26, nautilus: 32 };
// [answer, seconds of thought before typing it]. Signora is not playable.
const HOST: [string, number][] = [
  ["Furina", 1.0], ["Neuvillette", 0.9], ["Yelan", 1.0], ["Signora", 1.4],
  ["Kaveh", 1.2], ["Mika", 1.5], ["Aloy", 1.8], ["Ifa", 1.6],
];
// [answer, seconds after the prompt is asked]. Paimon is not playable.
const GUESTS: { nickname: string; suit: number; answers: [string, number][] }[] = [
  { nickname: "kelp", suit: SUITS.jellyfish, answers: [["Hu Tao", 2.0], ["Zhongli", 4.1], ["Venti", 6.5], ["Paimon", 9.8], ["Klee", 12.4]] },
  { nickname: "coral", suit: SUITS.nautilus, answers: [["Raiden", 2.8], ["Furina", 5.0], ["Nahida", 7.7], ["Kazuha", 10.9], ["Bennett", 14.2]] },
  { nickname: "abyss", suit: SUITS.shark, answers: [["Xiangling", 3.5], ["Diluc", 6.0], ["Childe", 8.8], ["Navia", 11.5], ["Sucrose", 15.0]] },
];

// Copies every node's sound that reaches the speakers into a stream a MediaRecorder can take; and, once the end card
// begins (`freezeRoom`), drops the room's updates so the room stays as it was under the dim.
const PRELUDE = `localStorage.setItem("hadal.glow", "high");
localStorage.setItem("hadal.suit", "${SUITS.captain}");
localStorage.setItem("hadal.suits", "[${SUITS.captain}]");
(() => {
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    const out = connect.call(this, to, ...rest);
    if (to instanceof AudioDestinationNode) {
      window.tap ??= this.context.createMediaStreamDestination();
      connect.call(this, window.tap, ...rest);
    }
    return out;
  };
  const listen = WebSocket.prototype.addEventListener;
  WebSocket.prototype.addEventListener = function (type, listener, ...rest) {
    if (type !== "message") return listen.call(this, type, listener, ...rest);
    return listen.call(this, type, (event) => {
      if (window.freezeRoom && String(event.data).startsWith('{"type":"room"')) return;
      listener.call(this, event);
    }, ...rest);
  };
})();`;

await $`bun build ${HERE}/outro.ts --outfile=${tmpdir()}/hadal-outro.js --format=iife`.quiet();
const outro = await Bun.file(`${tmpdir()}/hadal-outro.js`).text();

const profile = await mkdtemp(`${tmpdir()}/hadal-chrome-`);
const port = 9335;
const flags = [
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  "--autoplay-policy=no-user-gesture-required", "--mute-audio", "--lang=en-US",
];
const chrome = Bun.spawn(["google-chrome", "--headless=new", ...flags, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
let address: string | undefined;
while (!address) {
  address = await fetch(`http://127.0.0.1:${port}/json/version`).then((res) => res.json() as Promise<{ webSocketDebuggerUrl: string }>).then((v) => v.webSocketDebuggerUrl).catch(() => undefined);
  if (!address) await Bun.sleep(100);
}
const devtools = new WebSocket(address);
await new Promise((open) => devtools.addEventListener("open", open, { once: true }));
let id = 0;
const replies = new Map<number, (message: any) => void>();
const frames: { at: number; data: string }[] = [];
let sessionId = "";
const send = (method: string, params: object = {}, session?: string) =>
  new Promise<any>((answer, fail) => {
    replies.set(++id, (message) => (message.error ? fail(new Error(`${method}: ${message.error.message}`)) : answer(message.result)));
    devtools.send(JSON.stringify({ id, method, params, sessionId: session }));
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
devtools.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id) return replies.get(message.id)?.(message);
  if (message.method !== "Page.screencastFrame") return;
  frames.push({ at: message.params.metadata.timestamp, data: message.params.data });
  void to("Page.screencastFrameAck", { sessionId: message.params.sessionId });
});
const key = async (name: string) => {
  for (const type of ["keyDown", "keyUp"]) await to("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: name === "Enter" ? 13 : 0 });
};

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
await to("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
await to("Page.enable");
await to("Page.bringToFront");
await to("Page.addScriptToEvaluateOnNewDocument", { source: PRELUDE });
await to("Page.navigate", { url: GAME });
await until("!!window.hadal");
await Bun.sleep(2500);
await run(`document.querySelector(".dev")?.remove()`);
await run(outro);
await key("Shift"); // wakes the sound
await until("!!window.tap");

// The host makes the room, as screens.ts in design/brand does.
await run(`hadal.multiplayer.show()`);
await run(`hadal.ui.top().rows.flat().find((row) => row.id === "create").press()`);
await Bun.sleep(300);
await run(`hadal.ui.controls.get("name").value = "marlin"`);
await run(`hadal.ui.top().rows.flat().find((row) => row.id === "enter").press()`);
await until(`!!hadal.room.view`);
const code = await run<string>(`hadal.room.view.code`);

type Guest = { socket: WebSocket; nickname: string; view: any };
const guests: Guest[] = [];
for (const { nickname, suit } of GUESTS) {
  const socket = new WebSocket(`${GAME.replace("http", "ws")}/api/room`, { headers: { Cookie: "language=en" } } as any);
  const guest: Guest = { socket, nickname, view: null };
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.type === "room") guest.view = message.room;
    if (message.type === "refused") console.log(`${nickname} refused: ${message.reason}`);
  });
  await new Promise((open) => socket.addEventListener("open", open, { once: true }));
  socket.send(JSON.stringify({ type: "join", code, nickname, suit }));
  guests.push(guest);
  await Bun.sleep(700);
}
const say = (guest: Guest, message: object) => guest.socket.send(JSON.stringify(message));
await run(`hadal.room.send({ type: "settings", settings: { mode: "swarm", air: ${AIR}, builtIn: [${JSON.stringify(PACK)}] } })`);
for (const guest of guests) say(guest, { type: "ready", ready: true });
await Bun.sleep(600);
say(guests[0]!, { type: "chat", text: "gl everyone" });

await run(`(() => {
  window.chunks = [];
  window.recorder = new MediaRecorder(tap.stream, { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 256000 });
  recorder.ondataavailable = (event) => chunks.push(event.data);
  recorder.onstart = () => (window.heardFrom = Date.now() / 1000);
  recorder.start(1000);
})()`);
await to("Page.startScreencast", { format: "png", everyNthFrame: 1 });
await Bun.sleep(LEAD_IN * 1000 + 800);
await run(`hadal.room.send({ type: "start" })`);
await until(`outro.askedAt() !== null`);
// Divers all at 0 m are played back in an order drawn at random: the host's answers, the deepest, are kept for last.
if (!(await run<boolean>(`hadal.room.view.swarm.order.at(-1) === hadal.room.view.you`))) {
  console.log("host not last: drawn again");
  for (const guest of guests) guest.socket.close();
  chrome.kill();
  await chrome.exited;
  await rm(profile, { recursive: true, force: true });
  process.exit(3);
}
await run(`document.querySelector(".keys").focus()`);

const random = (() => {
  let seed = 11;
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
})();
const guestsAnswer = Promise.all(
  GUESTS.map(async ({ answers }, i) => {
    let at = 0;
    for (const [text, when] of answers) {
      await Bun.sleep((when - at) * 1000);
      at = when;
      say(guests[i]!, { type: "answer", text });
    }
  }),
);
for (const [answer, think] of HOST) {
  await Bun.sleep(think * 1000);
  for (const letter of answer) {
    await to("Input.insertText", { text: letter });
    await Bun.sleep(55 + random() * 40);
  }
  await Bun.sleep(80 + random() * 60);
  await key("Enter");
}
await guestsAnswer;
console.log(`host's last answer at ${(Date.now() / 1000 - (await run<number>("outro.askedAt()"))).toFixed(1)} s of ${AIR}`);
// One of the others wonders at the host's gems as they are played back. A line naming an answer would be refused.
await until(`hadal.room.view?.swarm?.phase === "playback" && hadal.room.view.swarm.showing === hadal.room.view.swarm.order.at(-1)`);
await Bun.sleep(2300);
say(guests[2]!, { type: "chat", text: "wait how??" });
await until("outro.started()");
await until(`outro.since() > ${OUTRO_SECONDS + 0.3}`);
await to("Page.stopScreencast");
const askedAt = await run<number>("outro.askedAt()");
const heardFrom = await run<number>("heardFrom");
const outroAt = await run<number>(`Date.now() / 1000 - outro.since()`);
const order = await run<string[]>(`hadal.room.view.swarm.order.map((id) => hadal.room.view.players.find((p) => p.id === id).nickname)`);
const audio = await run<string>(`new Promise((done) => {
  recorder.onstop = async () => {
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    done(btoa(text));
  };
  recorder.stop();
})`);
for (const guest of guests) {
  say(guest, { type: "leave" });
  guest.socket.close();
}
chrome.kill();
await chrome.exited;
await rm(profile, { recursive: true, force: true });

const work = await mkdtemp(`${tmpdir()}/hadal-frames-`);
await Bun.write(`${work}/audio.webm`, Buffer.from(audio, "base64"));
const begin = askedAt - LEAD_IN;
const end = outroAt + OUTRO_SECONDS;
const kept = frames.filter((frame, i) => (frames[i + 1]?.at ?? Infinity) > begin && frame.at < end);
const list = await Promise.all(
  kept.map(async (frame, i) => {
    const name = `${work}/${String(i).padStart(5, "0")}.png`;
    await Bun.write(name, Buffer.from(frame.data, "base64"));
    const from = Math.max(frame.at, begin);
    const until = Math.min(kept[i + 1]?.at ?? end, end);
    return `file '${name}'\nduration ${(until - from).toFixed(4)}`;
  }),
);
await Bun.write(`${work}/frames.txt`, `${list.join("\n")}\nfile '${work}/${String(kept.length - 1).padStart(5, "0")}.png'\n`);
const length = end - begin;
const skip = begin - heardFrom;
await $`ffmpeg -y -loglevel error -f concat -safe 0 -i ${work}/frames.txt -i ${work}/audio.webm -filter_complex ${`[0:v]fps=60,format=yuv420p[v];[1:a]atrim=start=${skip.toFixed(3)},asetpts=PTS-STARTPTS,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,afade=t=in:d=0.1,afade=t=out:st=${(length - 2).toFixed(2)}:d=2[a]`} -map [v] -map [a] -t ${length.toFixed(3)} -c:v libx264 -preset slow -crf 16 -profile:v high -pix_fmt yuv420p -maxrate 12M -bufsize 24M -g 120 -c:a aac -b:a 192k -ar 48000 -movflags +faststart ${OUT}`;
const gaps = kept.filter((frame, i) => (kept[i + 1]?.at ?? frame.at) - frame.at > 0.025).length;
await rm(work, { recursive: true, force: true });
console.log(JSON.stringify({ out: OUT, length: length.toFixed(2), fps: (kept.length / length).toFixed(1), gaps, playbackOrder: order, outroAt: (outroAt - begin).toFixed(2) }));
