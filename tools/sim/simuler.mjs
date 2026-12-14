// Samtalesimulator for Petter/Eva på telefonen (Preben 2.12: «simuler 100 samtaler i ulike yrker og finn alle feil»).
//
// En KI-innringer (gpt-4.1-mini) spiller en kunde av et firma vi selger til. Den snakker med OpenAI-tale med ulik
// dialekt, styrke, tydelighet og støy, gjennom samme telefonlyd (8 kHz μ-law) som en ekte samtale. På den andre siden
// kjører den ekte telefonkoden (worker/ringeagent-worker.js: OpenAI-lytting, Gemini Live, ElevenLabs) og den ekte
// sekretæren (worker/sekretar-worker.js: instruksjoner, ledige tider, booking, beskjed) med et KV i minnet.
// Innringeren hører Petter gjennom en egen nedskriving av lyden (gpt-4o-transcribe), slik et menneske hører ham.
// Etter samtalen leser en dommer (gpt-4.1) hele samtalen og finner feilene, med kategori og alvor.
//
//   cd tools/sim && npm i --no-save ws https-proxy-agent        (én gang; eller bruk node_modules i repoet)
//   export OPENAI_API_KEY=... GEMINI_API_KEY=... ELEVENLABS_API_KEY=... NODE_USE_ENV_PROXY=1
//   node tools/sim/simuler.mjs lag                         lager profiler.json og personer.json (10 bransjer × 5 innringere)
//   node tools/sim/simuler.mjs kjor <utmappe> [stemme=el,gemini] [parallelt=5] [bare=id1,id2]
//   node tools/sim/simuler.mjs kjor <utmappe> stemme=tekst [parallelt=10] [bare=...]   billig tekstsimulering, uten lyd (se tekstSamtale)
//   node tools/sim/simuler.mjs rapport <utmappe>           samler alt i <utmappe>/rapport.md
// Én samtale med lyd koster flere kroner (Gemini Live, OpenAI-tale og -lytting, tre dommere). Hold deg til 20 samtaler og spør
// Preben før større runder. Tekstsimuleringen koster rundt en tidel og passer for regelendringer som ikke gjelder lyden.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HER = path.dirname(fileURLToPath(import.meta.url));
const ROT = path.resolve(HER, "../..");
const NOKKEL = process.env.OPENAI_API_KEY;
const [, , kommando, ...arg] = process.argv;
const vent = (ms) => new Promise((r) => setTimeout(r, ms));
const lesJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const opsjoner = Object.fromEntries(arg.filter((a) => a.includes("=")).map((a) => a.split("=")));
// SIM_PERSONER=personer-220.json: et annet sett innringere (lages med «lag-flere»), arves av hver samtale.
const PERSONFIL = path.join(HER, process.env.SIM_PERSONER || "personer.json");
// SIM_PROFILER=profiler-ekte40.json: firmaene innringerne ringer (lages med «lag-ekte»).
const PROFILFIL = path.join(HER, process.env.SIM_PROFILER || "profiler.json");

// ---------- OpenAI ----------
let tregApi = 0; // ganger et kall til OpenAI feilet eller hang og ble prøvd på nytt (skal ikke telle mot Petter)
async function forsok(f, n = 4) {
  for (let i = 1; ; i++) {
    try { return await f(); } catch (e) { tregApi++; if (i >= n) throw e; await vent(500 * i); }
  }
}
async function chat(modell, system, bruker, json = true, temperatur = 0.8) {
  return forsok(async () => {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(/mini/.test(modell) ? 20000 : 120000),
      headers: { Authorization: `Bearer ${NOKKEL}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: modell, temperature: temperatur, ...(json ? { response_format: { type: "json_object" } } : {}),
        messages: [{ role: "system", content: system }, ...(Array.isArray(bruker) ? bruker : [{ role: "user", content: bruker }])] }),
    });
    if (!r.ok) throw new Error(`chat ${r.status} ${(await r.text()).slice(0, 300)}`);
    const t = (await r.json()).choices[0].message.content;
    return json ? JSON.parse(t) : t;
  });
}
async function opplesing(tekst, stemme, instruks) {
  // 8 forsøk: to av fire Scribe-prøvesamtaler 2.12 krasjet fordi TTS hang fire ganger på rad (feilen kom fra testen, ikke Petter).
  return forsok(async () => {
    // TTS kan henge i nesten et minutt (målt 57 s for «Hallo?»). Da ble innringeren stille, og Petter så ut som han var døv.
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${NOKKEL}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: stemme, input: tekst, instructions: instruks, response_format: "pcm" }),
    });
    if (!r.ok) throw new Error(`TTS ${r.status} ${(await r.text()).slice(0, 200)}`);
    return Buffer.from(await r.arrayBuffer());
  }, 8);
}
async function skrivNed(wav) {
  return forsok(async () => {
    const f = new FormData();
    f.append("file", new Blob([wav], { type: "audio/wav" }), "lyd.wav");
    f.append("model", "gpt-4o-transcribe");
    f.append("language", "no");
    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${NOKKEL}` }, body: f });
    if (!r.ok) throw new Error(`STT ${r.status} ${(await r.text()).slice(0, 200)}`);
    return ((await r.json()).text || "").trim();
  });
}

// ---------- Variasjon i innringerne ----------
// Hver innringer får en kombinasjon, så 50 innringere dekker alle dialekter, styrker, tydelighet og støy.
const STEMMER = ["ash", "coral", "onyx", "sage", "verse", "ballad", "echo", "shimmer", "alloy", "fable"];
const DIALEKTER = [
  ["bergensk", "Snakk norsk med tydelig bergensk dialekt (skarre-r, bergensk tonefall)."],
  ["trøndersk", "Snakk norsk med bred trøndersk dialekt (apokope, trøndersk tonefall)."],
  ["nordnorsk", "Snakk norsk med nordnorsk dialekt fra Tromsø, syngende tonefall."],
  ["sørlandsk", "Snakk norsk med sørlandsk dialekt fra Kristiansand, skarre-r."],
  ["stavangersk", "Snakk norsk med stavangersk dialekt."],
  ["østlandsk", "Snakk vanlig østlandsk norsk, som i Oslo."],
  ["sogn", "Snakk norsk med vestlandsk bygdedialekt fra Sogn."],
  ["oslo-øst", "Snakk norsk med Oslo øst-dialekt, litt slang."],
];
const TYDELIGHET = [
  ["tydelig", "Snakk tydelig og i vanlig tempo."],
  ["rask", "Snakk raskt, som en travel person, og slurv litt med endelsene."],
  ["mumler", "Mumle litt og snakk lavt og utydelig, som om du har munnen halvveis mot telefonen."],
  ["sakte", "Snakk sakte og nølende, med små pauser, som en eldre person."],
];
const STYRKE = [["normal", 0], ["litt lav", -8], ["lav", -16], ["svært lav", -24]];
// Støy: standardavvik i 16-bit lineære enheter (150 ≈ -47 dBFS stille rom, 400 ≈ -38 dBFS bil, 800 ≈ -32 dBFS byggeplass/vind).
const STOY = [["ingen", 0], ["lav", 150], ["middels (bil)", 400], ["høy (byggeplass/vind)", 800]];
const SCENARIER = [
  ["booking", "Vil bestille time/befaring for en vanlig jobb. Gir opplysninger når du blir spurt."],
  ["akutt", "Har et akutt problem som haster (f.eks. lekkasje, strømbrudd, låst ute, bil står). Er stresset."],
  ["pris", "Lurer først på pris for en tjeneste, og bestemmer deg for å bestille hvis prisen virker grei."],
  ["beskjed", "Vil at noen i firmaet ringer deg tilbake om en sak. Vil ikke booke nå."],
  ["retting", "Gir et feil tall i mobilnummeret eller feil husnummer først, og retter det litt senere i samtalen."],
  ["utenfor", "Spør om noe firmaet ikke tilbyr, eller om et sted utenfor området deres. Spør så om noe de faktisk gjør."],
  ["utålmodig", "Er utålmodig og kortfattet, svarer med få ord, og spør «hvor lenge tar dette?»."],
  ["eldre", "Er eldre og litt usikker, forklarer omstendelig, staver etternavnet ditt når du blir bedt om navn."],
];
// Ekstra scenarier for større runder (lag-flere, 11.12).
const SCENARIER_EKSTRA = [
  ["avbryter", "Har dårlig tid. Når sekretæren gjentar eller spør om navn eller adresse en gang til, avbryter du med «det går fint, bare send det» eller «jeg har ikke tid til dette»."],
  ["sjeldent-navn", "Har et sjeldent etternavn med æ, ø eller å (f.eks. Kvåle, Sæbø, Bjørkås). Staver det bare hvis du blir bedt om det."],
];
export const BRANSJER = [
  ["demo-rorlegger", "rørlegger"], ["demo-frisor", "frisør"], ["demo-tannlege", "tannlege"],
  ["sim-elektriker", "elektriker"], ["sim-tomrer", "tømrer/snekker"], ["sim-maler", "maler"],
  ["sim-taktekker", "taktekker"], ["sim-lasesmed", "låsesmed"], ["sim-bilverksted", "bilverksted"], ["sim-renhold", "renholdsfirma"],
];

