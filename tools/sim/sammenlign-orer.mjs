// Sammenligner «ører» (tale til tekst) på det som går mest galt i telefonsamtalene: navn, adresser og telefonnummer.
//
// Hver av de 50 innringerne i personer.json sier navnet, adressen og mobilnummeret sitt med sin egen stemme, dialekt,
// tydelighet, styrke og støy (samme oppskrift som simulatoren), omregnet til telefonlyd (8 kHz μ-law).
// Samme lydklipp skrives ned av hver motor, og vi teller hvor mange navn/adresser/numre som ble hørt riktig.
//
//   NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=... OPENAI_API_KEY=... ELEVENLABS_API_KEY=... GEMINI_API_KEY=... \
//     node tools/sim/sammenlign-orer.mjs <utmappe>
import fs from "node:fs";
import path from "node:path";
import { pcm24kTilUlaw, lytteOppsett } from "../../worker/ringeagent-worker.js";

const UT = process.argv[2] || "orer";
fs.mkdirSync(UT, { recursive: true });
const PERSONER = JSON.parse(fs.readFileSync(new URL("./personer.json", import.meta.url)));
const OPENAI = process.env.OPENAI_API_KEY, EL = process.env.ELEVENLABS_API_KEY, GEM = process.env.GEMINI_API_KEY;
const vent = (ms) => new Promise((r) => setTimeout(r, ms));
async function forsok(f, n = 4) { for (let i = 1; ; i++) { try { return await f(); } catch (e) { if (i >= n) throw e; await vent(700 * i); } } }

