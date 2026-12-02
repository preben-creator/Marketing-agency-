// Nattlig test av hørsel og tale for Petter og Eva på telefonen.
//
// Hørsel: hver setning i tools/tale-testbank.json leses opp av flere stemmer med ulik dialekt (OpenAI TTS),
// gjøres om til telefonlyd (8 kHz μ-law, samme omregning som på telefonen, og med litt støy), og skrives ned
// med samme modell og samme ledetekst som i en ekte samtale (lytteOppsett, med det sekretæren nettopp spurte om).
// Tale: Petter og Eva sier setningene med stemmen telefonen bruker (ElevenLabs når ELEVENLABS_API_KEY er satt,
// ellers Puck/Aoede i Gemini Live), lyden går gjennom telefonomregningen, og et
// uavhengig «øre» (whisper-1, uten ledetekst) skriver ned hva det hørte. Slik fant vi 2.12 at å ble uttalt som a.
//
//   npm i --no-save ws
//   OPENAI_API_KEY=... GEMINI_API_KEY=... node tools/test-tale-horsel.mjs [utmappe]
// Skriver rapport.md, funn.json og lydfiler (WAV) til utmappen (standard: taletest/). Koster under én krone.
// Feiler hvis andelen riktige ord er under MIN_HORSEL / MIN_TALE (standard 0,75 og 0,8. Hørselen ligger på 79–86 % i desember 2026, så 0,75 fanger at den blir dårligere; målet er 0,9).
import fs from "node:fs";
import { lytteOppsett, geminiOppsett, pcm24kTilUlaw, EL_STEMME } from "../worker/ringeagent-worker.js";

const NOKKEL = process.env.OPENAI_API_KEY;
if (!NOKKEL) { console.log("Hopper over: OPENAI_API_KEY mangler."); process.exit(0); }
const UT = process.argv[2] || "taletest";
fs.mkdirSync(UT, { recursive: true });
const BANK = JSON.parse(fs.readFileSync(new URL("./tale-testbank.json", import.meta.url)));
const MIN_HORSEL = Number(process.env.MIN_HORSEL) || 0.75;
const MIN_TALE = Number(process.env.MIN_TALE) || 0.8;
const BARE = process.env.BARE || ""; // «horsel» eller «tale» for å kjøre bare den ene delen

// Innringere: stemme + dialekt. Varierer slik at vi ikke bare tester én uttale.
const INNRINGERE = [
  { stemme: "ash", dialekt: "Snakk norsk med bergensk dialekt, som en håndverker i telefonen." },
  { stemme: "coral", dialekt: "Snakk norsk med østlandsk uttale, litt raskt, som i en vanlig telefonsamtale." },
  { stemme: "onyx", dialekt: "Snakk norsk med trøndersk dialekt, rolig." },
];

// ---------- lyd ----------
const ULAW = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff, e = (u >> 4) & 7, m = u & 0x0f, s = (((m << 3) + 0x84) << e) - 0x84;
  ULAW[i] = u & 0x80 ? -s : s;
}
// Telefonlyd (μ-law base64) -> WAV (PCM 16 bit, 8 kHz), med valgfri støy (standardavvik i lineære enheter).
function ulawTilWav(b64, stoy = 0) {
  const u = Buffer.from(b64, "base64");
  const wav = Buffer.alloc(44 + u.length * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + u.length * 2, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(u.length * 2, 40);
  let frø = 12345;
  const tilfeldig = () => { frø = (frø * 1103515245 + 12345) & 0x7fffffff; return frø / 0x7fffffff - 0.5; };
  for (let i = 0; i < u.length; i++) {
    const s = ULAW[u[i]] + (stoy ? Math.round(tilfeldig() * stoy * 3.4) : 0);
    wav.writeInt16LE(Math.max(-32768, Math.min(32767, s)), 44 + i * 2);
  }
  return wav;
}
// PCM 24 kHz (Buffer) -> telefonlyd via samme omregning som workeren, i biter slik den kommer fra Gemini.
function pcmTilTelefon(buf) {
  const st = {}, deler = [];
  for (let i = 0; i < buf.length; i += 9600) deler.push(Buffer.from(pcm24kTilUlaw(buf.subarray(i, i + 9600).toString("base64"), st), "base64"));
  return Buffer.concat(deler).toString("base64");
}

// ---------- OpenAI ----------
async function forsok(f, n = 3) {
  for (let i = 1; ; i++) {
    try { return await f(); } catch (e) { if (i >= n) throw e; await new Promise((r) => setTimeout(r, 1500 * i)); }
  }
}
async function opplesing(tekst, stemme, dialekt) {
  return forsok(async () => {
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { Authorization: `Bearer ${NOKKEL}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: stemme, input: tekst, instructions: dialekt, response_format: "pcm" }),
    });
    if (!r.ok) throw new Error(`TTS ${r.status} ${await r.text()}`);
    return Buffer.from(await r.arrayBuffer());
  });
}
async function skrivNed(wav, modell, prompt) {
  return forsok(async () => {
    const f = new FormData();
    f.append("file", new Blob([wav], { type: "audio/wav" }), "lyd.wav");
    f.append("model", modell);
    f.append("language", "no");
    if (prompt) f.append("prompt", prompt);
    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${NOKKEL}` }, body: f });
    if (!r.ok) throw new Error(`STT ${r.status} ${await r.text()}`);
    return (await r.json()).text || "";
  });
}