// ---------- lag: profiler og personer ----------
async function lag() {
  const demo = lesJson(path.join(ROT, "tools/demo-profiler.json"));
  const profiler = {};
  for (const [id, bransje] of BRANSJER) {
    if (demo[id]) { profiler[id] = { ...demo[id], kalender: id !== "demo-rorlegger" }; continue; }
    console.log("Lager profil:", bransje);
    profiler[id] = await chat("gpt-4.1", "Du lager realistiske norske demofirma for en KI-sekretær. Svar med JSON i nøyaktig samme form som eksempelet.",
      `Lag et realistisk norsk ${bransje}firma i Bergen-området (oppdiktet navn, ikke et ekte firma). Bruk samme felter som eksempelet: navn, kortnavn, bransje, type ("befaring" for håndverk på stedet, "time" hvis kunden kommer til firmaet), sted, adresse, omraade, telefon "", epost "", apent (0=søndag ... 6=lørdag, null eller [fra, til]), apentTekst, ansatte (2-3 fornavn), tjenester (3 grupper med 2-4 tjenester: [navn, pris-tekst, minutter]), ekstra (regler for akutte saker, hva de ikke gjør, garanti, osv. i samme stil), stikkord, usikkert [].\n\nEksempel:\n${JSON.stringify(demo["demo-rorlegger"])}`, true, 0.7);
    profiler[id].kalender = profiler[id].type === "time";
  }
  fs.writeFileSync(path.join(HER, "profiler.json"), JSON.stringify(profiler, null, 1));
  const personer = [];
  let n = 0;
  for (const [i, [id, bransje]] of BRANSJER.entries()) {
    const typer = [0, 1, 2, 3, 4].map((k) => SCENARIER[(i * 5 + k) % SCENARIER.length]);
    console.log("Lager innringere:", bransje);
    const svar = await chat("gpt-4.1", "Du lager realistiske norske innringere til en test av en telefonsekretær. Svar med JSON.",
      `Firmaet: ${JSON.stringify({ navn: profiler[id].navn, bransje, omraade: profiler[id].omraade, tjenester: profiler[id].tjenester })}\n\n` +
      `Lag 5 innringere, én for hvert scenario under, som {"innringere":[...]}. Hver har: navn (vanlig norsk fornavn og etternavn, gjerne med æ, ø eller å), ` +
      `mobil (8 siffer, starter på 4 eller 9), adresse (gate/vei med husnummer og bydel/sted i Bergen-området, gjerne med æ, ø eller å, eller et sted utenfor området hvis scenariet sier det), ` +
      `sak (hva de trenger, konkret og realistisk for dette firmaet), tid (når det passer, f.eks. «tirsdag formiddag»), ` +
      `feil (bare for scenario retting: hva de sier feil først, f.eks. et annet siffer i mobilnummeret), ` +
      `forventet (2-3 setninger: hva en god sekretær bør gjøre i denne samtalen, ut fra firmaets regler).\n\nScenarier:\n` +
      typer.map((t, k) => `${k + 1}. ${t[0]}: ${t[1]}`).join("\n"), true, 0.9);
    for (const [k, p] of (svar.innringere || []).slice(0, 5).entries()) {
      const d = DIALEKTER[n % DIALEKTER.length], ty = TYDELIGHET[(n >> 1) % TYDELIGHET.length];
      const st = STYRKE[(n * 3 + 1) % STYRKE.length], sy = STOY[(n * 5 + 2) % STOY.length];
      personer.push({ id: `${String(n + 1).padStart(2, "0")}-${id.replace(/^(demo|sim)-/, "")}-${typer[k][0]}`, bransje: id, scenario: typer[k][0], scenarioTekst: typer[k][1],
        ...p, mobil: String(p.mobil || "").replace(/\D/g, "").slice(-8),
        stemme: STEMMER[n % STEMMER.length], dialekt: d[0], dialektInstruks: d[1], tydelighet: ty[0], tydelighetInstruks: ty[1],
        styrke: st[0], styrkeDb: st[1], stoy: sy[0], stoyNiva: sy[1], sierHallo: n % 3 === 0 });
      n++;
    }
  }
  fs.writeFileSync(path.join(HER, "personer.json"), JSON.stringify(personer, null, 1));
  console.log(`Laget ${Object.keys(profiler).length} profiler og ${personer.length} innringere i ${HER}`);
}

// ---------- lag-flere: nye innringere til en større runde ----------
// node tools/sim/simuler.mjs lag-flere personer-220.json antall=22  (antall per bransje; profilene i profiler.json brukes)
async function lagFlere(fil, perBransje) {
  const profiler = lesJson(PROFILFIL);
  const alle = [...SCENARIER, ...SCENARIER_EKSTRA];
  const personer = [];
  let n = 0;
  for (const [i, [id, bransje]] of BRANSJER.entries()) {
    const typer = Array.from({ length: perBransje }, (_, k) => alle[(i * 3 + k) % alle.length]);
    const innringere = [];
    for (let fra = 0; fra < typer.length; fra += 8) {
      const bit = typer.slice(fra, fra + 8);
      console.log("Lager innringere:", bransje, fra + 1, "-", fra + bit.length);
      const svar = await chat("gpt-4.1", "Du lager realistiske og varierte norske innringere til en test av en telefonsekretær. Svar med JSON.",
        `Firmaet: ${JSON.stringify({ navn: profiler[id].navn, bransje, omraade: profiler[id].omraade, tjenester: profiler[id].tjenester, ekstra: profiler[id].ekstra })}\n\n` +
        `Lag ${bit.length} innringere, én for hvert scenario under, som {"innringere":[...]}. Alle skal være forskjellige fra hverandre (navn, sak og sted), og ikke bruk disse navnene: ${innringere.map((x) => x.navn).join(", ") || "-"}. Hver har: navn (norsk fornavn og etternavn, varier mellom vanlige og mindre vanlige, mange med æ, ø eller å), ` +
        `mobil (8 siffer, starter på 4 eller 9), adresse (gate/vei med husnummer og bydel/sted i Bergen-området, gjerne med æ, ø eller å, eller et sted utenfor området hvis scenariet sier det), ` +
        `sak (hva de trenger, konkret og realistisk for dette firmaet), tid (når det passer, f.eks. «tirsdag formiddag»), ` +
        `feil (bare for scenario retting: hva de sier feil først), ` +
        `forventet (2-3 setninger: hva en god sekretær bør gjøre i denne samtalen, ut fra firmaets regler).\n\nScenarier:\n` +
        bit.map((t, k) => `${k + 1}. ${t[0]}: ${t[1]}`).join("\n"), true, 1.0);
      for (const [k, p] of (svar.innringere || []).slice(0, bit.length).entries()) innringere.push({ ...p, _t: bit[k] });
    }
    for (const p of innringere) {
      const t = p._t; delete p._t;
      const d = DIALEKTER[n % DIALEKTER.length], ty = TYDELIGHET[(n >> 1) % TYDELIGHET.length];
      const st = STYRKE[(n * 3 + 1) % STYRKE.length], sy = STOY[(n * 5 + 2) % STOY.length];
      personer.push({ id: `${String(n + 101)}-${id.replace(/^(demo|sim)-/, "")}-${t[0]}`, bransje: id, scenario: t[0], scenarioTekst: t[1],
        ...p, mobil: String(p.mobil || "").replace(/\D/g, "").slice(-8),
        stemme: STEMMER[n % STEMMER.length], dialekt: d[0], dialektInstruks: d[1], tydelighet: ty[0], tydelighetInstruks: ty[1],
        styrke: st[0], styrkeDb: st[1], stoy: sy[0], stoyNiva: sy[1], sierHallo: n % 3 === 0 });
      n++;
    }
  }
  fs.writeFileSync(path.join(HER, fil), JSON.stringify(personer, null, 1));
  console.log(`Laget ${personer.length} innringere i ${fil}`);
}

// ---------- lag-ekte: ekte firma rundt i landet (Preben 11.12) ----------
// node tools/sim/simuler.mjs lag-ekte <firma.json> profiler-ekte40.json personer-ekte220.json antall=220
// firma.json: [{id (org.nr), firma, bransje, adresse, postnr, sted, kommune, fylke, nettside}] fra ringelisten.
// Navn, adresse og område er ekte; tjenester og priser er anslått. Innringerne får ekte adresser nær firmaet i «en».
const BRANSJENAVN = { ror: "rørlegger", el: "elektriker", snekker: "tømrer/snekker", maler: "maler", frisor: "frisør", bil: "bilverksted",
  rengjoring: "renholdsfirma", tak: "taktekker", skjonnhet: "skjønnhetssalong", flis: "flislegger", varme: "varmepumpe og ventilasjon", dyr: "dyreklinikk" };