// ---------- lyd ----------
const ULAW = new Int16Array(256);
for (let i = 0; i < 256; i++) { const u = ~i & 0xff, e = (u >> 4) & 7, m = u & 0x0f, s = (((m << 3) + 0x84) << e) - 0x84; ULAW[i] = u & 0x80 ? -s : s; }
function tilUlaw(x) {
  x = Math.max(-32635, Math.min(32635, x)); const sign = x < 0 ? 0x80 : 0; if (x < 0) x = -x; x += 0x84;
  let e = 7; for (let m = 0x4000; (x & m) === 0 && e > 0; m >>= 1) e--;
  return ~(sign | (e << 4) | ((x >> (e + 3)) & 0x0f)) & 0xff;
}
function wav8k(u) {
  const w = Buffer.alloc(44 + u.length * 2);
  w.write("RIFF", 0); w.writeUInt32LE(36 + u.length * 2, 4); w.write("WAVEfmt ", 8); w.writeUInt32LE(16, 16); w.writeUInt16LE(1, 20); w.writeUInt16LE(1, 22);
  w.writeUInt32LE(8000, 24); w.writeUInt32LE(16000, 28); w.writeUInt16LE(2, 32); w.writeUInt16LE(16, 34); w.write("data", 36); w.writeUInt32LE(u.length * 2, 40);
  for (let i = 0; i < u.length; i++) w.writeInt16LE(ULAW[u[i]], 44 + i * 2);
  return w;
}
async function telefonKlipp(p, tekst) {
  const pcm = await forsok(async () => {
    const r = await fetch("https://api.openai.com/v1/audio/speech", { method: "POST", signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${OPENAI}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: p.stemme, input: tekst, response_format: "pcm",
        instructions: `${p.dialektInstruks} ${p.tydelighetInstruks} Du er en kunde som ringer et firma i telefonen.` }) });
    if (!r.ok) throw new Error(`TTS ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  });
  const st = {}, deler = [];
  for (let i = 0; i < pcm.length; i += 9600) deler.push(Buffer.from(pcm24kTilUlaw(pcm.subarray(i, i + 9600).toString("base64"), st), "base64"));
  const u = Buffer.concat(deler), gain = Math.pow(10, p.styrkeDb / 20);
  let fro = 4711; const tilf = () => { fro = (fro * 1103515245 + 12345) & 0x7fffffff; return fro / 0x7fffffff - 0.5; };
  for (let i = 0; i < u.length; i++) u[i] = tilUlaw(Math.round(ULAW[u[i]] * gain + tilf() * p.stoyNiva * 3.4));
  return wav8k(u);
}

// ---------- ører ----------
const ledetekst = (spurt) => lytteOppsett({}, {}, spurt).audio.input.transcription.prompt;
// Slik telefonen faktisk lytter nå: med gatenavn nær firmaet i ledeteksten (PR #129). Her: gatene til alle 50 innringerne.
const GATER = [...new Set(PERSONER.map((p) => p.adresse.split(",")[0].replace(/\s*\d+\w?$/, "").trim()))];
const STEDER = [...new Set(PERSONER.map((p) => (p.adresse.split(",")[1] || "").trim()).filter(Boolean))];
const ledetekstGater = (spurt) => lytteOppsett({}, { oppsett: { gater: GATER, steder: STEDER } }, spurt).audio.input.transcription.prompt;
// NB-Whisper (Nasjonalbiblioteket) kjøres lokalt: tools/sim/nb-whisper-tjener.py på NB_URL.
async function nbWhisper(wav, modell, prompt) {
  const r = await fetch(`${process.env.NB_URL}/?modell=${modell}&prompt=${encodeURIComponent(prompt || "")}`, { method: "POST", body: wav, signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error(`nb-whisper ${r.status} ${(await r.text()).slice(0, 150)}`);
  return ((await r.json()).text || "").trim();
}
async function openai(wav, modell, prompt) {
  const f = new FormData();
  f.append("file", new Blob([wav], { type: "audio/wav" }), "lyd.wav"); f.append("model", modell); f.append("language", "no");
  if (prompt) f.append("prompt", prompt);
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", signal: AbortSignal.timeout(30000), headers: { Authorization: `Bearer ${OPENAI}` }, body: f });
  if (!r.ok) throw new Error(`${modell} ${r.status} ${(await r.text()).slice(0, 150)}`);
  return ((await r.json()).text || "").trim();
}
async function scribe(wav, modell) {
  const f = new FormData();
  f.append("file", new Blob([wav], { type: "audio/wav" }), "lyd.wav"); f.append("model_id", modell); f.append("language_code", "nor");
  const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", signal: AbortSignal.timeout(30000), headers: { "xi-api-key": EL }, body: f });
  if (!r.ok) throw new Error(`${modell} ${r.status} ${(await r.text()).slice(0, 150)}`);
  return ((await r.json()).text || "").trim();
}
async function gemini(wav, modell, prompt) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modell}:generateContent?key=${GEM}`, {
    method: "POST", signal: AbortSignal.timeout(30000), headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [
      { text: `Skriv ned nøyaktig hva innringeren sier i dette norske telefonopptaket, ord for ord. Svar bare med det som ble sagt, uten innledning eller kommentarer. ${prompt}` },
      { inlineData: { mimeType: "audio/wav", data: wav.toString("base64") } }] }],
      // Uten «tenking» svarer flash på ~1,6 s i stedet for ~6 s (målt 7.12); lite tåler ikke budsjett 0.
      generationConfig: { temperature: 0, ...(process.env.GEM_TENK === "på" || /lite/.test(modell) ? {} : { thinkingConfig: { thinkingBudget: 0 } }) } }),
  });
  if (!r.ok) throw new Error(`${modell} ${r.status} ${(await r.text()).slice(0, 150)}`);
  return ((await r.json()).candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || "").join("") || "").trim();
}
const ORER = [
  ["openai gpt-4o-transcribe (nå)", (w, s) => openai(w, "gpt-4o-transcribe", ledetekst(s))],
  ["openai gpt-4o-mini-transcribe", (w, s) => openai(w, "gpt-4o-mini-transcribe", ledetekst(s))],
  ["openai whisper-1", (w, s) => openai(w, "whisper-1", ledetekst(s).slice(0, 800))],
  ...(EL ? [["elevenlabs scribe_v1", (w) => scribe(w, "scribe_v1")], ["elevenlabs scribe_v2", (w) => scribe(w, "scribe_v2")]] : []),
  ["openai gpt-4o-transcribe + gateliste (nå i drift)", (w, s) => openai(w, "gpt-4o-transcribe", ledetekstGater(s))],
  ...(GEM ? (process.env.GEM_MODELLER || "gemini-3.5-transcribe,gemini-3.8-flash,gemini-flash-latest").split(",").map((m) =>
    [`${m} + gateliste`, (w, s) => gemini(w, m, ledetekstGater(s))]) : []),
  ...(process.env.NB_URL ? (process.env.NB_MODELLER || "large").split(",").flatMap((m) => [
    [`nb-whisper-${m}`, (w) => nbWhisper(w, m, "")],
    [`nb-whisper-${m} + gateliste`, (w, s) => nbWhisper(w, m, "Gatenavn: " + GATER.join(", ") + ". " + STEDER.join(", ") + ".")]]) : []),
].filter(([n]) => !process.env.BARE_ORER || process.env.BARE_ORER.split(",").some((b) => n.includes(b)));