// ---------- Gemini ----------
async function geminiSier(agent, tekst) {
  const { default: WebSocket } = await import("ws");
  const proxy = process.env.HTTPS_PROXY ? new (await import("https-proxy-agent")).HttpsProxyAgent(process.env.HTTPS_PROXY) : undefined;
  return new Promise((ok, feil) => {
    const ws = new WebSocket("wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
      { headers: { "x-goog-api-key": process.env.GEMINI_API_KEY }, agent: proxy });
    const biter = [];
    const tid = setTimeout(() => { ws.close(); feil(new Error("Gemini svarte ikke innen 30 s")); }, 30000);
    // Samme oppsett som på telefonen (norsk lytting på, altså nb-NO), og en kunde som har valgt stemmen.
    ws.on("open", () => ws.send(JSON.stringify(geminiOppsett({ OPENAI_API_KEY: "x" }, { til: "+4700000000", navn: "", firma: "", inn: true, linje: "", agent }))));
    ws.on("message", (d) => {
      const e = JSON.parse(d.toString());
      if (e.setupComplete) ws.send(JSON.stringify({ clientContent: { turns: [{ role: "user", parts: [{ text: `Test av uttalen. Si nøyaktig dette, og ingenting annet: «${tekst}»` }] }], turnComplete: true } }));
      for (const p of e.serverContent?.modelTurn?.parts || []) if (p.inlineData) biter.push(Buffer.from(p.inlineData.data, "base64"));
      if (e.serverContent?.turnComplete) { clearTimeout(tid); ws.close(); ok(Buffer.concat(biter)); }
    });
    ws.on("error", (e) => { clearTimeout(tid); feil(e); });
  });
}