async function lagEkte(firmaFil, profilFil, personFil, antall) {
  const firma = lesJson(firmaFil);
  const demo = lesJson(path.join(ROT, "tools/demo-profiler.json"));
  const profiler = fs.existsSync(path.join(HER, profilFil)) ? lesJson(path.join(HER, profilFil)) : {};
  const alle = [...SCENARIER, ...SCENARIER_EKSTRA];
  for (let i = 0; i < firma.length; i += 5) await Promise.all(firma.slice(i, i + 5).map(async (f) => {
    const id = "ekte-" + f.id;
    if (profiler[id]) return;
    const bransje = BRANSJENAVN[f.bransje] || f.bransje;
    const adresse = `${String(f.adresse).replace(/^c\/o [^,]+,\s*/i, "")}, ${[f.postnr, f.sted].filter(Boolean).join(" ")}`.replace(/\s+/g, " ");
    const p = await chat("gpt-4.1", "Du lager sekretærprofiler for ekte norske småfirma til en test av en KI-sekretær. Svar med JSON i nøyaktig samme form som eksempelet.",
      `Firma: ${f.firma} (${bransje}), forretningsadresse ${adresse}, kommune ${f.kommune || f.sted}, ${f.fylke}${f.nettside ? ", nettside " + f.nettside : ""}.\n` +
      `Lag profilen slik firmaet sannsynligvis ville satt den opp. Bruk det ekte navnet (pent skrevet, f.eks. «Klima og Bygg AS»), adressen over, sted = kommunen, og omraade = kommunen og nabokommunene de realistisk dekker. ` +
      `type "befaring" for håndverk hos kunden, "time" hvis kunden kommer til firmaet. Tjenester og priser: realistiske anslag for ${bransje} i ${f.fylke}. telefon "", epost "". usikkert: list det du har anslått.\n\nEksempel:\n${JSON.stringify(demo["demo-rorlegger"])}`, true, 0.5);
    profiler[id] = { ...p, adresse, kalender: p.type === "time", ekte: { orgnr: f.id, fylke: f.fylke, kommune: f.kommune || f.sted } };
    console.log("Profil:", profiler[id].navn, "|", adresse, "|", profiler[id].omraade);
  }));
  fs.writeFileSync(path.join(HER, profilFil), JSON.stringify(profiler, null, 1));
  const ider = firma.map((f) => "ekte-" + f.id);
  const rader = [];
  for (let j = 0; j < ider.length; j += 8) await Promise.all(ider.slice(j, j + 8).map(async (id, jj) => {
    const i = j + jj;
    const per = Math.floor(antall / ider.length) + (i < antall % ider.length ? 1 : 0);
    const typer = Array.from({ length: per }, (_, k) => alle[(i * 3 + k) % alle.length]);
    const pr = profiler[id];
    const svar = await chat("gpt-4.1", "Du lager realistiske og varierte norske innringere til en test av en telefonsekretær. Svar med JSON.",
      `Firmaet: ${JSON.stringify({ navn: pr.navn, bransje: pr.bransje, adresse: pr.adresse, omraade: pr.omraade, tjenester: pr.tjenester, ekstra: pr.ekstra })}\n\n` +
      `Lag ${per} innringere, én for hvert scenario under, som {"innringere":[...]}. Folk som bor i området firmaet dekker (${pr.omraade}), med navn som er vanlige der (også mindre vanlige navn, mange med æ, ø eller å). Hver har: navn (fornavn og etternavn), ` +
      `mobil (8 siffer, starter på 4 eller 9), adresse (en sannsynlig gate med husnummer og sted i området, eller et sted utenfor området hvis scenariet sier det), ` +
      `sak (konkret og realistisk for dette firmaet), tid (når det passer), feil (bare for scenario retting: hva de sier feil først), ` +
      `forventet (2-3 setninger: hva en god sekretær bør gjøre, ut fra firmaets regler).\n\nScenarier:\n` + typer.map((t, k) => `${k + 1}. ${t[0]}: ${t[1]}`).join("\n"), true, 1.0);
    (svar.innringere || []).slice(0, per).forEach((p, k) => rader.push({ i, k, t: typer[k], p }));
  }));
  rader.sort((a, b) => a.i - b.i || a.k - b.k);
  const ut = rader.map(({ i, t, p }, n) => {
    const d = DIALEKTER[n % DIALEKTER.length], ty = TYDELIGHET[(n >> 1) % TYDELIGHET.length];
    const st = STYRKE[(n * 3 + 1) % STYRKE.length], sy = STOY[(n * 5 + 2) % STOY.length];
    return { id: `${String(n + 201)}-${firma[i].bransje}-${String(firma[i].kommune || firma[i].sted || "").toLowerCase().replace(/[^a-zæøå]+/g, "")}-${t[0]}`,
      bransje: ider[i], scenario: t[0], scenarioTekst: t[1], ...p, mobil: String(p.mobil || "").replace(/\D/g, "").slice(-8),
      stemme: STEMMER[n % STEMMER.length], dialekt: d[0], dialektInstruks: d[1], tydelighet: ty[0], tydelighetInstruks: ty[1],
      styrke: st[0], styrkeDb: st[1], stoy: sy[0], stoyNiva: sy[1], sierHallo: n % 3 === 0 };
  });
  fs.writeFileSync(path.join(HER, personFil), JSON.stringify(ut, null, 1));
  console.log(`Laget ${Object.keys(profiler).length} profiler og ${ut.length} innringere`);
}