// ---------- poeng ----------
const norm = (s) => String(s).toLowerCase().normalize("NFC").replace(/[^\p{L}\d ]/gu, " ").replace(/\s+/g, " ").trim();
const TALL = { null: 0, en: 1, ett: 1, én: 1, to: 2, tre: 3, fire: 4, fem: 5, seks: 6, sju: 7, syv: 7, åtte: 8, ni: 9 };
const sifre = (s) => norm(s).replace(/\p{L}+/gu, (w) => (w in TALL ? String(TALL[w]) : " ")).replace(/\D/g, "");
function poeng(type, fasit, hort) {
  if (type === "mobil") return sifre(hort).includes(fasit) ? 1 : 0;
  const ord = norm(fasit).split(" ").filter(Boolean), h = " " + norm(hort) + " ";
  return ord.filter((o) => h.includes(" " + o + " ")).length / ord.length; // andel ord (navn, gate, husnummer, sted) hørt helt riktig
}

// ---------- kjøring ----------
const KLIPP = [];
for (const p of PERSONER) {
  KLIPP.push({ p, type: "navn", spurt: "Hva er navnet ditt?", tekst: `Jeg heter ${p.navn}.`, fasit: p.navn });
  KLIPP.push({ p, type: "adresse", spurt: "Hvilken adresse gjelder det?", tekst: `Adressen er ${p.adresse}.`, fasit: p.adresse });
  KLIPP.push({ p, type: "mobil", spurt: "Hva er mobilnummeret ditt?", tekst: `Nummeret mitt er ${p.mobil.replace(/(\d{3})(\d{2})(\d{3})/, "$1 $2 $3")}.`, fasit: p.mobil });
}
const resultat = [];
let i = 0;
async function arbeider() {
  while (i < KLIPP.length) {
    const k = KLIPP[i++], fil = path.join(UT, `${k.p.id}-${k.type}.wav`);
    let wav;
    try { wav = fs.existsSync(fil) ? fs.readFileSync(fil) : await telefonKlipp(k.p, k.tekst); } catch (e) { console.log(`hopper over ${k.p.id} ${k.type}: ${e.message}`); continue; }
    fs.writeFileSync(fil, wav);
    const rad = { id: k.p.id, type: k.type, fasit: k.fasit, sa: k.tekst, dialekt: k.p.dialekt, tydelighet: k.p.tydelighet, styrke: k.p.styrke, stoy: k.p.stoy, hort: {}, poeng: {} };
    await Promise.all(ORER.map(async ([navn, f]) => {
      let h = ""; try { h = await forsok(() => f(wav, k.spurt), 3); } catch (e) { h = `(feil: ${e.message})`; }
      rad.hort[navn] = h; rad.poeng[navn] = /^\(feil/.test(h) ? null : poeng(k.type, k.fasit, h);
    }));
    resultat.push(rad);
    console.log(`[${resultat.length}/${KLIPP.length}] ${k.p.id} ${k.type}: ` + ORER.map(([n]) => `${n.split(" ")[1] || n}=${rad.poeng[n] == null ? "-" : rad.poeng[n].toFixed(2)}`).join(" "));
  }
}
await Promise.all(Array.from({ length: Number(process.env.PARALLELT) || 6 }, arbeider));
fs.writeFileSync(path.join(UT, "resultat.json"), JSON.stringify(resultat, null, 1));

const snitt = (rader, n) => { const v = rader.map((r) => r.poeng[n]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
const pst = (x) => (isNaN(x) ? "-" : Math.round(x * 100) + " %");
const linjer = ["# Hvilket øre hører norske navn, adresser og nummer best?", "", `${PERSONER.length} innringere × navn, adresse og mobilnummer, telefonlyd med dialekt, styrke og støy som i simulatoren. Andel ord (eller hele nummeret) hørt riktig.`, "",
  "| Øre | alle | navn | adresse | mobil | ingen støy | middels/høy støy |", "|---|---|---|---|---|---|---|"];
for (const [n] of ORER) {
  linjer.push(`| ${n} | ${pst(snitt(resultat, n))} | ${["navn", "adresse", "mobil"].map((t) => pst(snitt(resultat.filter((r) => r.type === t), n))).join(" | ")} | ${pst(snitt(resultat.filter((r) => r.stoy === "ingen"), n))} | ${pst(snitt(resultat.filter((r) => /middels|høy/.test(r.stoy)), n))} |`);
}
linjer.push("", "## Eksempler på feil (adresser)", "", "| Sa | " + ORER.map(([n]) => n).join(" | ") + " |", "|---|" + ORER.map(() => "---").join("|") + "|");
for (const r of resultat.filter((r) => r.type === "adresse").slice(0, 25)) linjer.push(`| ${r.fasit} | ${ORER.map(([n]) => String(r.hort[n]).replace(/\|/g, "/").slice(0, 60)).join(" | ")} |`);
fs.writeFileSync(path.join(UT, "rapport.md"), linjer.join("\n") + "\n");
console.log("\n" + linjer.slice(0, 6 + ORER.length).join("\n"));