// ---------- ElevenLabs (stemmen på telefonen når ELEVENLABS_API_KEY er satt) ----------
async function elevenSier(agent, tekst) {
  return forsok(async () => {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${EL_STEMME[agent]}?output_format=ulaw_8000`, {
      method: "POST",
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ text: tekst, model_id: process.env.ELEVENLABS_MODELL || "eleven_flash_v2_5", language_code: "no" }),
    });
    if (!r.ok) throw new Error(`ElevenLabs ${r.status} ${(await r.text()).slice(0, 200)}`);
    return Buffer.from(await r.arrayBuffer()).toString("base64");
  });
}

// ---------- sammenligning ----------
// «aa» er gammel skrivemåte for «å» (Ødegaard = Ødegård), så det teller som riktig.
const norm = (s) => String(s).toLowerCase().replace(/aa/g, "å").replace(/[^\p{L}\p{N}]+/gu, "");
const sifre = (s) => String(s).replace(/\D+/g, "");
// Tall som ord (opptil 20, og tiere) -> sifre, så «tjuefem» teller som 25.
const TALLORD = { null: 0, en: 1, ett: 1, én: 1, to: 2, tre: 3, fire: 4, fem: 5, seks: 6, sju: 7, syv: 7, åtte: 8, ni: 9, ti: 10, elleve: 11, tolv: 12 };
function medSifre(s) {
  return String(s).toLowerCase().replace(/\p{L}+/gu, (w) => (w in TALLORD ? String(TALLORD[w]) : w));
}
function sjekk(post, hort) {
  const mangler = [];
  for (const o of post.ord || []) if (!norm(hort).includes(norm(o))) mangler.push(o);
  for (const t of post.tall || []) if (!sifre(medSifre(hort)).includes(t) && !sifre(hort).includes(t)) mangler.push(t);
  for (const valg of post.tall_eller_ord || []) if (!valg.some((v) => norm(medSifre(hort)).includes(norm(v)) || norm(hort).includes(norm(v)))) mangler.push(valg.join("/"));
  const antall = (post.ord || []).length + (post.tall || []).length + (post.tall_eller_ord || []).length;
  return { antall, mangler };
}

// ---------- kjøring ----------
const rapport = ["# Hørsel og tale – Petter og Eva", ""];
const funn = { dato: new Date().toISOString(), horsel: [], tale: [] };
let stryk = false;

if (BARE !== "tale") {
  let riktig = 0, totalt = 0;
  rapport.push("## Hørsel (innringer → sekretæren)", "", "| Test | Stemme | Hørte | Feil |", "|---|---|---|---|");
  for (const post of BANK.horsel) {
    for (const [i, inn] of INNRINGERE.entries()) {
      const pcm = await opplesing(post.sier, inn.stemme, inn.dialekt);
      const tlf = pcmTilTelefon(pcm);
      const wav = ulawTilWav(tlf, i === 2 ? 400 : 0); // tredje innringer har litt støy på linjen
      fs.writeFileSync(`${UT}/horsel-${post.id}-${inn.stemme}.wav`, wav);
      const prompt = lytteOppsett({}, {}, post.spurt).audio.input.transcription.prompt;
      const hort = await skrivNed(wav, process.env.LYTTE_MODELL || "gpt-4o-transcribe", prompt);
      const { antall, mangler } = sjekk(post, hort);
      totalt += antall; riktig += antall - mangler.length;
      if (mangler.length) {
        funn.horsel.push({ id: post.id, stemme: inn.stemme, sa: post.sier, hort, mangler });
        rapport.push(`| ${post.id} | ${inn.stemme} | ${hort.replace(/\|/g, "/")} | ${mangler.join(", ")} |`);
      }
      console.log(`${mangler.length ? "FEIL" : "OK  "} hørsel ${post.id} (${inn.stemme}): «${hort}»${mangler.length ? " mangler " + mangler.join(", ") : ""}`);
    }
  }
  const andel = totalt ? riktig / totalt : 1;
  funn.horselAndel = andel;
  rapport.push("", `**Hørsel: ${riktig} av ${totalt} ord riktig (${Math.round(andel * 100)} %)**, krav ${Math.round(MIN_HORSEL * 100)} %.`, "");
  console.log(`\nHørsel: ${riktig}/${totalt} ord riktig (${Math.round(andel * 100)} %)`);
  if (andel < MIN_HORSEL) stryk = true;
}

if (BARE !== "horsel") {
  const ELEVEN = !!process.env.ELEVENLABS_API_KEY && process.env.STEMME_MOTOR !== "gemini";
  if (!ELEVEN && !process.env.GEMINI_API_KEY) {
    rapport.push("## Tale: hoppet over (GEMINI_API_KEY mangler)", "");
    console.log("Tale: hoppet over (GEMINI_API_KEY mangler)");
  } else {
    let riktig = 0, totalt = 0;
    rapport.push(`## Tale (Petter og Eva med ${ELEVEN ? "ElevenLabs" : "Gemini"} → et uavhengig øre)`, "", "| Test | Stemme | Hørte | Feil |", "|---|---|---|---|");
    for (const post of BANK.tale) {
      for (const agent of ["Petter", "Eva"]) {
        let hort = "";
        try {
          const tlf = ELEVEN ? await elevenSier(agent, post.sier) : pcmTilTelefon(await forsok(() => geminiSier(agent, post.sier)));
          const wav = ulawTilWav(tlf);
          fs.writeFileSync(`${UT}/tale-${post.id}-${agent}.wav`, wav);
          hort = await skrivNed(wav, "whisper-1", "");
        } catch (e) { hort = `(feil: ${e.message})`; }
        const { antall, mangler } = sjekk(post, hort);
        totalt += antall; riktig += antall - mangler.length;
        if (mangler.length) {
          funn.tale.push({ id: post.id, stemme: agent, sa: post.sier, hort, mangler });
          rapport.push(`| ${post.id} | ${agent} | ${hort.replace(/\|/g, "/")} | ${mangler.join(", ")} |`);
        }
        console.log(`${mangler.length ? "FEIL" : "OK  "} tale ${post.id} (${agent}): «${hort}»${mangler.length ? " mangler " + mangler.join(", ") : ""}`);
      }
    }
    const andel = totalt ? riktig / totalt : 1;
    funn.taleAndel = andel;
    rapport.push("", `**Tale: ${riktig} av ${totalt} ord riktig (${Math.round(andel * 100)} %)**, krav ${Math.round(MIN_TALE * 100)} %.`, "");
    console.log(`Tale: ${riktig}/${totalt} ord riktig (${Math.round(andel * 100)} %)`);
    if (andel < MIN_TALE) stryk = true;
  }
}

fs.writeFileSync(`${UT}/rapport.md`, rapport.join("\n") + "\n");
fs.writeFileSync(`${UT}/funn.json`, JSON.stringify(funn, null, 2));
console.log(stryk ? "\nUnder kravet: se rapport.md" : "\nAlt OK");
process.exit(stryk ? 1 : 0);