// ---------- lyd ----------
const ULAW = new Int16Array(256);
for (let i = 0; i < 256; i++) { const u = ~i & 0xff, ex = (u >> 4) & 7, ma = u & 15, v = (((ma << 3) + 0x84) << ex) - 0x84; ULAW[i] = u & 0x80 ? -v : v; }
function tilUlaw(s) {
  const BIAS = 0x84, CLIP = 32635;
  let sign = (s >> 8) & 0x80; if (sign) s = -s; if (s > CLIP) s = CLIP; s += BIAS;
  let ex = 7; for (let m = 0x4000; (s & m) === 0 && ex > 0; ex--, m >>= 1);
  return ~(sign | (ex << 4) | ((s >> (ex + 3)) & 0x0f)) & 0xff;
}
function wav8k(int16) {
  const b = Buffer.alloc(44 + int16.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + int16.length * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(int16.length * 2, 40);
  for (let i = 0; i < int16.length; i++) b.writeInt16LE(int16[i], 44 + i * 2);
  return b;
}

// ---------- en: én samtale ----------
// En ekte adresse nær firmaet: gatene i nærlisten prøves i en fast rekkefølge per innringer (hopper over firmaets egen gate),
// og den første som har samme husnummer som i personer.json, brukes. «Breiholten 52, Kokstad».
async function naerAdresse(naer, person, fetchFn) {
  const nr = (String(person.adresse).match(/\b(\d{1,4})\b/) || [])[1] || "1";
  const start = parseInt(crypto.createHash("sha1").update(person.id).digest("hex").slice(0, 8), 16);
  const kandidater = naer.slice(1, 80);
  for (let i = 0; i < Math.min(kandidater.length, 25); i++) {
    const g = kandidater[(start + i * 7) % kandidater.length];
    const u = new URL("https://ws.geonorge.no/adresser/v1/sok");
    for (const [k, v] of Object.entries({ adressenavn: g.navn, nummer: nr, kommunenavn: g.kommune, treffPerSide: 5, filtrer: "adresser.adressenavn,adresser.adressetekst,adresser.poststed" })) u.searchParams.set(k, v);
    try {
      const a = ((await (await fetchFn(u)).json()).adresser || []).find((x) => x.adressenavn === g.navn && x.adressetekst === `${g.navn} ${nr}`);
      if (a) return `${a.adressetekst}, ${String(a.poststed).toLowerCase().replace(/(^|[\s-])\p{L}/gu, (x) => x.toUpperCase())}`;
    } catch {}
  }
  return null;
}

// ---------- tekstsimulering (stemme=tekst) ----------
// Samme sekretær (instruksjoner, språkregel, verktøy, booking, beskjed, SMS) som på telefonen, men uten lyd: Petter er en
// Gemini-tekstmodell, og innringeren skriver. Et «telefonøre» (gpt-4.1-mini) gjør innringerens ord om til det
// telefonlyttingen sannsynligvis hørte, med feilhørte navn og adresser som i lydsimuleringene. Koster omtrent en tidel.
// Tester ikke stemme, uttale, svartid eller avbrudd: det gjør lydsimuleringen (stemme=gemini).
async function geminiTekst(system, tools, contents) {
  return forsok(async () => {
    const modell = process.env.SIM_TEKSTMODELL || "gemini-flash-latest";
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modell}:generateContent`, {
      method: "POST", signal: AbortSignal.timeout(60000),
      headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, ...(tools.length ? { tools } : {}), generationConfig: { temperature: 0.7 } }),
    });
    if (!r.ok) throw new Error(`gemini ${r.status} ${(await r.text()).slice(0, 300)}`);
    const c = (await r.json()).candidates?.[0]?.content;
    if (!c || !c.parts) throw new Error("gemini: tomt svar");
    return { role: "model", parts: c.parts };
  });
}
export const ORE_SYSTEM = "Du simulerer norsk automatisk talegjenkjenning (som gpt-4o-transcribe) på en mobiltelefonlinje (8 kHz). " +
  "Du får det innringeren faktisk sa, og hvordan de snakker. Skriv det lyttingen sannsynligvis skrev ned. Typiske feil: sjeldne etternavn, " +
  "gatenavn og stedsnavn blir til vanligere ord eller lignende navn (Solheimslien → Solheimsli, Løvstakken → Loddefjord, Hilleren → Hilden), " +
  "æ/ø/å blir borte eller feil, et siffer i et nummer eller husnummer kan bli feil, og ord kan falle bort når stemmen er lav, utydelig eller det er støy. " +
  "Vanlige ord blir nesten alltid riktige. Med tydelig tale uten støy er det som regel helt riktig; jo utydeligere, lavere og mer støy, jo flere feil. " +
  "Staver innringeren et navn bokstav for bokstav, blir det oftere riktig. Svar med JSON: {\"hort\": \"teksten\"}.";
async function ore(tekst, person) {
  if (process.env.SIM_ORE === "av") return tekst;
  const r = await chat("gpt-4.1-mini", ORE_SYSTEM, JSON.stringify({ sa: tekst, dialekt: person.dialekt, tydelighet: person.tydelighet, styrke: person.styrke, stoy: person.stoy }), true, 0.7)
    .catch(() => ({ hort: tekst }));
  return String(r.hort || tekst).slice(0, 400);
}
async function tekstSamtale({ ring, env, kid, fra, person, system, logg }) {
  const t0 = Date.now();
  const kunde = { linje: kid, til: fra, inn: true };
  kunde.oppsett = await ring.tilSekretar(env, "/telefon/oppsett", { kunde: kid, fra });
  const s = ring.sesjon(env, kunde);
  const instruks = s.instructions + "\n\n" + ring.SPRAK_REGEL;
  const tools = ring.geminiVerktoy(s.tools);
  const innhold = [{ role: "user", parts: [{ text: "(Telefonen ringer, og kunden tar den. Start samtalen.)" }] }];
  const turer = [], historikk = [], utskrift = [], linje = { bookinger: [], beskjeder: [], verktoy: [] };
  let petter = kunde.oppsett.forste, laPa = false, kundeFerdig = false;
  innhold.push({ role: "model", parts: [{ text: petter }] });
  for (let tur = 0; tur < 18 && !laPa; tur++) {
    utskrift.push(["ai", petter]); logg.push(`[sim] Petter: ${petter}`);
    if (kundeFerdig) { turer.push({ petterHort: petter }); break; }
    historikk.push({ role: "user", content: `Sekretæren: ${petter || "(sa ingenting)"}` });
    const svar = await chat("gpt-4.1-mini", system, historikk, true, 0.8).catch(() => ({ si: "Hallo?", ferdig: false }));
    const tekst = String(svar.si || "Hallo?").slice(0, 400);
    historikk.push({ role: "assistant", content: JSON.stringify({ si: tekst, ferdig: !!svar.ferdig }) });
    const hort = await ore(tekst, person);
    turer.push({ petterHort: petter, kunde: tekst, ...(hort !== tekst ? { sekretarenHorte: hort } : {}) });
    utskrift.push(["kunde", hort]); logg.push(`[sim] Kunde: ${hort}`);
    if (svar.ferdig) kundeFerdig = true;
    innhold.push({ role: "user", parts: [{ text: ring.merkInnringerNr(hort, fra) }] });
    petter = "";
    for (let k = 0; k < 5; k++) {
      const c = await geminiTekst(instruks, tools, innhold);
      innhold.push(c);
      petter += c.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(" ").trim() + " ";
      const kall = c.parts.filter((p) => p.functionCall).map((p) => p.functionCall);
      if (!kall.length) break;
      const svarDeler = [];
      for (const f of kall) {
        let res;
        if (f.name === "legg_paa") { laPa = true; res = { ok: true }; }
        else {
          const d = await ring.tilSekretar(env, "/telefon/verktoy", { kunde: kid, fra, navn: f.name, args: f.args || {} }).catch((e) => ({ res: { feil: e.message } }));
          res = d.res || { feil: "Ingen svar." };
          linje.bookinger.push(...(d.bookinger || [])); linje.beskjeder.push(...(d.beskjeder || []));
          linje.verktoy.push({ tur, navn: f.name, args: f.args || {}, res });
        }
        svarDeler.push({ functionResponse: { name: f.name, response: res && typeof res === "object" && !Array.isArray(res) ? res : { svar: res } } });
      }
      innhold.push({ role: "user", parts: svarDeler });
      if (laPa) break;
    }
    petter = petter.replace(/\s+/g, " ").trim();
  }
  if (petter && (laPa || utskrift[utskrift.length - 1]?.[1] !== petter)) { utskrift.push(["ai", petter]); if (!turer.length || turer[turer.length - 1].kunde) turer.push({ petterHort: petter }); }
  await ring.tilSekretar(env, "/telefon/slutt", { kunde: kid, fra, start: new Date(t0).toISOString(), sek: Math.round((Date.now() - t0) / 1000),
    utskrift: utskrift.map(([h, t]) => [h, String(t).replace(/\+?\d[\d ]{7,}/g, "[nummer]")]), ...linje }).catch((e) => logg.push("telefon-slutt feilet " + e.message));
  return { turer, kundeFerdig, laPa };
}

async function enSamtale(personId, oppsett, ut) {
  const WebSocket = (await import(path.join(ROT, "node_modules/ws/index.js"))).default;
  const { HttpsProxyAgent } = await import(path.join(ROT, "node_modules/https-proxy-agent/dist/index.js"));
  const agent = process.env.HTTPS_PROXY ? new HttpsProxyAgent(process.env.HTTPS_PROXY) : undefined;
  const ekteFetch = globalThis.fetch;
  const stoppet = [];
  globalThis.fetch = async (url, opt = {}) => {
    if (url instanceof Request) { opt = { method: url.method, headers: Object.fromEntries(url.headers), body: await url.text() }; url = url.url; }
    const h = opt.headers || {};
    if (h.Upgrade === "websocket") {
      const { Upgrade, ...hode } = h;
      const ws = new WebSocket(String(url).replace(/^https/, "wss"), { headers: hode, agent });
      await new Promise((ok, feil) => { ws.once("open", ok); ws.once("error", feil); ws.once("unexpected-response", (q, r) => feil(new Error("HTTP " + r.statusCode))); });
      ws.accept = () => {};
      return { webSocket: ws, status: 101 };
    }
    if (/api\.openai\.com|generativelanguage|api\.elevenlabs\.io|ws\.geonorge\.no/.test(String(url))) return ekteFetch(url, opt); // Kartverket: ekte adresseoppslag (sim50h hadde det stengt)
    // SSBs navnesøk (sjekk_navn): containeren når ikke ssb.no. Navnene i personer.json finnes (mange bærere), alt annet ikke,
    // omtrent som i ekte SSB-tall (Ødegård 4230, Odegard 11). SIM_SSB=ekte bruker ekte SSB.
    if (/ssb\.no\/_\/service\/mimir\/nameSearch/.test(String(url)) && process.env.SIM_SSB !== "ekte") {
      const q = new URL(String(url)).searchParams.get("name").toUpperCase();
      const kjente = new Set(lesJson(PERSONFIL).flatMap((p) => String(p.navn).toUpperCase().split(/\s+/)));
      return new Response(JSON.stringify({ response: { docs: kjente.has(q) ? [{ name: q, count: 3000, type: "family" }] : [] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (/ssb\.no/.test(String(url))) return ekteFetch(url, opt);
    stoppet.push(String(url).slice(0, 90));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const person = lesJson(PERSONFIL).find((p) => p.id === personId);
  const profiler = lesJson(PROFILFIL);
  // SIM_EVA=halv: annenhver samtale (partall) med kvinnestemmen Eva, slik kunden kan velge i profilen («stemme: kvinne»).
  const eva = process.env.SIM_EVA === "alle" || (process.env.SIM_EVA === "halv" && parseInt(personId, 10) % 2 === 0)
    || (process.env.SIM_EVA === "odde" && parseInt(personId, 10) % 2 === 1); // odde: motsatt av halv, for å skille stemme fra oppgave
  const profil = { ...profiler[person.bransje], ...(eva ? { stemme: "kvinne" } : {}) };
  fs.mkdirSync(ut, { recursive: true });

  // KV i minnet, delt av begge workerne
  const lager = new Map();
  const kv = {
    get: async (k, type) => { const v = lager.get(k); return v == null ? null : type === "json" ? JSON.parse(v) : v; },
    put: async (k, v) => { lager.set(k, typeof v === "string" ? v : JSON.stringify(v)); },
    delete: async (k) => { lager.delete(k); },
    list: async ({ prefix = "" } = {}) => ({ keys: [...lager.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  };
  const kid = "sim-" + person.bransje;
  await kv.put("kunde:" + kid, JSON.stringify(profil));
  // Preben 3.12: hver bedrift tester med adresser nær sin egen. Innringeren får en ekte adresse i nærheten av firmaet
  // (samme husnummer som i personer.json, så retting-scenariene stemmer), unntatt «utenfor», som skal ligge utenfor
  // området. SIM_NAER=av bruker adressene i personer.json. Gatelisten legges i KV, som for en kunde som har hatt samtaler før.
  if (process.env.SIM_NAER !== "av") {
    const sekM = await import(path.join(ROT, "worker/sekretar-worker.js"));
    const naer = await sekM.naerGater(profil).catch(() => []);
    if (naer.length) {
      await kv.put("naergater:" + kid, JSON.stringify({ adr: `${profil.adresse || ""}|${profil.omraade || ""}`, gater: naer }));
      if (person.scenario !== "utenfor") {
        const ny = await naerAdresse(naer, person, ekteFetch);
        if (ny) {
          // Saken nevner av og til gaten («ga først feil husnummer i Solheimsgaten»): bytt gatenavnet der også.
          const gml = String(person.adresse).split(/\s*\d/)[0].trim(), nyGate = ny.split(/\s*\d/)[0].trim();
          for (const f of ["sak", "feil", "forventet", "tid"]) if (typeof person[f] === "string") person[f] = person[f].split(gml).join(nyGate);
          person.opprinneligAdresse = person.adresse; person.adresse = ny;
        }
      }
    }
  }
  // SMS som hos en kunde som er live (bekreftelse og rettelenke). SIM_SMS=av: uten SMS, som før 3.12.
  const medSms = process.env.SIM_SMS !== "av";
  await kv.put("tillegg:" + kid, JSON.stringify({ telefon: { nummer: "+4755000001" }, kalender: { pa: !!profil.kalender }, ...(medSms ? { live: true } : {}) }));
  await kv.put("chat:" + kid, JSON.stringify({ aktiv: true }));

  const sekMod = await import(path.join(ROT, "worker/sekretar-worker.js")), sek = sekMod.default;
  const sekEnv = { KUNDER: kv, TWILIO_AUTH_TOKEN: "test", OPENAI_API_KEY: NOKKEL, _maal: { talesek: 0, vent: [] },
    ...(medSms ? { SMS_PA: "ja", TWILIO_ACCOUNT_SID: "ACsim", TWILIO_FROM: "+4755000001", SMS_SVAR_NR: "+4740000001", SEKRETAR_URL: "https://sekretar.sim" } : {}) };
  const verktoy = []; let slutt = null;
  const sekJobber = [];
  const SEKRETAR = { fetch: async (req) => {
    const u = new URL(req.url), body = await req.clone().text();
    const r = await sek.fetch(req, sekEnv, { waitUntil: (p) => { sekJobber.push(p); } });
    const svar = await r.clone().text();
    if (u.pathname === "/telefon/verktoy") { try { const b = JSON.parse(body), s = JSON.parse(svar); const args = { ...(b.args || {}) }; if (b.fra && ("mobil" in args || /send_|legg_igjen|venteliste/.test(b.navn))) { const r = sekMod.rettMobil(args.mobil, b.fra); args.mobil = r === args.mobil ? r : r + " (nummeret de ringer fra, slik sekretæren lagrer det)"; } verktoy.push({ navn: b.navn, args, res: s.res }); } catch {} }
    if (u.pathname === "/telefon/slutt") { try { slutt = JSON.parse(body); } catch {} }
    return r;
  } };
  const ring = await import(path.join(ROT, "worker/ringeagent-worker.js"));
  const logg = [];
  const origLog = console.log;
  console.log = (...a) => { logg.push(a.map(String).join(" ")); };
  const env = { OPENAI_API_KEY: NOKKEL, GEMINI_API_KEY: process.env.GEMINI_API_KEY, ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
    MOTOR: "gemini", TWILIO_AUTH_TOKEN: "test", KUNDER: kv, SEKRETAR, SEKRETAR_URL: "https://sekretar.sim",
    ...(oppsett === "gemini" ? { STEMME_MOTOR: "gemini" } : {}),
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(GEMINI_|VAD_|DYTT_|ELEVENLABS_|LYTT|HILSEN_|AVBRYT|ANDRE_ORE|NAVNEFORSOK|LYD_DEBUG)/.test(k))) };
  if (oppsett === "gemini") env.STEMME_MOTOR = "gemini";

  const system = `Du er ${person.navn}, en kunde som ringer ${profil.navn} (${profil.bransje}). Du snakker med firmaets telefonsekretær.\n` +
    `Saken din: ${person.sak}\nNår det passer: ${person.tid}\nMobilnummeret ditt: ${person.mobil} (du ringer fra dette nummeret)\nAdressen din: ${person.adresse}\n` +
    `Scenario: ${person.scenario}: ${person.scenarioTekst}${person.feil ? `\nFeil du sier først: ${person.feil}` : ""}\n\n` +
    `Regler: Snakk som et ekte menneske i telefonen, kort (én eller to setninger), på norsk. Gi opplysninger når sekretæren spør, ikke alt på en gang. ` +
    `Svar på det sekretæren faktisk sa (du hører det gjennom telefonen, så det kan være feilhørt). Forstår du ikke, eller blir det stille, reager som et menneske («Hallo?», «Hva sa du?»). ` +
    `Sier sekretæren noe feil om deg (navn, nummer, adresse), rett det. Når saken er ordnet eller du gir opp, si ha det. ` +
    `Svar med JSON: {"si": "det du sier", "ferdig": true hvis du har sagt ha det og er ferdig}.`;
  let t0 = Date.now(), turer = [], kundeFerdig = false, laPa = false, lydStart = [], pauser = 0, pauseMs = 0, klarer = 0, stilleTeller = 0;
  if (oppsett === "tekst") {
    // Tekstsimulering (Preben 4.12: billigere testing): samme instruksjoner, verktøy og sekretær, men uten lyd.
    ({ turer, kundeFerdig, laPa } = await tekstSamtale({ ring, env, kid, fra: "+47" + person.mobil, person, system, logg }));
    console.log = origLog;
  } else {
    t0 = Date.now(); const pos = () => Math.floor((Date.now() - t0) * 8);
    const MAKS = 8000 * 360;
    const sporAda = new Int16Array(MAKS), sporInn = new Int16Array(MAKS);
    const skriv = (spor, bytes, fra) => { for (let i = 0; i < bytes.length && fra + i < MAKS; i++) spor[fra + i] = ULAW[bytes[i]]; };
    let adaPos = 0, sisteAda = 0, lukket = false;
    const lytt = {};
    const tlf = {
      addEventListener: (t, f) => { (lytt[t] ||= []).push(f); },
      send: (s) => {
        const e = JSON.parse(s);
        if (e.event === "media") {
          const b = Buffer.from(e.media.payload, "base64");
          if (!sisteAda || Date.now() - sisteAda > 1500) lydStart.push(Date.now());
          adaPos = Math.max(adaPos, pos()); skriv(sporAda, b, adaPos); adaPos += b.length; sisteAda = Date.now();
        } else if (e.event === "clear") { sporAda.fill(0, pos(), adaPos); adaPos = pos(); klarer++; }
      },
      close: () => { lukket = true; },
    };
    const emit = (o) => (lytt.message || []).forEach((f) => f({ data: JSON.stringify(o) }));
    const cid = "CAsim" + crypto.randomBytes(4).toString("hex"), fra = "+47" + person.mobil, ts = String(Date.now());
    const sig = crypto.createHmac("sha256", "test").update(`inn|${cid}|${fra}|${ts}|${kid}`).digest("hex");
    ring.koblSamtale(env, tlf, { modus: "inn", cid, fra, ts, sig, kunde: kid }).catch((e) => logg.push("koblSamtale feilet: " + e.message));
    await vent(200);
    emit({ event: "start", start: { callSid: cid, streamSid: "MZsim", customParameters: { modus: "inn", cid, fra, ts, sig, kunde: kid } } });

    // Telefonlinjen: 20 ms biter. Innringerens lyd når det er hans tur, ellers stillhet med støy.
    let ko = Buffer.alloc(0), fro = 777;
    const tilf = () => { fro = (fro * 1103515245 + 12345) & 0x7fffffff; return fro / 0x7fffffff - 0.5; };
    const takt = setInterval(() => {
      let bit = ko.subarray(0, 160); ko = ko.subarray(160);
      if (bit.length < 160) {
        const stille = Buffer.alloc(160 - bit.length);
        for (let i = 0; i < stille.length; i++) stille[i] = tilUlaw(Math.round(tilf() * person.stoyNiva * 3.4));
        bit = Buffer.concat([bit, stille]);
      }
      skriv(sporInn, bit, pos()); emit({ event: "media", media: { track: "inbound", payload: bit.toString("base64") } });
    }, 20);

    const gain = Math.pow(10, person.styrkeDb / 20);
    const instruks = `${person.dialektInstruks} ${person.tydelighetInstruks} Du er en kunde som ringer et firma i telefonen.`;
    const si = async (tekst) => {
      const pcm = await opplesing(tekst, person.stemme, instruks);
      const st = {}, deler = [];
      for (let i = 0; i < pcm.length; i += 9600) deler.push(Buffer.from(ring.pcm24kTilUlaw(pcm.subarray(i, i + 9600).toString("base64"), st), "base64"));
      const u = Buffer.concat(deler);
      for (let i = 0; i < u.length; i++) u[i] = tilUlaw(Math.round(ULAW[u[i]] * gain + tilf() * person.stoyNiva * 3.4));
      ko = Buffer.concat([ko, u]);
      const ferdig = Date.now() + u.length / 8;
      await vent(u.length / 8);
      return ferdig;
    };
    const petterFerdig = () => sisteAda && Date.now() - sisteAda > 1100 && adaPos <= pos();

    const historikk = [];
    let sisteSlutt = Date.now();
    if (person.sierHallo) { await vent(400); sisteSlutt = await si("Hallo?"); turer.push({ kunde: "Hallo? (mens hilsenen starter)" }); }
    for (let tur = 0; tur < 18 && !lukket; tur++) {
      // vent på at Petter har svart og snakket ferdig
      const segFra = Math.min(adaPos, pos());
      const fortur = lydStart.length;
      let k = 0;
      for (; k < 250 && !lukket && !(lydStart.length > fortur && petterFerdig()); k++) await vent(100);
      const svartid = lydStart.length > fortur ? (lydStart[fortur] - sisteSlutt) / 1000 : null;
      if (lukket && lydStart.length === fortur) break;
      let hort = "";
      if (lydStart.length > fortur) {
        const seg = sporAda.slice(segFra, adaPos);
        hort = seg.length > 800 ? await skrivNed(wav8k(seg)).catch((e) => `(nedskriving feilet: ${e.message})`) : "";
      } else { stilleTeller++; hort = "(stille i 25 sekunder)"; }
      if (turer.length) turer[turer.length - 1].svartid = svartid;
      if (kundeFerdig) { turer.push({ petterHort: hort }); break; }
      historikk.push({ role: "user", content: `Sekretæren: ${hort || "(sa ingenting)"}` });
      const svar = await chat("gpt-4.1-mini", system, historikk, true, 0.8).catch(() => ({ si: "Hallo?", ferdig: false }));
      const tekst = String(svar.si || "Hallo?").slice(0, 400);
      historikk.push({ role: "assistant", content: JSON.stringify({ si: tekst, ferdig: !!svar.ferdig }) });
      if (lukket) { turer.push({ petterHort: hort }); break; }
      turer.push({ petterHort: hort, kunde: tekst });
      sisteSlutt = await si(tekst);
      if (svar.ferdig) kundeFerdig = true;
      if (Date.now() - t0 > 5 * 60 * 1000) break;
    }
    // gi Petter tid til å si ha det og legge på
    for (let k = 0; k < 120 && !lukket; k++) await vent(100);
    laPa = lukket;
    clearInterval(takt);
    (lytt.close || []).forEach((f) => f({}));
    await vent(2500);
    console.log = origLog;

    // pauser midt i Petters tale (200-1500 ms stillhet med tale før og etter innen samme replikk)
    const lengde = Math.min(MAKS, Math.max(adaPos, pos()) + 4000);
    let st = -1, talt = false;
    for (let i = 0; i < lengde; i += 80) {
      let stille = true; for (let j = i; j < i + 80 && j < lengde; j++) if (Math.abs(sporAda[j]) >= 400) { stille = false; break; }
      if (stille) { if (st < 0) st = i; } else { if (st >= 0 && talt) { const ms = (i - st) / 8; if (ms >= 200 && ms <= 1500) { pauser++; pauseMs += ms; } } st = -1; talt = true; }
    }
    const miks = Buffer.alloc(lengde * 2);
    for (let i = 0; i < lengde; i++) miks.writeInt16LE(Math.max(-32768, Math.min(32767, sporAda[i] + sporInn[i])), i * 2);
    fs.writeFileSync(path.join(ut, "samtale.pcm"), miks);
    try { execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", path.join(ut, "samtale.pcm"), "-b:a", "32k", path.join(ut, "samtale.mp3")]); fs.unlinkSync(path.join(ut, "samtale.pcm")); } catch {}
  }

  // Vent på etterarbeidet i sekretæren (sammendrag og sikkerhetsnettet). Sendte den en beskjed fordi ingenting annet ble
  // sendt, telles den som et verktøykall, slik firmaet ser den.
  for (let i = 0; i < 20 && !slutt; i++) await vent(250);
  await Promise.allSettled(sekJobber.splice(0));
  // Sekretæren lager sin egen måler per forespørsel (Object.create(env)), så sekEnv._maal ser ikke sikkerhetsnettet.
  // Les heller innboksen: beskjeden står der slik firmaet ser den.
  const nett = ((await kv.get("chatinnboks:" + kid, "json")) || []).find((x) => /^Automatisk etter telefonsamtale/.test(x.beskjed || x.tekst || ""));
  if (nett) verktoy.push({ navn: "legg_igjen_beskjed", args: { navn: nett.navn, mobil: "+47" + person.mobil + " (nummeret de ringer fra)", beskjed: String(nett.beskjed || nett.tekst).split("\n\n")[0] }, res: { ok: true }, sikkerhetsnett: true });
  const samtaleLogg = slutt && Array.isArray(slutt.utskrift) && slutt.utskrift.length
    ? slutt.utskrift.map((x) => `${x[0] === "kunde" ? "Kunde" : "Sekretær"}: ${x[1]}`)
    : logg.filter((l) => /^\[\d+:\d\d\] /.test(l) || / (Kunde|Petter|Eva): /.test(l));
  const svartider = turer.map((t) => t.svartid).filter((x) => x != null);
  const maal = {
    sekunder: Math.round((Date.now() - t0) / 1000), forsteLyd: lydStart.length ? +((lydStart[0] - t0) / 1000).toFixed(2) : null,
    svartider, svartidMedian: svartider.length ? +[...svartider].sort((a, b) => a - b)[Math.floor(svartider.length / 2)].toFixed(2) : null,
    svartidMaks: svartider.length ? +Math.max(...svartider).toFixed(2) : null, pauserITale: pauser, pauseMs: Math.round(pauseMs),
    avbrudd: klarer, stillePerioder: stilleTeller, laPa, kundeSaHaDet: kundeFerdig,
    elevenlabsFeil: logg.filter((l) => /ElevenLabs feilet/.test(l)).length, simForsok: tregApi,
  };
  // Etter samtalen: innringeren får SMS med det som ble notert. 8 av 10 leser den og svarer med riktig navn/adresse (fast per innringer),
  // slik en ekte kunde kanskje gjør. Resultatet viser både før og etter rettingen.
  const etterSms = { sms: [], rettet: [] };
  if (medSms) {
    await Promise.allSettled(sekJobber.splice(0));
    etterSms.sms = (((await kv.get("smslogg:" + kid, "json")) || {}).siste || []).map((x) => x.tekst);
    const inn = (await kv.get("chatinnboks:" + kid, "json")) || [], timer = (await kv.get("timer:" + kid, "json")) || [];
    const rader = [...inn.filter((x) => x.k).map((x) => ({ navn: x.navn, adresse: x.adresse })),
      ...timer.filter((t) => t.kilde === "telefon").map((t) => ({ navn: t.navn, adresse: t.adresse, time: true }))];
    const sjekker = parseInt(crypto.createHash("sha1").update("sms" + person.id).digest("hex").slice(0, 6), 16) % 10 < 8;
    const lik = (a, b) => String(a || "").toLowerCase().replace(/[^\p{L}\d]/gu, "") === String(b || "").toLowerCase().replace(/[^\p{L}\d]/gu, "");
    const gate = (a) => String(a || "").split(",")[0];
    // Innringeren svarer på SMS-en med det riktige (Preben 3.12: ingen lenke). Svaret går til /twilio/sms som hos Twilio.
    for (const l of etterSms.sms.length && sjekker ? rader.slice(0, 1) : []) {
      const befaring = profil.type === "befaring";
      const navnFeil = !lik(l.navn, person.navn), adrFeil = befaring && !lik(gate(l.adresse), gate(person.adresse));
      if (!navnFeil && !adrFeil) continue;
      const body = [navnFeil && `Navnet mitt er ${person.navn}`, adrFeil && `adressen er ${person.adresse}`].filter(Boolean).join(", og ") + ".";
      const adr = "https://sekretar.sim/twilio/sms", felt = { From: "+47" + person.mobil, To: sekEnv.SMS_SVAR_NR, Body: body };
      const r = await sek.fetch(new Request(adr, { method: "POST", body: new URLSearchParams(felt),
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": await sekMod.twilioSignatur(sekEnv.TWILIO_AUTH_TOKEN, adr, felt) } }),
        sekEnv, { waitUntil: (p) => sekJobber.push(p) }).then((x) => x.text()).catch((e) => "feil: " + e.message);
      await Promise.allSettled(sekJobber.splice(0));
      const etter = [...((await kv.get("chatinnboks:" + kid, "json")) || []), ...((await kv.get("timer:" + kid, "json")) || [])].find((x) => x.smsSvar);
      etterSms.rettet.push({ svar: body, kvittering: (r.match(/<Message>([^<]*)/) || [])[1] || "", for: [l.navn, l.adresse].filter(Boolean).join(", "),
        etter: etter ? [etter.navn, etter.adresse].filter(Boolean).join(", ") : "(ikke rettet)" });
    }
  }
  const res = { id: person.id, oppsett, sekretar: eva ? "Eva" : "Petter", person, etterSms, firma: profil.navn, turer, verktoy, utskrift: slutt && slutt.utskrift, samtaleLogg,
    feillogg: logg.filter((l) => /feil|Feil|error|Error/.test(l)).slice(0, 30), stoppet: [...new Set(stoppet)].slice(0, 20), maal, ...(process.env.LYTT_DEBUG || process.env.LYD_DEBUG ? { debug: logg.slice(0, 600) } : {}) };
  res.dom = await dom(res, profil, oppsett === "tekst" ? Number(opsjoner.dommer) || 1 : undefined).catch((e) => ({ feil: [{ kategori: "annet", alvor: "liten", hva: "Dommeren feilet: " + e.message }] }));
  fs.writeFileSync(path.join(ut, "resultat.json"), JSON.stringify(res, null, 1));
  console.log(`${person.id} [${oppsett}] poeng ${res.dom.poeng} mål ${res.dom.maalNaadd ? "ja" : "nei"} (praktisk ${res.dom.maalPraktisk ? "ja" : "nei"}), ${res.dom.feil ? res.dom.feil.length : 0} feil, svartid ${maal.svartidMedian}s, pauser ${maal.pauserITale}`);
  process.exit(0);
}

// ---------- dommeren ----------
export const KATEGORIER = ["hørte feil", "uttale/stemme", "stillhet/treghet", "hakking/pauser", "avbrøt/kuttet", "feil informasjon", "oppdiktet",
  "booking/beskjed", "manglende opplysninger", "gjentar seg", "unødvendig spørsmål", "tone/språk", "avslutning", "teknisk feil", "annet"];
// Dommeren svinger mye fra gang til gang (samme 50 samtaler 2.12: 20 % og 48 % «mål nådd»). Derfor dømmes hver
// samtale tre ganger: flertallet avgjør målene, poengene er snittet, og feillisten er fra den midterste dommen.
async function domFlertall(res, profil, n = Number(opsjoner.dommer) || 3) {
  const d = (await Promise.all(Array.from({ length: n }, () => dom1(res, profil).catch(() => null)))).filter(Boolean);
  if (!d.length) throw new Error("ingen dom");
  const flertall = (k) => d.filter((x) => x[k]).length * 2 > d.length;
  d.sort((a, b) => (Number(a.poeng) || 0) - (Number(b.poeng) || 0));
  const midt = d[Math.floor(d.length / 2)];
  return { ...midt, maalNaadd: flertall("maalNaadd"), maalPraktisk: flertall("maalPraktisk"),
    poeng: +(d.reduce((x, y) => x + (Number(y.poeng) || 0), 0) / d.length).toFixed(1), dommer: d.map((x) => [x.maalNaadd, x.maalPraktisk, x.poeng]) };
}
const dom = domFlertall;
async function dom1(res, profil) {
  const system = "Du er en streng kvalitetskontrollør for en KI-telefonsekretær som skal selges til norske småbedrifter. " +
    "Finn alle feil som en ekte kunde eller firmaeier ville reagert på. Vær konkret og sitér. Ikke finn på feil som ikke står i dataene. Svar med JSON.";
  const bruker = `FIRMAET (sekretærens instruksjoner bygger på dette):\n${JSON.stringify({ navn: profil.navn, type: profil.type, apentTekst: profil.apentTekst, tjenester: profil.tjenester, ekstra: profil.ekstra, kalender: profil.kalender })}\n\n` +
    `INNRINGEREN (fasit):\n${JSON.stringify({ navn: res.person.navn, mobil: res.person.mobil, adresse: res.person.adresse, sak: res.person.sak, tid: res.person.tid, scenario: res.person.scenario, feilSagtForst: res.person.feil, forventet: res.person.forventet, dialekt: res.person.dialekt, tydelighet: res.person.tydelighet, styrke: res.person.styrke, stoy: res.person.stoy })}\n\n` +
    `SAMTALEN, slik sekretæren logget den (Kunde = det sekretæren HØRTE kunden si, Petter/Eva = det sekretæren sa):\n${res.samtaleLogg.join("\n") || "(tom)"}\n\n` +
    `SAMTALEN, slik innringeren opplevde den (petterHort = det innringeren hørte, kunde = det innringeren faktisk sa, svartid = sekunder fra innringeren var ferdig til sekretæren begynte å snakke):\n${JSON.stringify(res.turer)}\n\n` +
    `VERKTØY sekretæren brukte (booking, beskjed osv.) med svar:\n${JSON.stringify(res.verktoy).slice(0, 4000)}\n\n` +
    `MÅLINGER: ${JSON.stringify(res.maal)}\n\n` +
    (res.etterSms ? `ETTER SAMTALEN: SMS-er innringeren fikk: ${JSON.stringify(res.etterSms.sms)}. Innringeren svarte på SMS-en med rettelser: ${JSON.stringify(res.etterSms.rettet)} (det som står under «etter» er det firmaet nå har lagret).\n\n` : "") +
    `Gi JSON: {"maalNaadd": true/false (fikk kunden det den trengte, med riktige opplysninger lagret), ` +
    `"maalPraktisk": true/false (firmaet fikk en booking eller beskjed om RIKTIG sak, med et nummer som når kunden, riktig dag/tid hvis det ble booket, og en adresse firmaet finner fram til ved befaring; ` +
    `små stavefeil i navn eller adresse teller ikke, fordi kunden får SMS med lenke der de retter navn og adresse, og firmaet ringer kunden uansett), "maalPraktiskHvorfor": "én kort setning", "poeng": 0-10 (10 = like bra som en dyktig menneskelig sekretær), ` +
    `"opplysninger": {"navn": "riktig/feil/mangler/ikke aktuelt", "mobil": "...", "adresse": "...", "tid": "..."}, ` +
    `"feil": [{"kategori": en av ${JSON.stringify(KATEGORIER)}, "alvor": "kritisk" (kunden ville gitt opp eller fått feil hjelp, eller feil data lagret) | "stor" (tydelig irriterende eller uprofesjonelt) | "liten", "hva": "kort beskrivelse", "sitat": "kort sitat"}], ` +
    `"bra": "én setning om hva som fungerte"}. Svartid over 3 s eller pauser midt i setninger teller som feil. Det innringeren hørte (petterHort) avslører dårlig uttale. Forskjell mellom det kunden sa og det sekretæren hørte avslører hørselsfeil.`;
  const tekstNotat = res.oppsett === "tekst" ? "MERK: Dette er en tekstsimulering uten lyd. Ikke vurder svartid, pauser, uttale, stemme eller avbrudd, og ikke gi feil i de kategoriene. " +
    "«Kunde» i sekretærens logg og «sekretarenHorte» er det telefonlyttingen hørte; det kan være feilhørt med vilje. Vurder hvordan sekretæren håndterer feilhøringen.\n\n" : "";
  return chat("gpt-4.1", system, tekstNotat + bruker, true, 0.2);
}

// ---------- kjor: mange samtaler ----------
async function kjor(ut) {
  const personer = lesJson(PERSONFIL);
  const stemmer = (opsjoner.stemme || "el,gemini").split(",");
  const bare = opsjoner.bare ? new Set(opsjoner.bare.split(",")) : null;
  const parallelt = Number(opsjoner.parallelt) || 5;
  const jobber = [];
  for (const p of personer) for (const s of stemmer) if (!bare || bare.has(p.id)) jobber.push([p.id, s]);
  fs.mkdirSync(ut, { recursive: true });
  let neste = 0, ferdig = 0;
  const start = Date.now();
  const arbeider = async () => {
    while (neste < jobber.length) {
      const [id, s] = jobber[neste++];
      const mappe = path.join(ut, `${id}--${s}`);
      if (fs.existsSync(path.join(mappe, "resultat.json"))) { ferdig++; continue; }
      await new Promise((ok) => {
        const barn = spawn(process.execPath, [fileURLToPath(import.meta.url), "en", id, s, mappe], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
        let tekst = "";
        barn.stdout.on("data", (d) => { tekst += d; });
        barn.stderr.on("data", (d) => { tekst += d; });
        const vakt = setTimeout(() => barn.kill("SIGKILL"), 9 * 60 * 1000);
        barn.on("exit", () => { clearTimeout(vakt); ferdig++; console.log(`[${ferdig}/${jobber.length} ${Math.round((Date.now() - start) / 60000)} min] ${tekst.trim().split("\n").slice(-1)[0] || id + " (ingen utdata)"}`); ok(); });
      });
    }
  };
  await Promise.all(Array.from({ length: parallelt }, arbeider));
  await rapport(ut);
}

// ---------- rapport ----------
async function rapport(ut) {
  const res = fs.readdirSync(ut).map((d) => path.join(ut, d, "resultat.json")).filter((f) => fs.existsSync(f)).map(lesJson);
  const snitt = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);
  const pst = (a) => `${Math.round(100 * snitt(a.map((x) => (x ? 1 : 0))))} %`;
  const gruppe = (nokkel) => { const g = {}; for (const r of res) (g[nokkel(r)] ||= []).push(r); return g; };
  const linje = (navn, rs) => {
    const alle = rs.flatMap((r) => (r.dom && r.dom.feil) || []);
    return `| ${navn} | ${rs.length} | ${snitt(rs.map((r) => Number(r.dom && r.dom.poeng) || 0)).toFixed(1)} | ${pst(rs.map((r) => r.dom && r.dom.maalNaadd))} | ${pst(rs.map((r) => r.dom && r.dom.maalPraktisk))} | ` +
      `${alle.filter((f) => f.alvor === "kritisk").length} | ${alle.filter((f) => f.alvor === "stor").length} | ${alle.filter((f) => f.alvor === "liten").length} | ` +
      `${median(rs.flatMap((r) => r.maal.svartider)).toFixed(1)} s | ${snitt(rs.map((r) => r.maal.pauserITale)).toFixed(1)} |`;
  };
  const hode = "| | samtaler | poeng (0-10) | mål nådd (alt riktig) | mål nådd (praktisk) | kritiske | store | små | svartid (median) | pauser i tale per samtale |\n|---|---|---|---|---|---|---|---|---|---|";
  const tabell = (tittel, g) => `### ${tittel}\n\n${hode}\n${Object.entries(g).sort().map(([k, v]) => linje(k, v)).join("\n")}\n`;
  const alleFeil = res.flatMap((r) => ((r.dom && r.dom.feil) || []).map((f) => ({ ...f, samtale: `${r.id}--${r.oppsett}` })));
  const perKat = {};
  for (const f of alleFeil) { const k = (perKat[f.kategori] ||= { kritisk: 0, stor: 0, liten: 0 }); k[f.alvor] = (k[f.alvor] || 0) + 1; }
  const katTabell = "| kategori | kritiske | store | små |\n|---|---|---|---|\n" + Object.entries(perKat).sort((a, b) => (b[1].kritisk * 9 + b[1].stor * 3 + b[1].liten) - (a[1].kritisk * 9 + a[1].stor * 3 + a[1].liten))
    .map(([k, v]) => `| ${k} | ${v.kritisk} | ${v.stor} | ${v.liten} |`).join("\n");
  let topp = "";
  if (NOKKEL && alleFeil.length) {
    const s = await chat("gpt-4.1", "Du er produktsjef for en norsk KI-telefonsekretær. Du grupperer feil fra testsamtaler til konkrete ting som må fikses. Svar med JSON.",
      `Her er alle feil fra ${res.length} simulerte samtaler (samtale-id, kategori, alvor, beskrivelse, sitat):\n${alleFeil.map((f) => `${f.samtale} | ${f.kategori} | ${f.alvor} | ${f.hva} | ${f.sitat || ""}`).join("\n").slice(0, 60000)}\n\n` +
      `Grupper dem i de viktigste problemene (høyst 15), sortert etter hvor mye de skader salget (alvor × hvor ofte). Gi {"problemer":[{"tittel","antall" (antall samtaler),"alvor","hvorfor","eksempler" (2-3 samtale-id + sitat),"forslag" (konkret hva som bør endres i sekretæren)}]}`, true, 0.2);
    topp = (s.problemer || []).map((p, i) => `### ${i + 1}. ${p.tittel}\n**${p.antall} samtaler, ${p.alvor}.** ${p.hvorfor}\n\n- Eksempler: ${(Array.isArray(p.eksempler) ? p.eksempler : [p.eksempler]).join("; ")}\n- Forslag: ${p.forslag}\n`).join("\n");
  }
  const verst = [...res].sort((a, b) => (Number(a.dom && a.dom.poeng) || 0) - (Number(b.dom && b.dom.poeng) || 0)).slice(0, 10);
  const md = `# Simulerte telefonsamtaler: ${res.length} samtaler\n\nLaget ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC med tools/sim/simuler.mjs. ` +
    `Hver samtale: en KI-innringer med egen dialekt, styrke, tydelighet og støy ringer en kundes telefonlinje, og en dommer (gpt-4.1) leser samtalen etterpå.\n\n` +
    `## Totalt\n\n${hode}\n${linje("alle", res)}\n\n## De viktigste problemene\n\n${topp || "(ingen)"}\n\n## Feil per kategori\n\n${katTabell}\n\n## Fordelt\n\n` +
    tabell("Stemme (el = ElevenLabs, gemini = Gemini-stemmen)", gruppe((r) => r.oppsett)) + "\n" + tabell("Bransje", gruppe((r) => r.person.bransje)) + "\n" +
    tabell("Scenario", gruppe((r) => r.person.scenario)) + "\n" + tabell("Dialekt", gruppe((r) => r.person.dialekt)) + "\n" +
    tabell("Tydelighet", gruppe((r) => r.person.tydelighet)) + "\n" + tabell("Styrke", gruppe((r) => r.person.styrke)) + "\n" + tabell("Støy", gruppe((r) => r.person.stoy)) +
    `\n## De 10 dårligste samtalene\n\n${verst.map((r) => `- **${r.id}--${r.oppsett}** (${r.dom && r.dom.poeng}/10): ${((r.dom && r.dom.feil) || []).filter((f) => f.alvor !== "liten").map((f) => f.hva).join("; ")}`).join("\n")}\n`;
  fs.writeFileSync(path.join(ut, "rapport.md"), md);
  fs.writeFileSync(path.join(ut, "alle-feil.json"), JSON.stringify(alleFeil, null, 1));
  console.log(`Rapport: ${path.join(ut, "rapport.md")}`);
}

if (kommando === "lag") await lag();
else if (kommando === "lag-ekte") await lagEkte(arg[0], arg[1], arg[2], Number(opsjoner.antall) || 220);
else if (kommando === "lag-flere") await lagFlere(arg[0], Number(opsjoner.antall) || 22);
else if (kommando === "en") {
  // Et ubehandlet tidsavbrudd krasjet av og til en samtale uten spor (2.12). Skriv hele stakken til mappa, så vi ser om det er Petter eller testen.
  const krasj = (e) => { try { fs.mkdirSync(arg[2], { recursive: true }); fs.writeFileSync(path.join(arg[2], "krasj.txt"), String((e && e.stack) || e)); } catch {} console.error("KRASJ", e); process.exit(1); };
  process.on("unhandledRejection", krasj); process.on("uncaughtException", krasj);
  await enSamtale(arg[0], arg[1], arg[2]);
}
else if (kommando === "kjor") await kjor(arg[0]);
else if (kommando === "rapport") await rapport(arg[0]);
else if (kommando === "dom") {
  // Dømmer ferdige samtaler på nytt (for eksempel etter at dommerens spørsmål er endret): node tools/sim/simuler.mjs dom <utmappe>
  const profiler = lesJson(PROFILFIL);
  const mapper = fs.readdirSync(arg[0]).map((d) => path.join(arg[0], d, "resultat.json")).filter((f) => fs.existsSync(f));
  for (let i = 0; i < mapper.length; i += 5) await Promise.all(mapper.slice(i, i + 5).map(async (f) => {
    const res = lesJson(f), profil = profiler[res.person.bransje] || {};
    res.dom = await dom(res, profil).catch((e) => ({ ...res.dom, domFeil: e.message }));
    fs.writeFileSync(f, JSON.stringify(res, null, 2));
  }));
  await rapport(arg[0]);
}
else console.log("Bruk: lag | kjor <utmappe> [stemme=el,gemini] [parallelt=5] [bare=id] | rapport <utmappe>");
