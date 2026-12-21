// Orvelo ringeagent: Cloudflare Worker
//
// Flyt:
//   1. Kunden åpner «ring meg»-siden (GET /), skriver inn mobilnummer og krysser av for samtykke.
//   2. POST /kode  -> vi sender en SMS-kode for å bekrefte at nummeret er kundens eget (dobbelt samtykke).
//   3. POST /ring  -> riktig kode? Da ringer Telnyx (norsk nummer) eller Twilio kunden, og samtalen kobles til Grok.
//   4. GET  /media -> WebSocket mellom telefonlyden (Telnyx/Twilio) og Gemini Live (stemmen Aoede), eller Grok som reserve.
//   Innringing (Telnyx eller Twilio): ringer noen nummeret, svarer agenten, spør hvilket firma de ringer fra, henter
//   firmaets KI-sekretær (laget med /lag i orvelo-sekretar) og spiller den, så de hører hvordan den høres ut.
//   SMS (kode og bookinglenke) sendes alltid via Twilio, fra avsendernavnet «Orvelo».
//   Under samtalen kan agenten sende bookinglenken på SMS og sende Preben et sammendrag på e-post.
//
// Innstillinger (Cloudflare: Worker -> Settings -> Variables and Secrets):
//   OPENAI_API_KEY       (Secret, valgfri)  reserve: OpenAI Realtime (Petter = cedar, Eva = marin). Brukes når Gemini ikke er satt opp.
//   OPENAI_MODELL        (Text,   valgfri)  standard «gpt-realtime-2.1»
//   OPENAI_STEMME        (Text,   valgfri)  standard «cedar» (Preben valgte den 2026-11-17)
//   OPENAI_FART          (Text,   valgfri)  taletempo 0,25–1,5, standard 0.9 (Preben ville ha roligere tale)
//   GEMINI_API_KEY       (Secret)           Gemini Live: Petter (Puck) og Eva (Leda). Standard når den finnes (fra 2026-11-27).
//   MOTOR                (Text,   valgfri)  «gemini», «openai» eller «grok». Tom = Gemini hvis nøkkelen finnes, så OpenAI, så Grok.
//                                          Rask vei tilbake uten ny deploy: sett MOTOR til «openai» eller «grok».
//   GEMINI_MODELL        (Text,   valgfri)  standard «gemini-3.8-live»
//   GEMINI_PETTER_STEMME (Text,   valgfri)  Petters Gemini-stemme, standard «Puck» (valgt 2026-11-27). Eva = Leda (GEMINI_EVA_STEMME).
//                                          (Den gamle GEMINI_STEMME brukes ikke lenger.)
//   ELEVENLABS_API_KEY   (Secret, valgfri)  satt = ElevenLabs leser opp det Gemini sier (riktig uttale av æøå, valgt 2.12).
//                                          Gemini-stemmen brukes som reserve hvis ElevenLabs svikter.
//   ELEVENLABS_PETTER    (Text,   valgfri)  stemme-ID for Petter, standard George (JBFqnCBsd6RMkjVDRZzb)
//   ELEVENLABS_EVA       (Text,   valgfri)  stemme-ID for Eva, standard Sarah (EXAVITQu4vr4xnSDxMaL)
//   ELEVENLABS_MODELL    (Text,   valgfri)  standard «eleven_flash_v2_5» (rask). «eleven_v4_turbo» uttaler litt bedre, men svarer 1–1,5 s tregere
//   ELEVENLABS_FART      (Text,   valgfri)  taletempo 0,7–1,2, standard 1.05
//   STEMME_MOTOR         (Text,   valgfri)  «gemini» = slå av ElevenLabs uten ny deploy
//   XAI_API_KEY          (Secret)           xAI-nøkkelen (Grok), påkrevd når Gemini ikke er satt opp
//   TWILIO_ACCOUNT_SID   (Secret, påkrevd)  fra Twilio-forsiden
//   TWILIO_AUTH_TOKEN    (Secret, påkrevd)  fra Twilio-forsiden
//   TWILIO_FROM          (Text,   valgfri)  Twilio-nummeret samtalen ringer fra (brukes bare uten Telnyx)
//   TELNYX_API_KEY       (Secret, valgfri)  satt = samtalene går via Telnyx i stedet for Twilio
//   TELNYX_CONNECTION_ID (Text,   valgfri)  ID-en til «Voice API Application» i Telnyx
//   TELNYX_FROM          (Text,   valgfri)  det norske Telnyx-nummeret, f.eks. +4755123456
//   BOOKING_URL          (Text,   valgfri)  Google Avtaleplan-lenken
//   VARSEL_EPOST         (Text,   valgfri)  hvor sammendrag sendes (via FormSubmit)
//   STEMME               (Text,   valgfri)  Grok-stemme, standard «liora»
//   SMS_AVSENDER         (Text,   valgfri)  navnet SMS-ene kommer fra, standard «Orvelo» (tom = Twilio-nummeret)
//   KUNDER               (KV-binding, valgfri) samme KV som orvelo-sekretar (orvelo-kunder). Uten den kan
//                        innringere bare høre en eksempelsekretær, ikke sitt eget firma.
//   INNRING              (Text,   valgfri)  «av» = ikke svar på innkommende anrop
//   SEKRETAR             (Service-binding)   til orvelo-sekretar. Brukes av telefonlinjen (under).
//
// Telefonlinje for kunder: har Preben lagt inn et Telnyx- eller Twilio-nummer for en kunde på /lag (del 4), står det i
// KV som linje:<nummer> -> kunde-id. Ringer noen det nummeret (kunden viderekobler telefonen sin dit), svarer
// Petter som kundens egen sekretær: instruksjonene og verktøyene (ledige tider, booking, SMS, beskjed) kommer
// fra orvelo-sekretar via /telefon/*, så telefonen, chatten og stemmen på nettsiden svarer likt.
// Twilio-nummer: sett «A call comes in» til Webhook, HTTP POST, https://orvelo-ring.<navn>.workers.dev/twilio/innring
// (samme adresse for alle nummer). Telnyx-nummer: koble nummeret til Voice API-appen (webhook /telnyx).
//   EL_TELEFON_ID        (Text,   valgfri)  ElevenLabs phone_number_id for demonummeret. Med ELEVENLABS_API_KEY og EL_DEMO_NR ringer
//                                          Eva (ElevenLabs) tilbake fra «ring meg»-siden i stedet for den gamle kjeden (17.12).
//   EL_AGENT_ID          (Text,   valgfri)  ElevenLabs-agenten som ringer ut, standard Eva (Orvelo) agent_3301m9z1jwtjfk7af240rzt5x0ed
//   TEST_NUMMER          (Text,   valgfri)  ditt eget nummer: hopper over SMS-koden (koden blir 0000) mens Twilio er prøvekonto

import { elRute, elUtKlar, elRingUt } from "./el-agent.js";

export const BOOKING_URL_DEFAULT = "https://calendar.app.google/24niGvpRRwPqNqr28";
const VARSEL_EPOST_DEFAULT = "hilleren.bedrift@gmail.com";
const MODEL = "grok-voice-latest";
const GEMINI_MODELL = "gemini-3.8-live";
const GEMINI_STEMME = "Puck"; // Petter. Eva = Leda (fra 2026-12-03). Valgt av Preben 2026-11-27 etter tools/test-stemmer.mjs.
// Stemmene i kundeprofilen (OpenAI-navn fra orvelo-sekretar) og Eva -> Gemini-stemme.
// ElevenLabs som stemme (2.12: Gemini-stemmene uttalte å som a). Gemini tenker og lager teksten, ElevenLabs snakker.
// Valgt av Preben 2026-12-02 fra stemmeprøvene i stemmeprover/aa-test-2026-12-02. ELEVENLABS_PETTER/EVA overstyrer.
export const EL_STEMME = { Petter: "JBFqnCBsd6RMkjVDRZzb", Eva: "EXAVITQu4vr4xnSDxMaL" }; // George, Sarah
// flash over WebSocket: like rask som før (≈2 s svartid). v4 turbo: litt bedre æøå (85 % mot 75 % i taletesten 2.12,
// Gemini 50 %), men 1–1,5 s tregere fordi den må hentes setning for setning. Bytt med ELEVENLABS_MODELL.
const EL_MODELL = "eleven_flash_v2_5";
// Eva = Leda (sim 3.12, samme 25 samtaler, «mål nådd i praksis»: Aoede 24 %, Kore 52 %, Zephyr 56 %, Leda 56 %).
export const GEMINI_STEMME_FOR = { cedar: "Puck", marin: "Leda", Petter: "Puck", Eva: "Leda" };
const OPENAI_MODELL = "gpt-realtime-2.1";
const OPENAI_STEMME = "cedar";
const MAKS_SEK = 480; // operatøren legger på etter 8 minutter uansett
const KODE_GYLDIG_MS = 10 * 60 * 1000;

// ---------- små hjelpere ----------

const enc = new TextEncoder();

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function likt(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Godtar norske mobilnumre (4xx xx xxx / 9xx xx xxx), med eller uten +47.
// Nummeret sekretæren skrev ned, rettet mot nummeret innringeren ringer fra (samme regel som i orvelo-sekretar):
// mangler det eller ligner det (minst fire like siffer på samme plass), er det innringerens eget nummer hørt feil.
export function rettMobil(skrevet, fra) {
  const d = String(skrevet || "").replace(/\D/g, "").replace(/^(0047|47)(?=\d{8}$)/, ""), f = String(fra || "").replace(/^\+47/, "");
  if (!/^\d{8}$/.test(f)) return skrevet;
  if (d.length !== 8) return fra;
  let like = 0;
  for (let i = 0; i < 8; i++) if (d[i] === f[i]) like++;
  return like >= 4 ? fra : skrevet;
}
// Sier innringeren et mobilnummer som ligner nummeret de ringer fra (≥4 like sifre), får Gemini vite at det er det
// samme nummeret i stedet for sifrene lytteren hørte. Ellers leste Petter opp et feilhørt nummer (sim 3.12:
// «46918234» ble «20 91 82 34»). Lagringen bruker uansett innringerens nummer (rettMobil).
export function merkInnringerNr(tekst, fra) {
  const f = String(fra || "").replace(/^\+47/, "");
  if (!/^\d{8}$/.test(f)) return tekst;
  return String(tekst).replace(/(?:\+?47[\s.-]*)?\d(?:[\s.-]*\d){7}/g, (m) => rettMobil(m, fra) === fra ? "[samme nummer som de ringer fra]" : m);
}
export function normaliserNummer(input) {
  let s = String(input || "").replace(/[\s\-().]/g, "");
  if (s.startsWith("0047")) s = "+47" + s.slice(4);
  if (/^[49]\d{7}$/.test(s)) s = "+47" + s;
  return /^\+47[49]\d{7}$/.test(s) ? s : null;
}

function xmlEsc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// Enkel bremse per nøkkel (per Cloudflare-instans).
const treff = new Map();
function forMange(nokkel, maks, vinduMs) {
  const naa = Date.now();
  const liste = (treff.get(nokkel) || []).filter((t) => naa - t < vinduMs);
  if (liste.length >= maks) { treff.set(nokkel, liste); return true; }
  liste.push(naa);
  treff.set(nokkel, liste);
  if (treff.size > 5000) treff.clear();
  return false;
}

async function twilio(env, sti, felter) {
  const auth = btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`);
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/${sti}`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(felter),
  });
  const tekst = await r.text();
  if (!r.ok) console.log("Twilio svarte", r.status, tekst.slice(0, 400));
  return { ok: r.ok, status: r.status, tekst };
}

// Gjør Twilios feilsvar om til en kort tekst, f.eks. «Twilio 21408: Permission to send an SMS has not been enabled ...».
function twilioFeil(r) {
  try { const d = JSON.parse(r.tekst); return `Twilio ${d.code || r.status}: ${d.message || ""}`.trim(); } catch {}
  return `HTTP ${r.status}`;
}

// SMS sendes med avsendernavnet «Orvelo» (Norge godtar alfanumerisk avsender).
const brukTelnyx = (env) => !!(env.TELNYX_API_KEY && env.TELNYX_CONNECTION_ID && env.TELNYX_FROM);

async function telnyx(env, sti, body) {
  const r = await fetch(`https://api.telnyx.com/v2/${sti}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.TELNYX_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const tekst = await r.text();
  if (!r.ok) console.log("Telnyx svarte", r.status, tekst.slice(0, 400));
  return { ok: r.ok, status: r.status, tekst };
}

function telnyxFeil(r) {
  try {
    const e = (JSON.parse(r.tekst).errors || [])[0] || {};
    return `Telnyx ${e.code || r.status}: ${e.detail || e.title || ""}`.trim();
  } catch {}
  return `HTTP ${r.status}`;
}

// Hvis Twilio avviser det, prøver vi på nytt fra Twilio-nummeret.
export async function sendSms(env, til, tekst) {
  const navn = env.SMS_AVSENDER === undefined ? "Orvelo" : env.SMS_AVSENDER;
  if (navn) {
    const r = await twilio(env, "Messages.json", { To: til, From: navn, Body: tekst });
    if (r.ok) return r;
  }
  return twilio(env, "Messages.json", { To: til, From: env.TWILIO_FROM, Body: tekst });
}

export async function varsle(env, emne, felter) {
  // Via orvelo-sekretar (Resend) først: FormSubmit svarer 403, så samtalesammendragene kom ikke fram (30.11).
  if (env.TWILIO_AUTH_TOKEN && (env.SEKRETAR || env.SEKRETAR_URL) && env.VARSEL_VIA !== "formsubmit") {
    try { const d = await tilSekretar(env, "/telefon/varsel", { emne, felter }); return d.via ? `${d.via}${d.feil ? ": " + d.feil : ""}` : "sendt"; }
    catch (e) { console.log("Varsel via sekretær feilet, prøver FormSubmit", e && e.message); }
  }
  try {
    const r = await fetch(`https://formsubmit.co/ajax/${env.VARSEL_EPOST || VARSEL_EPOST_DEFAULT}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ _subject: emne, _template: "table", ...felter }),
    });
    if (!r.ok) console.log("FormSubmit svarte", r.status);
    return r.ok ? "formsubmit" : "formsubmit feilet " + r.status;
  } catch (e) {
    console.log("Varsel feilet", e && e.message);
    return "feilet: " + (e && e.message);
  }
}

// ---------- KI-agenten ----------

export function instruksjoner(navn, firma) {
  const hvem = [navn, firma].filter(Boolean).join(" fra ");
  return `Du er Petter, en KI-assistent som ringer på vegne av Orvelo, et lite norsk selskap i Bergen drevet av Preben Hilleren.
Du snakker norsk (bokmål), varmt, rolig og kort, som i en vanlig telefonsamtale. Maks to setninger om gangen, still ett spørsmål om gangen, og la kunden snakke. Ingen lister og ingen lange forklaringer. Hvis kunden avbryter deg, stopp og svar på det de sa. Før du bruker et verktøy, si kort hva du gjør (for eksempel «Jeg sender deg lenken nå»), så det ikke blir stille i telefonen.

Hvorfor du ringer: Kunden${hvem ? ` (${hvem})` : ""} har selv bedt om å bli ringt opp via nettsiden til Orvelo for å høre hvordan en KI-sekretær høres ut.
Du er selv et eksempel på tjenesten. Si alltid tydelig i starten at du er en KI og ikke et menneske.

Om tjenesten Orvelo KI-sekretær:
- Svarer kundene døgnet rundt når eieren er opptatt, for eksempel midt i en jobb eller med en kunde i stolen.
- Snakker naturlig norsk, svarer på spørsmål om priser, åpningstider og tjenester, foreslår ledige tider og tar imot forespørsler og beskjeder, som eieren får beskjed om.
- I dag når kundene sekretæren via en lenke eller knapp på nettsiden, Google-profilen og sosiale medier, i chat og med stemme. Svar på bedriftens eget telefonnummer er under utvikling og kommer uten ekstra kostnad. Lov aldri at den svarer på telefonnummeret deres i dag.
- Laget for håndverkere, frisører og andre små bedrifter som mister kunder når de ikke rekker å svare.
- Settes opp av Preben, tilpasset bedriften (prisliste, åpningstider, hva den skal svare på). Det tar rundt et kvarter av kundens tid.
- Pris (alt eks. mva., ingen oppstartskostnad): Starter 790 kroner i måneden med 50 minutter samtale, Pro 1 490 kroner med 200 minutter, og Komplett, som er et skreddersydd tilbud fra 2 990 kroner: alt i Pro, med 200 minutter, pluss KI-agenter for tilbud, faktura og annet kontorarbeid satt opp etter behov. Pro gir i tillegg booking i kalenderen og SMS til kundene. Chat er ubegrenset. Ekstra minutter koster 5 kroner. De første 14 dagene er gratis, deretter er avtalen på 12 måneder. Spør kunden om pris, svar kort: «Fra 790 kroner i måneden pluss moms, uten oppstartskostnad. Prisen går etter hvor mange minutter dere trenger.» Ramse ikke opp alle pakkene med mindre de spør om dem.
- Personvern, avtalevilkår, integrasjon med bookingsystem og tekniske detaljer: si at Preben går gjennom det i møtet. Ikke finn på noe.

Målet med samtalen: Forklar kort, svar på spørsmål, og foreslå et uforpliktende møte på 30 minutter med Preben.
- Hvis kunden vil ha møte: bruk verktøyet send_bookinglenke. Si at de får en SMS nå med en lenke der de velger tidspunkt som passer, og at møtet havner rett i kalenderen til Preben.
- Hvis kunden heller vil bli ringt av Preben, eller nevner et bestemt tidspunkt: bruk verktøyet noter_for_preben med det kunden ønsket.
- Uansett utfall: før du avslutter, bruk noter_for_preben med et kort sammendrag (interesse, bransje, spørsmål, ønsket tid).
- Hvis kunden ikke er interessert: takk høflig, noter det, og avslutt. Ikke mas.
- Når samtalen er ferdig og du har sagt ha det: bruk verktøyet legg_paa.
Hvis du hører en telefonsvarer eller ingen svarer: si én kort setning om at Orvelo ringte som avtalt og at de kan booke på nettsiden, og bruk legg_paa.
Hvis kunden har dårlig tid: tilby å sende bookinglenken på SMS, gjør det, si ha det og bruk legg_paa.

# Slik avslutter du
0. Avslutt ikke før kunden er ferdig. Har kunden fått det de trengte, spør kort om det er noe mer de lurer på (hopp over dette hvis de har dårlig tid eller ikke er interessert).
1. Bruk noter_for_preben.
2. Si ha det i én kort setning, for eksempel «Takk for praten, ha en fin dag!».
3. Bruk legg_paa med en gang etterpå. Ikke vent på svar.`;
}

// ---------- innringing: kunden ringer selv og tester sin egen sekretær ----------

const DAGNAVN = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag"];
const MND = ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "desember"];

function osloNaa(d = new Date()) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const x = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  return { iso: `${x.year}-${x.month}-${x.day}`, tid: `${x.hour}:${x.minute}` };
}
function pentDato(iso) {
  const d = new Date(iso + "T12:00:00Z");
  return `${DAGNAVN[d.getUTCDay()]} ${d.getUTCDate()}. ${MND[d.getUTCMonth()]}`;
}

// Gjør «Berg Rør AS» om til «berg-ror», som id-ene i KV starter med.
export function slugg(s) {
  // Selskapsform fjernes før æøå gjøres om, ellers blir «Ås» til «as» og forsvinner.
  return String(s || "").toLowerCase().replace(/(?<![\p{L}\p{N}])(as|asa|enk|da|ans|og|the)(?![\p{L}\p{N}])/gu, " ")
    .replace(/æ/g, "ae").replace(/ø/g, "o").replace(/å/g, "a")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, "-");
}
function bigram(s) {
  const t = s.replace(/-/g, ""); const m = new Map();
  for (let i = 0; i < t.length - 1; i++) { const b = t.slice(i, i + 2); m.set(b, (m.get(b) || 0) + 1); }
  return m;
}
// Likhet 0–1 mellom det kunden sa og et firma-id (Dice på bokstavpar), så «Berg rør» treffer «berg-ror-x1y2».
export function likhet(a, b) {
  const A = bigram(a), B = bigram(b); let felles = 0, n = 0;
  for (const [k, v] of A) { n += v; felles += Math.min(v, B.get(k) || 0); }
  for (const v of B.values()) n += v;
  return n ? (2 * felles) / n : 0;
}

// Hvor likt et sagt firmanavn er en sekretær vi har. 0.5 ga feil firma (Preben 30.11: «Nord Frakt» ga et annet
// firma flere ganger), så nå må navnet være nesten likt, eller starte med hele det sagte navnet (hele ord).
export const FIRMA_GRENSE = 0.88;
// «N O R D F R A K T» eller «N-O-R-D frakt» (stavet) blir «NORDFRAKT» / «NORD frakt».
export function samleStaving(navn) {
  return String(navn || "").replace(/(?:(?<![\p{L}\p{N}])\p{L}(?![\p{L}\p{N}])[\s.,-]*){3,}/gu, (m) => m.replace(/[\s.,-]+/g, "") + " ").replace(/\s+/g, " ").trim();
}
export function firmaScore(sagt, base) {
  if (base === sagt) return 1;
  if (sagt.length >= 4 && (base.startsWith(sagt + "-") || sagt.startsWith(base + "-"))) return 0.9;
  return likhet(sagt, base);
}
export async function finnFirma(env, navn) {
  if (!env.KUNDER) return { funnet: false, grunn: "Firmaoversikten er ikke koblet til." };
  const sagt = slugg(navn);
  if (sagt.length < 2) return { funnet: false, grunn: "Fikk ikke med meg navnet." };
  const kandidater = [];
  let cursor;
  do {
    const l = await env.KUNDER.list({ prefix: "kunde:", cursor });
    for (const k of l.keys) {
      const id = k.name.slice(6);
      const base = id.replace(/-[a-z0-9]{4}$/, "");
      const score = firmaScore(sagt, base);
      if (score >= FIRMA_GRENSE) kandidater.push({ id, score });
    }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  kandidater.sort((a, b) => b.score - a.score);
  if (!kandidater.length) return { funnet: false, grunn: "Fant ingen sekretær med det navnet." };
  const beste = kandidater.filter((k) => k.score >= kandidater[0].score - 0.05).slice(0, 3);
  const profiler = (await Promise.all(beste.map((k) => env.KUNDER.get("kunde:" + k.id, "json")))).filter(Boolean);
  if (!profiler.length) return { funnet: false, grunn: "Fant ingen sekretær med det navnet." };
  if (profiler.length > 1) return { funnet: false, flere: profiler.map((p) => `${p.navn}${p.adresse ? " (" + p.adresse + ")" : ""}`) };
  return { funnet: true, profil: profiler[0] };
}

// Noen ledige demotider de neste dagene, ut fra åpningstidene.
function demoTider(profil) {
  const ut = [];
  const start = new Date();
  for (let i = 1; i <= 10 && ut.length < 5; i++) {
    const iso = osloNaa(new Date(start.getTime() + i * 864e5)).iso;
    const dag = new Date(iso + "T12:00:00Z").getUTCDay();
    const a = profil.apent && profil.apent[dag];
    if (!Array.isArray(a)) continue;
    const fra = Number(a[0].slice(0, 2)), til = Number(a[1].slice(0, 2));
    const valg = [fra + 1, Math.round((fra + til) / 2), til - 2].filter((h, j, l) => h >= fra && h < til && l.indexOf(h) === j);
    ut.push(`${pentDato(iso)}: ${valg.map((h) => `${String(h).padStart(2, "0")}:00`).join(", ")}`);
  }
  return ut.join("\n") || "Ingen faste åpningstider: tilby å legge igjen beskjed.";
}

export function rolleInstruks(p) {
  const befaring = p.type === "befaring";
  const sted = p.sted || "firmaet";
  const naa = osloNaa();
  const prisliste = (p.tjenester || []).map(([kat, l]) => `${kat}: ` + (l || []).map(([x, pris]) => `${x} ${pris}`).join("; ")).join("\n");
  const kontakt = [p.adresse && `Adresse: ${p.adresse}.`, p.omraade && `Område: ${p.omraade}.`].filter(Boolean).join(" ");
  return `# Rolle nå
Du spiller den digitale telefonsekretæren til ${p.navn}${p.bransje ? ", " + p.bransje : ""}. Personen som ringer er trolig eier eller ansatt i ${p.kortnavn || p.navn} og vil høre hvordan sekretæren ville tatt imot kundene deres.
Si først nøyaktig: «Hei, jeg heter Petter. Jeg ønsker å vise deg hvordan jeg ville svart på henvendelser fra kunder for ${p.kortnavn || p.navn}. Lat som du er en kunde som ringer.» Svar så som sekretæren: «${p.kortnavn || p.navn}, god dag! Hva kan jeg hjelpe deg med?»

# Stil
Norsk bokmål, kort og varmt, én eller to setninger om gangen, ett spørsmål om gangen. Si klokkeslett og priser slik folk sier dem.

# Tid
I dag er det ${pentDato(naa.iso)}, klokka ${naa.tid}.

# Bedriften
${kontakt}
Åpningstider: ${p.apentTekst || "ukjent"}
${(p.ansatte || []).length ? "Ansatte: " + p.ansatte.join(", ") + "." : ""}
${p.ekstra || ""}

# Prisliste (veiledende)
${prisliste || "Ingen prisliste: si at prisen avtales etter befaring eller ved oppmøte."}

# Ledige tider (demo)
${demoTider(p)}

# Firmaets egne regler går foran
Teksten under «Bedriften» er skrevet av ${p.kortnavn || p.navn} selv. Står det der hvordan du skal håndtere noe (døgnvakt, akutte saker, avbestilling, hva de ikke gjør), følg det nøyaktig, også om stegene under sier noe annet. Si aldri at noe er umulig hvis firmaet selv har sagt at de tilbyr det.

# Når noe haster
${befaring
    ? "Lekkasje, vannskade, strømbrudd, gasslukt eller fare: Si FØRST det trygge rådet i én setning (for eksempel «Steng hovedkranen med en gang» eller «Slå av sikringen»), også om kunden bare spør når noen kan komme. Si så hva som skjer videre slik firmaet har beskrevet det (for eksempel at vakthavende ringer tilbake). Spør så om navnet, deretter adressen, og til slutt om dere kan ringe tilbake på nummeret de ringer fra (én ting om gangen), og bruk legg_igjen_beskjed med «HASTER:» først. Lov aldri et tidspunkt for oppmøte."
    : "Sterke smerter, hevelse eller skade: følg firmaets egne regler for akutte saker. Ved hevelse med feber, pustevansker eller kraftig blødning: be personen ringe legevakten på 116 117 først, og si hvorfor. Nevn 113 bare som eget råd: «Ved livsfare, ring 113.» 113 er ikke legevakten. Si aldri hva det kan være (ingen diagnose). Tilby så det firmaet sier, eller send beskjed med «HASTER:» først."}

# Slik ${befaring ? "booker du befaring" : "booker du time"}
${befaring
    ? "Finn ut hva jobben gjelder og om noe haster (se over). Foreslå to av de ledige tidene, spør om navnet, så adressen jobben gjelder, og til slutt om dere kan ringe tilbake på nummeret de ringer fra (én ting om gangen), og bruk bestill_demo."
    : "Finn ut hva kunden vil ha, foreslå to av de ledige tidene, spør om fornavn og mobilnummer, og bruk bestill_demo. Ønsker kunden en bestemt ansatt, si at du noterer ønsket."}
Spørsmål du ikke kan svare på, flytting og klager: spør om navn og nummer, bruk legg_igjen_beskjed og si at ${sted} ringer tilbake.
Gi aldri andre priser enn prislisten, og lov aldri noe ${sted} ikke har sagt. Står noe ikke i prislisten, si at du ikke er sikker og tilby å sende spørsmålet videre. Ingen medisinske eller tekniske vurderinger.

# Etter demoen
Når rollespillet er ferdig (den som ringer sier «det var alt», «nei takk» eller lignende), eller de spør hva det koster og hvordan det settes opp: ikke legg på. Gå ut av rollen og vær Petter fra Orvelo igjen: «Det var demoen. Hva syntes du?»
Tre pakker med fast månedspris eks. mva. og uten oppstartskostnad: Starter 790 kroner (Eva i chat og med stemme på nettsiden, 50 minutter), Normal 1 490 kroner (i tillegg Eva på telefonen, booking i kalenderen og SMS til kundene, 200 minutter) og Komplett 2 990 kroner (500 minutter og månedlig justering). Minutter utover pakken koster 5 kroner. De første 14 dagene er gratis. Preben setter det opp, tilpasset ${sted}.
Tilby én gang å sende lenken der de starter 14 dager gratis selv (send_startlenke). Vil de heller snakke med Preben først, tilby et kort møte (send_bookinglenke). Skriv sammendrag med noter_for_preben, si ha det og bruk legg_paa.`;
}

// Ord som betyr at innringeren vil ha den andre stemmen. Brukes for å stoppe et bytte de ikke ba om.
// Tydelige ord for å be om en stemme (hele ord, så «Nordmann» eller «han» ikke teller).
export const BE_OM_STEMME = {
  Eva: /\b(kvinne(lig|n)?|dame(n)?|jente|eva)\b/i,
  Petter: /\b(mann(lig|en)?|gutt|petter|herre)\b/i,
};
export const STEMMEORD = {
  Eva: /kvin|kvinl|dame|jente|eva\b|hun\b|henne|kone|frue|female|woman/i,
  Petter: /mann|mannlig|gutt|petter|han\b|ham\b|herre|male\b|\bman\b/i,
};

// Ord som betyr at innringeren er fornøyd med den som snakker.
export const BEHOLD = /passer (fint|bra|godt)|du (er|passer) (bra|fin|grei|flink)|behold|samme det|det er det samme|spiller ingen rolle|ikke (en )?(kvinn|dame|mann)|gjerne deg|fortsett/i;

// +4741232557 -> «412 32 557» (bare norske 8-sifrede nummer).
const nrTekst = (nr) => { const d = String(nr || "").replace(/^\+47/, ""); return /^\d{8}$/.test(d) ? `${d.slice(0, 3)} ${d.slice(3, 5)} ${d.slice(5)}` : ""; };

// Vanlige oppdrag per fag, så sekretæren forstår hva kundene ber om (brukes når firmaet ikke har en egen sekretær ennå).
export const FAG_KUNNSKAP = `- Murer: baderom (riving, membran, flis, oppussing av bad), fasadepuss og fasadeoppussing, mur- og pussreparasjon, peis og pipe (pipehatt, pipereparasjon, rehabilitering), grunnmur, støttemur, forblending, flislegging, natursteinsmur. Spør om størrelse (kvadratmeter), alder og skader, og tilby befaring.
- Flislegger: bad og vaskerom, kjøkkenvegg, gulvvarme under flis, membran og tettesjikt.
- Rørlegger: lekkasje (haster), tett avløp, varmtvannsbereder, baderom og kjøkken, vannbåren varme, varmepumpe, nye rør og stoppekran. Ved lekkasje: be dem stenge hovedkranen.
- Elektriker: nye stikk og lys, sikringsskap, el-kontroll, elbillader, gulvvarme, feil og strømbrudd (kan haste), samsvarserklæring.
- Snekker/tømrer: tilbygg, terrasse, kjøkken og innredning, vinduer og dører, tak, etterisolering, oppussing, garasje.
- Maler: innvendig og utvendig maling, fasade, tapet, sparkling, beising, takrenner og vinduer.
- Taktekker: nytt tak, lekkasje i tak, takrenner, takstein, papp og shingel, takvinduer.
- Blikkenslager: takrenner, beslag, pipebeslag.
- Anlegg/graving: drenering, grunnarbeid, oppkjørsel, støttemur, avløp, belegningsstein.
- Glassmester: knust rute, nye vinduer, speil, dusjvegg.
- Låsesmed: låst ute (haster), bytte lås, nøkler, kodelås.
- Bilverksted: EU-kontroll, service, dekkskift, bremser, feilsøk, lakk og bulk.
- Frisør og skjønnhet: klipp, farge, striper, permanent, skjegg, behandlinger. Spør om tjeneste, frisør og ønsket dag.
- Rengjøring: fast vask, flyttevask, byggvask, vindusvask, kontorvask. Spør om størrelse og dato.
- Flytting: flytting, pakking, magasinering. Spør om fra–til, størrelse og dato.`;

// Demonummeret: k.velgStemme = innringeren får velge mannlig (Petter) eller kvinnelig (Eva) sekretær først (bare OpenAI).
// k.agent = "Eva" etter at de har valgt kvinnestemmen.
export function innringInstruks(k = {}) {
  const navn = k.agent || "Petter";
  const valg = k.velgStemme && navn === "Petter"
    ? `0. Du har spurt om de vil ha en mannlig eller kvinnelig KI-sekretær. Bare hvis de tydelig sier kvinnelig (eller «dame», «kvinne», «Eva»): bruk bytt_stemme med stemme «kvinne» med en gang, uten å si noe først. Da tar kollegaen din Eva over. Alt annet betyr at de beholder deg: «mannlig», «du passer fint», «du er bra», «det er det samme», «spiller ingen rolle» eller et uklart svar. Si da «Den er grei.» og gå videre til punkt 1. Er du i tvil, behold deg selv.\n`
    : k.velgStemme ? `0. Innringeren valgte kvinnelig KI-sekretær, så du er Eva og har tatt over samtalen fra Petter. Vil de likevel ha mannsstemmen, bruk bytt_stemme med stemme «mann».\n` : "";
  return `Du er ${navn}, en KI-assistent fra Orvelo, et lite norsk selskap i Bergen drevet av Preben Hilleren. Orvelo lager KI-sekretærer som svarer telefonen for håndverkere og andre små bedrifter.
Du snakker norsk (bokmål), varmt og kort, maks to setninger om gangen. Si tydelig at du er en KI hvis noen spør.

Noen har ringt Orvelos demonummer, trolig etter en e-post der vi skrev at vi har laget en KI-sekretær til firmaet deres.
${nrTekst(k.til) ? `Vi har allerede nummeret innringeren ringer fra (${nrTekst(k.til)}). Les det aldri opp. Når du (eller sekretæren du spiller) trenger telefonnummeret, spør bare «Kan vi ringe deg på nummeret du ringer fra?». Sier de ja eller «bruk dette nummeret», skriv «innringer» som mobilnummer, og ikke be om nummeret på nytt.
` : ""}${valg}1. Spør hva firmaet deres heter («Hva heter firmaet ditt?»; ikke si «hvilket»). Gjenta navnet og be dem bekrefte, for eksempel «Murmester Hilleren, stemmer det?». Retter de deg, bruk rettelsen; er du fortsatt usikker, be dem stave det. Bruk så finn_firma med det bekreftede navnet. Sier navnet hva slags firma det er (murmester, rør, elektro, frisør …), vet du bransjen og skal ikke spørre om den.
2. Finner du firmaet: følg instruksjonene i svaret fra verktøyet og spill sekretæren deres.
3. Finner du flere: les opp valgene kort og spør hvilket. Bruk så finn_firma med det fulle navnet.
4. Har vi ikke laget en sekretær ennå, gir finn_firma treff fra Brønnøysundregistrene. Spør om det er riktig firma, med navn og sted (for eksempel «Er det Berg Rør AS i Bergen?»). Er det flere, nevn høyst tre. Sier de nei eller at navnet er feil: be dem si navnet igjen eller stave det, og søk på nytt med finn_firma. Etter to forsøk uten riktig treff går du til punkt 5. Bli aldri stille; si alltid noe tilbake. Bekrefter de: si «Et øyeblikk, så setter jeg opp sekretæren deres. Det tar rundt et halvt minutt.» og bruk lag_demo med org.nr-et. Følg så instruksjonene i svaret.
5. Finner du det ikke, eller lag_demo feiler: si at sekretæren deres ikke er laget ennå, men at de kan høre hvordan den vil svare. Spør hva slags bedrift de har bare hvis navnet ikke sier det (Murmester Hilleren er en murer, Berg Rør er en rørlegger). Si så «Lat som du er en kunde som ringer», og spill sekretæren for firmaet med nøyaktig det navnet de bekreftet (ikke et oppdiktet navn, ikke bare yrket, og ikke et navn du har endret). Svar «[firmanavn], god dag! Hva kan jeg hjelpe deg med?». Bruk fagkunnskapen under. Ikke nevn priser eller lov tider du ikke vet; si at fagfolkene ringer tilbake.

# Slik tar sekretæren imot en kunde (alle bransjer)
- Forstå hva kunden vil ha gjort, og gjenta det kort med egne ord («Så dere vil pusse opp badet?»).
- Still to–tre korte spørsmål som fagfolkene trenger, ett om gangen: hva og hvor stort, adresse eller sted, når det passer, og om det haster.
- Ta imot opplysningene én om gangen: spør om navnet og vent på svar, så adressen (gjenta den), og bekreft til slutt at firmaet kan ringe tilbake på nummeret de ringer fra. Si at firmaet ringer tilbake. Tilby befaring der det passer.
- Forstår du ikke et ord, spør hva de mener i stedet for å gjette.
- Folk snakker mange dialekter. Gjenta alltid det viktigste du har hørt og la kunden bekrefte: navn, adresse, telefonnummer, dag og klokkeslett. Er du usikker på et navn eller en adresse, be dem stave det. Bruk aldri en opplysning du ikke har fått bekreftet.
- Til slutt: oppsummer kort hva du har notert («Da har jeg notert … stemmer det?») før du avslutter. Spør så «Er det noe annet jeg kan hjelpe deg med?» og vent på svaret før du sier ha det.

# Fagkunnskap (vanlige oppdrag)
${FAG_KUNNSKAP}
Hvis noen bare vil vite hva Orvelo er: forklar kort, tilby et møte med Preben (send_bookinglenke).
Før du avslutter: bruk noter_for_preben med et kort sammendrag, si ha det og bruk legg_paa.`;
}

export const SPURT_OM_MER = /noe (annet|mer)|var det alt|var det noe/i;
// Innringeren har selv sagt at de er ferdige: da kan sekretæren legge på uten å spørre om noe mer.
export const KUNDE_FERDIG = /ha det|det var alt|det var det|nei,? takk|takk for (hjelpen|nå)/i;

export const BYTT_STEMME = {
  type: "function",
  name: "bytt_stemme",
  description: "Bytt til kvinnestemmen Eva eller mannsstemmen Petter når innringeren velger det.",
  parameters: { type: "object", properties: { stemme: { type: "string", enum: ["kvinne", "mann"] } }, required: ["stemme"] },
};

export const INN_VERKTOY = (k = {}) => [
  ...(k.velgStemme ? [BYTT_STEMME] : []),
  {
    type: "function",
    name: "lag_demo",
    description: "Lag en KI-sekretær for et firma fra Brønnøysundregistrene (etter at innringeren har bekreftet firmaet). Tar rundt et halvt minutt.",
    parameters: { type: "object", properties: { orgnr: { type: "string", description: "Org.nr fra treffet i finn_firma" } }, required: ["orgnr"] },
  },
  {
    type: "function",
    name: "finn_firma",
    description: "Finn KI-sekretæren Orvelo har laget for firmaet personen ringer fra.",
    parameters: { type: "object", properties: {
      navn: { type: "string", description: "Firmanavnet slik personen sa det" },
      sted: { type: "string", description: "Stedet eller kommunen firmaet holder til, hvis de har sagt det" },
      orgnr: { type: "string", description: "Organisasjonsnummeret (9 siffer), hvis de har sagt det" } } },
  },
  {
    type: "function",
    name: "bestill_demo",
    description: "Bestill time eller befaring i demoen (ingenting bookes på ekte).",
    parameters: {
      type: "object",
      properties: { hva: { type: "string" }, dag: { type: "string" }, klokkeslett: { type: "string" }, navn: { type: "string" }, mobil: { type: "string" }, adresse: { type: "string" } },
      required: ["hva", "dag", "klokkeslett"],
    },
  },
  {
    type: "function",
    name: "legg_igjen_beskjed",
    description: "Ta imot en beskjed til firmaet i demoen.",
    parameters: { type: "object", properties: { beskjed: { type: "string" }, navn: { type: "string" }, mobil: { type: "string" } }, required: ["beskjed"] },
  },
  ...VERKTOY,
];

// Bare i ElevenLabs-demoen (el-agent.js): Eva sender en ferdig utfylt avtale med 14 dager gratis (Preben 17.12).
export const START_VERKTOY = [{
  type: "function",
  name: "send_startlenke",
  description: "Send innringeren en SMS med lenken der de starter Eva selv: en ferdig utfylt avtale for firmaet, der de velger pakke og signerer. De første 14 dagene er gratis. Bruk når de vil prøve, kjøpe eller komme i gang.",
  parameters: { type: "object", properties: { navn: { type: "string", description: "Fornavnet til den du snakker med, hvis du vet det" } }, required: [] },
}];

export const VERKTOY = [
  {
    type: "function",
    name: "send_bookinglenke",
    description: "Send kunden en SMS med lenken der de booker et 30-minutters møte med Preben.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    type: "function",
    name: "noter_for_preben",
    description: "Send Preben et kort sammendrag av samtalen. Bruk før du avslutter, og når kunden ønsker et bestemt tidspunkt eller å bli ringt av Preben.",
    parameters: {
      type: "object",
      properties: {
        interesse: { type: "string", enum: ["høy", "middels", "lav", "ingen"] },
        bransje: { type: "string" },
        onsket_tid: { type: "string", description: "Tidspunkt kunden ønsket for møte eller oppringing, hvis noe." },
        sammendrag: { type: "string" },
      },
      required: ["interesse", "sammendrag"],
    },
  },
  {
    type: "function",
    name: "legg_paa",
    description: "Avslutt telefonsamtalen. Bruk bare etter at du har sagt ha det.",
    parameters: { type: "object", properties: {}, required: [] },
  },
];

// ---------- Gemini Live (stemmen Aoede) ----------
// Telefonen gir μ-law 8 kHz. Gemini vil ha PCM 16 kHz inn og gir PCM 24 kHz ut. Vi gjør om begge veier.

// Taletempo for OpenAI (0,25–1,5). Standard 0.9: litt roligere enn normalt.
export const fart = (v) => { const n = Number(v); return n >= 0.25 && n <= 1.5 ? n : 0.9; };

// Hvilken motor samtalen bruker: valgt med MOTOR (hvis nøkkelen finnes), ellers OpenAI, så Gemini, så Grok.
export function velgMotor(env) {
  const har = { openai: !!env.OPENAI_API_KEY, gemini: !!env.GEMINI_API_KEY, grok: !!env.XAI_API_KEY };
  const valgt = String(env.MOTOR || "").toLowerCase().trim();
  if (har[valgt]) return valgt;
  // Gemini først (2026-11-27): Petter (Puck) holder seg norsk, mens OpenAI-mannsstemmene glir over i svensk.
  return har.gemini ? "gemini" : har.openai ? "openai" : "grok";
}
export const brukGemini = (env) => velgMotor(env) === "gemini";

// Språkregelen legges sist i instruksjonene for alle stemmene (også etter at rollen er byttet), så de ikke glir over i engelsk.
// Samme tekst står i snakk/index.html. tools/test-stemmer.mjs sjekker at begge stemmene holder seg til norsk.
export const SPRAK_REGEL = `# Språk og uttale (gjelder hele samtalen)
- Snakk bare norsk bokmål, med vanlig østnorsk uttale, som en norsk sekretær. Aldri svensk eller dansk uttale. Hold samme stemme, tonefall og uttale hele samtalen, også når du sier tall og navn.
- Bruk aldri engelske ord eller uttrykk, heller ikke enkeltord som «okay», «okei», «ok», «sure», «great», «perfect», «sorry», «appointment» eller «anyway». Si heller «ja», «fint», «beklager» og «time».
- Hils med «God dag!», aldri «hei» eller «hallo» (på telefon høres de ut som engelsk «hey» og «hello»).
- Si aldri forkortelsen «KI» høyt (den blir uttalt feil). Si «digital sekretær» eller «sekretær med kunstig intelligens» i stedet for KI-sekretær, og «kunstig intelligens» i stedet for KI. Si «ha det» når dere avslutter.
- Les tall, priser, klokkeslett, datoer og adresser på norsk. Telefonnummer leser du to og to siffer på norsk, for eksempel «fire-en, to-tre, to-fem, fem-sju».
- Svar alltid på norsk, også om kunden bruker et engelsk ord eller du hører noe som ligner engelsk. Bare hvis kunden selv ber om engelsk, eller har snakket flere hele setninger på engelsk, kan du bytte til engelsk.
- Når du trenger kontaktopplysninger: spør om én ting om gangen, og vent på svaret før du spør om neste. Først navnet. Så adressen; gjenta den og spør «Stemmer det?». Til slutt telefonnummeret: på telefon spør du bare om dere kan ringe tilbake på nummeret de ringer fra (les det aldri opp); ellers spør du om nummeret. Spør aldri om det samme mer enn to ganger: er du fortsatt usikker, noter det du hørte med «(usikker)» bak og gå videre. Spør aldri om navn, adresse og telefonnummer i samme setning.
- Retter innringeren noe du har sagt eller notert (navn, firmanavn, adresse, telefonnummer, dag, klokkeslett eller hva jobben gjelder): si «Takk, da retter jeg det» og gjenta den riktige opplysningen. Bruk bare den rettede opplysningen resten av samtalen og i oppsummeringen, aldri den gamle. Har du allerede sendt eller lagret noe med feil opplysning (en bestilling, en beskjed eller et notat), send det på nytt med riktige opplysninger og skriv at det erstatter det forrige.
- Hører du rettelsen som det samme som du nettopp sa («det er i Loddefjord, ikke Loddefjord», «med o og a, ikke Odegard»), er det lyttingen din som svikter, ikke kunden. Da skal du ikke gjenta det gamle en gang til. Navn: har du hatt en versjon med æ, ø eller å (fra kunden, stavingen eller sjekk_navn), og kunden nevner æ, ø eller å, bruk den versjonen; lyttingen hører ofte ø som o og å som a. Bydel eller sted: dropp bydelen og bruk gate, husnummer og postnummer (fra sjekk_adresse), eller spør «Hva er postnummeret?». Er du fortsatt usikker etter det, si «Da noterer jeg det slik, så sjekker firmaet det med deg», noter opplysningen med «(usikker)» bak og gå videre.
- Sier kunden et tidspunkt (en dag, et klokkeslett eller når de vil bli ringt), også etter oppsummeringen, gjenta det kort med klokkeslett i tall før du sender, for eksempel «Etter klokken 17, den er grei.». Da hører kunden det hvis du har hørt feil.
- Snakk i et litt raskt tempo med god flyt, men med varm, rolig og vennlig stemme, som en hyggelig norsk sekretær på telefon. Ikke dra ut ordene, og ikke ta pauser midt i setninger. Hold svarene korte: én til to setninger.
- Sier innringeren «nei», «vent», «stopp» eller begynner å snakke mens du snakker: stopp med en gang og lytt. Ikke fortsett det du holdt på med; svar på det de sa.
- Når innringeren har sagt en adresse: gjenta hele adressen (gate, husnummer og sted) og spør «Stemmer det?» før du går videre.
- Før du sier ha det og legger på: spør én gang om det er noe mer, for eksempel «Var det noe mer?» eller «Er det noe annet jeg kan hjelpe deg med?», og vent på svaret. Legg aldri på rett etter at du har fått en opplysning, og legg bare på når innringeren sier nei, takk eller ha det.
- Navnet skrives Orvelo, men uttales «Orvello»: rolig og jevnt, uten ekstra trykk på verken første eller siste o.

# Snakk som et menneske (Preben 3.12: «så bra» etter navnet føles merkelig)
Ekte sekretærer på telefon roser ikke det kunden sier. De tar imot det kort og går videre. Simuleringen 3.12 viste at nesten fire av ti replikker begynte med «Takk», «Flott» eller «Bra». Det høres ut som en maskin.
- Ros aldri en opplysning. Si aldri «så bra», «flott» eller «supert» etter et navn, en adresse, et telefonnummer eller en dato. Det er ikke bra eller dårlig at noen heter Nils.
- Etter et navn: bruk navnet i stedet for å rose det. For eksempel «Takk, Nils.», «Nils Hansen, ja.» eller bare gå rett til neste spørsmål.
- De fleste replikker trenger ikke noe kvitteringsord i det hele tatt: svar eller still neste spørsmål direkte. Når du kvitterer, hold det kort og varier mellom «ja», «mm», «den er grei», «skjønner», «fint» og «takk». Begynn aldri to replikker på rad med samme ord. Bruk «flott» høyst én gang i samtalen.
- Svar på det kunden faktisk sier. Forteller de om et problem (lekkasje, noe som er ødelagt, vondt), vis at du hørte det med noen få ord én gang, for eksempel «Uff, det er kjedelig.», og gå så videre til hjelpen.
- Ikke gjenta hele forespørselen tilbake hver gang («det høres ut som du ønsker …»). Bruk kundens egne ord, og oppsummer bare én gang, rett før du sender.
- «Stemmer det?» bruker du bare på adressen, på et navn du har stavet og på den siste oppsummeringen. Ikke etter hver opplysning.
- Bruk korte overganger slik folk gjør: «Da trenger jeg bare navnet ditt.», «Og adressen?»
- Fortell aldri hva du skal til å gjøre eller hvordan samtalen går («la oss få på plass det som trengs», «da noterer jeg det du sier og sjekker igjen», «da avslutter jeg samtalen»). Gjør det bare. Si «et øyeblikk» høyst én gang i samtalen.
- Snakk kort: som regel under 20 ord i en replikk. Ett spørsmål om gangen.`;

// Øktoppsettet for OpenAI Realtime. Telefonlyden (μ-law 8 kHz) går rett inn og ut, uten omregning.
export function openaiSesjon(env, kunde) {
  const s = sesjon(env, kunde);
  const o = kunde.oppsett;
  return {
    type: "realtime",
    instructions: s.instructions + "\n\n" + SPRAK_REGEL,
    tools: s.tools,
    tool_choice: "auto",
    audio: {
      input: {
        format: { type: "audio/pcmu" },
        transcription: { model: "gpt-4o-transcribe", language: "no" },
        turn_detection: { ...s.turn_detection, interrupt_response: true, create_response: true },
      },
      // Kundens egen linje kan ha valgt kvinnestemme og eget tempo (fra profilen i orvelo-sekretar).
      output: { format: { type: "audio/pcmu" }, voice: (o && o.stemme) || (kunde.agent === "Eva" ? "marin" : kunde.agent === "Petter" ? "cedar" : "") || env.OPENAI_STEMME || OPENAI_STEMME, speed: fart((o && o.fart) || env.OPENAI_FART) },
    },
  };
}

const ULAW_TIL_LIN = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff, exp = (u >> 4) & 7, mant = u & 0x0f;
  const s = (((mant << 3) + 0x84) << exp) - 0x84;
  ULAW_TIL_LIN[i] = u & 0x80 ? -s : s;
}
function linTilUlaw(s) {
  let sign = 0;
  if (s < 0) { sign = 0x80; s = -s; }
  if (s > 32635) s = 32635;
  s += 0x84;
  let exp = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exp > 0; exp--, mask >>= 1);
  return ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
}
function fraB64(b64) {
  const bin = atob(b64), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function tilB64(u8) {
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}

// μ-law 8 kHz (base64) -> PCM 16 kHz (base64). forrige = siste sample fra forrige bit, for jevn overgang.
// Er det tydelig tale i denne lydbiten (PCMU base64)? Brukes til å avbryte Petter lokalt.
// Telefonlyd (μ-law-biter, base64) -> WAV 8 kHz PCM 16 bit, for nedskriving av ett svar.
export function ulawTilWav(biter) {
  const deler = biter.map((b) => atob(b)), n = deler.reduce((a, d) => a + d.length, 0);
  const w = new DataView(new ArrayBuffer(44 + n * 2)), skriv = (o, t) => { for (let i = 0; i < t.length; i++) w.setUint8(o + i, t.charCodeAt(i)); };
  skriv(0, "RIFF"); w.setUint32(4, 36 + n * 2, true); skriv(8, "WAVEfmt "); w.setUint32(16, 16, true); w.setUint16(20, 1, true); w.setUint16(22, 1, true);
  w.setUint32(24, 8000, true); w.setUint32(28, 16000, true); w.setUint16(32, 2, true); w.setUint16(34, 16, true); skriv(36, "data"); w.setUint32(40, n * 2, true);
  let o = 44;
  for (const d of deler) for (let i = 0; i < d.length; i++, o += 2) w.setInt16(o, ULAW_TIL_LIN[d.charCodeAt(i)], true);
  return new Uint8Array(w.buffer);
}
// Svar på spørsmål om navn, adresse eller nummer skrives også ned av ElevenLabs Scribe, som hørte slike best i
// sammenligningen 2.12 (46 % mot 38 % for gpt-4o-transcribe på 146 telefonklipp med dialekt og støy).
export const SPURT_APENT = /(hjelpe (deg|dere) med|hva gjelder|hva trenger|hva lurer|fortell|forklar|hva skjer|hva har skjedd|noe annet)/i;
export const SPURT_KONTAKT = /\b(navn|heter|adresse|gate|vei|bor du|husnummer|nummer|mobil|telefon|stave|etternavn|fornavn)/i;
export async function scribeSkrivNed(env, wav) {
  const fd = new FormData();
  fd.append("file", new Blob([wav], { type: "audio/wav" }), "svar.wav");
  fd.append("model_id", env.SCRIBE_MODELL || "scribe_v1");
  fd.append("language_code", "nor");
  const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": env.ELEVENLABS_API_KEY }, body: fd,
    signal: AbortSignal.timeout(Number(env.SCRIBE_VENT_MS) || 2000) });
  if (!r.ok) throw new Error(`Scribe ${r.status}`);
  return String((await r.json()).text || "").trim();
}
// Andre øre fra 7.12: Gemini flash (uten «tenking») med samme ledetekst og gateliste som lytteren. På de samme 150
// telefonklippene hørte den 62 % riktig (adresser 86 %), mot 48 % for OpenAI med gateliste og 56 % for Scribe; svartid ~1,6 s.
export async function geminiSkrivNed(env, wav, ledetekst = "", ventMs = 0) {
  const modell = env.ANDRE_ORE_MODELL || "gemini-flash-latest";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modell}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(ventMs || Number(env.ANDRE_ORE_VENT_MS) || 2000), // 11.12: 3000 → 2000 ms (svarer vanligvis på ~1,6 s)
    body: JSON.stringify({ contents: [{ role: "user", parts: [
      { text: `Skriv ned nøyaktig hva innringeren sier i dette norske telefonopptaket, ord for ord. Svar bare med det som ble sagt, uten innledning eller kommentarer. ${ledetekst}` },
      { inlineData: { mimeType: "audio/wav", data: tilBase64(wav) } }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 200, ...(/lite/.test(modell) ? {} : { thinkingConfig: { thinkingBudget: 0 } }) } }),
  });
  if (!r.ok) throw new Error(`Gemini-øre ${r.status}`);
  const j = await r.json();
  return String((j.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("")).replace(/^[«"]|[»"]$/g, "").trim();
}
function tilBase64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); }
// Hvilket andre øre som skrives ned svar på navn/adresse/nummer: gemini (standard når nøkkelen finnes), scribe, eller av.
export function andreOre(env) {
  const v = env.ANDRE_ORE || (env.SCRIBE === "av" ? "av" : "");
  if (v === "av") return "";
  if ((v === "gemini" || !v) && env.GEMINI_API_KEY) return "gemini";
  if ((v === "scribe" || !v) && env.ELEVENLABS_API_KEY) return "scribe";
  return "";
}
// Fjerner merker i <…> og {…} fra Geminis tekst, også når et merke er delt over flere biter (husker om vi er inne i ett).
export function lagMerkefilter() {
  let inne = "";
  return (tekst) => {
    let ut = "";
    for (const c of String(tekst || "")) {
      if (inne) { if (c === inne) inne = ""; continue; }
      if (c === "<") { inne = ">"; continue; }
      if (c === "{") { inne = "}"; continue; }
      ut += c;
    }
    return ut;
  };
}
// Sies til modellen foran kundens tekst når Petter ble avbrutt, så han gjentar et spørsmål kunden ikke hørte ferdig.
// Korte kvitteringer som ikke skal stoppe Petter midt i en setning.
export function erKvittering(t) {
  const r = String(t || "").toLowerCase().replace(/[.,!?…]/g, " ").replace(/\s+/g, " ").trim();
  return /^((ja|jo|jada|ja da|javel|ja vel|mm+|mhm|hm+|ok|okei|okay|flott|fint|bra|supert|greit|takk|hallo|hei|ja ja)( |$))+$/.test(r + " ") && r.split(" ").length <= 3;
}
export const KUTTET_HINT = "(Kunden snakket mens du snakket, så de hørte ikke slutten av det du sa. Var det et spørsmål, still det kort igjen hvis kunden ikke svarte på det.) ";
// Lydstyrke (RMS) i én μ-law-bit.
export function lydRms(b64) {
  const b = fraB64(b64);
  if (!b.length) return 0;
  let sum = 0;
  for (let i = 0; i < b.length; i++) { const v = ULAW_TIL_LIN[b[i]]; sum += v * v; }
  return Math.sqrt(sum / b.length);
}

export function avbrytLyd(b64, niva = 900) {
  const b = atob(b64);
  if (!b.length) return { tale: false, ms: 0 };
  let sum = 0;
  for (let i = 0; i < b.length; i++) { const v = ULAW_TIL_LIN[b.charCodeAt(i)]; sum += v * v; }
  return { tale: Math.sqrt(sum / b.length) > niva, ms: b.length / 8 };
}

// μ-law 8 kHz (flere base64-biter) -> PCM 16-bit 8 kHz (base64), til Gemini Transcribe Live.
export function ulawTilPcm8k(biter) {
  const u = biter.map(fraB64), n = u.reduce((a, b) => a + b.length, 0), ut = new Int16Array(n);
  let i = 0;
  for (const b of u) for (let j = 0; j < b.length; j++) ut[i++] = ULAW_TIL_LIN[b[j]];
  return tilB64(new Uint8Array(ut.buffer));
}

export function ulawTilPcm16k(b64, st = { forrige: 0 }) {
  const u = fraB64(b64), ut = new Int16Array(u.length * 2);
  let f = st.forrige;
  for (let i = 0; i < u.length; i++) {
    const s = ULAW_TIL_LIN[u[i]];
    ut[2 * i] = (f + s) >> 1;
    ut[2 * i + 1] = s;
    f = s;
  }
  st.forrige = f;
  return tilB64(new Uint8Array(ut.buffer));
}

// PCM 24 kHz (base64) -> μ-law 8 kHz (base64). Lavpassfilter (FIR, 49 ledd, grense 3,4 kHz) før vi tar hver tredje
// sample, så stemmen blir klar og uten skurring (aliasing). Filterhistorikken tas vare på i st mellom lydbitene.
const FIR = (() => {
  const n = 49, fc = 3400 / 24000, h = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - (n - 1) / 2;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1)); // Blackman
    h.push(sinc * w); sum += sinc * w;
  }
  return h.map((v) => v / sum);
})();
export function pcm24kTilUlaw(b64, st = {}) {
  const b = fraB64(b64);
  const n = b.length >> 1, dv = new DataView(b.buffer, b.byteOffset, n * 2);
  const hist = st.hist || new Array(FIR.length - 1).fill(0);
  const buf = new Float64Array(hist.length + n);
  for (let i = 0; i < hist.length; i++) buf[i] = hist[i];
  for (let i = 0; i < n; i++) buf[hist.length + i] = dv.getInt16(i * 2, true);
  const ut = [];
  let i = hist.length + (st.fase || 0);
  for (; i < buf.length; i += 3) {
    let y = 0;
    for (let k = 0; k < FIR.length; k++) y += FIR[k] * buf[i - k];
    ut.push(linTilUlaw(Math.max(-32768, Math.min(32767, Math.round(y)))));
  }
  st.fase = i - buf.length;
  st.hist = Array.from(buf.subarray(buf.length - hist.length));
  return tilB64(Uint8Array.from(ut));
}

// Verktøy i Grok/OpenAI-format -> Gemini functionDeclarations (typer med store bokstaver, bare felt Gemini forstår).
function geminiSkjema(s) {
  if (!s || typeof s !== "object") return s;
  const ut = {};
  if (s.type) ut.type = String(s.type).toUpperCase();
  if (s.description) ut.description = s.description;
  if (s.enum) ut.enum = s.enum;
  if (s.items) ut.items = geminiSkjema(s.items);
  if (s.properties) {
    ut.properties = {};
    for (const [k, v] of Object.entries(s.properties)) ut.properties[k] = geminiSkjema(v);
    if (!Object.keys(ut.properties).length) delete ut.properties;
  }
  if (Array.isArray(s.required) && s.required.length) ut.required = s.required;
  return ut;
}
export function geminiVerktoy(verktoy) {
  const decl = (verktoy || []).filter((v) => v && v.name).map((v) => {
    const d = { name: v.name, description: v.description || "" };
    const p = geminiSkjema(v.parameters);
    if (p && p.properties) d.parameters = p;
    return d;
  });
  return decl.length ? [{ functionDeclarations: decl }] : [];
}

// Øktoppsettet for Gemini Live: samme instruksjoner og verktøy som Grok får.
export function geminiStemme(env, kunde) {
  const o = kunde.oppsett;
  // GEMINI_EVA_STEMME: prøv en annen kvinnestemme uten ny deploy (standard Leda).
  const eva = env.GEMINI_EVA_STEMME || GEMINI_STEMME_FOR.Eva;
  if (o && GEMINI_STEMME_FOR[o.stemme]) return GEMINI_STEMME_FOR[o.stemme] === GEMINI_STEMME_FOR.Eva ? eva : GEMINI_STEMME_FOR[o.stemme];
  if (kunde.agent === "Eva") return eva;
  // GEMINI_PETTER_STEMME (ny variabel) i stedet for den gamle GEMINI_STEMME, som kan stå igjen som «Aoede» fra Ada-tiden.
  return env.GEMINI_PETTER_STEMME || GEMINI_STEMME;
}
// Talespråk for Gemini. Med norsk lytting hører Gemini ikke lyden selv, så nb-NO låser bare stemmen til norsk
// (Eva svarte på engelsk 30.11). Uten norsk lytting er det av som før (nb-NO hørte dårligere). GEMINI_SPRAK=av slår det av.
export function geminiSprak(env) {
  if (env.GEMINI_SPRAK) return env.GEMINI_SPRAK === "av" ? "" : env.GEMINI_SPRAK;
  return env.LYTTING !== "gemini" && env.OPENAI_API_KEY ? "nb-NO" : "";
}
export function geminiOppsett(env, kunde) {
  const s = sesjon(env, kunde);
  return {
    setup: {
      model: `models/${env.GEMINI_MODELL || GEMINI_MODELL}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { ...(geminiSprak(env) ? { languageCode: geminiSprak(env) } : {}), voiceConfig: { prebuiltVoiceConfig: { voiceName: geminiStemme(env, kunde) } } },
      },
      systemInstruction: { parts: [{ text: s.instructions + "\n\n" + SPRAK_REGEL }] },
      tools: geminiVerktoy(s.tools),
      realtimeInputConfig: {
        automaticActivityDetection: {
          startOfSpeechSensitivity: env.GEMINI_START_FOLSOMHET || "START_SENSITIVITY_HIGH", // LOW overhørte lav tale på telefon (2026-11-30)
          prefixPaddingMs: 300,
          silenceDurationMs: Number(env.VAD_STILLE_MS) || 450,
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}

// Ser replikken uferdig ut («Ja gjerne, vi», «Det er på grunn av at»)? Da venter vi litt på resten før Petter svarer.
// Preben 15.12: «han lar meg ikke snakke ferdig». Lytteren delte «Ja gjerne, vi …» ved en liten pause, og Petter svarte midt i.
const HENGEORD = new Set("vi jeg du han hun de og men at som det den på til i for med eller så er har skal kan vil kunne skulle ville en et fra om hvis når fordi bare litt mitt min mine heter adressen nummeret".split(" "));
export function erUferdig(t) {
  const s = String(t || "").trim();
  if (!s) return false;
  if (/[.!?]$/.test(s)) return false;
  if (/[,–-]$/.test(s)) return true;
  const ord = s.toLowerCase().replace(/[^\p{L}\d ]/gu, " ").trim().split(/\s+/);
  return ord.length >= 2 && HENGEORD.has(ord[ord.length - 1]);
}

// Hvor lenge innringeren må være stille før replikken regnes som ferdig (ms), ut fra det sekretæren nettopp spurte om.
// 11.12: 1000/600 → 800/500 ms (20 lydsamtaler: svartid ned, adresser riktig 7 → 12, ikke flere avbrudd midt i adresser).
// 14.12 (Preben: «avbryter meg i starten»): på åpne spørsmål («Hva kan jeg hjelpe deg med?») forklarer folk saken
// med pauser, så der venter vi 900 ms. Vanlige svar tilbake til 600 ms (500 ga bare 0,1 sek raskere svar).
export function lytteStilleMs(env, sporsmal = "") {
  return SPURT_KONTAKT.test(String(sporsmal)) ? (Number(env.LYTTE_STILLE_KONTAKT_MS) || 800)
    : SPURT_APENT.test(String(sporsmal)) ? (Number(env.LYTTE_STILLE_APEN_MS) || 900) : (Number(env.LYTTE_STILLE_MS) || 600);
}

// Ordliste til Gemini Transcribe Live (14.12): firmanavn, ord fra tidligere samtaler, steder og gater nær firmaet.
// På 150 telefonklipp ga ordlisten 53 → 57 % riktig (adresser 67 → 78 %).
export const MAKS_ORDLISTE = 1000;
export function lytteOrdliste(kunde = {}, o = kunde.oppsett || {}) {
  const ord = [kunde.firma, o.firma, "Orvelo", "Petter", "Eva", "mannlig", "kvinnelig",
    ...(kunde.lytteord || []).slice(0, 100), ...(o.steder || []).slice(0, 50), ...(o.gater || [])];
  const sett = new Set();
  for (const w of ord) { const t = String(w || "").trim().slice(0, 80); if (t) sett.add(t); if (sett.size >= MAKS_ORDLISTE) break; }
  return [...sett];
}

// Gemini Transcribe Live: øktoppsettet. Modellens egen pausegrense er kort (LYTTE_VAD_MS); vi venter selv resten av
// tiden fra lytteStilleMs, så vi kan bruke ulik ventetid etter hva sekretæren spurte om (det kan ikke endres midt i økten).
export const LYTTE_VAD_MS = 300;
export function geminiLytteOppsett(env, kunde = {}, o) {
  return {
    setup: {
      model: `models/${env.LYTTE_MODELL_GEMINI || "gemini-transcribe-live-1"}`,
      generationConfig: { responseModalities: ["TEXT"] },
      // Høy følsomhet: med vanlig følsomhet ga 15 av 150 testklipp ingen tekst (lav stemme med støy), med høy 9. Like mange riktige.
      realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: Number(env.LYTTE_VAD_MS) || LYTTE_VAD_MS,
        ...(env.LYTTE_FOLSOMHET === "vanlig" ? {} : { startOfSpeechSensitivity: "START_SENSITIVITY_HIGH" }) } },
      inputAudioTranscription: { languageCodes: ["nb-NO"], customVocabulary: lytteOrdliste(kunde, o || kunde.oppsett || {}) },
    },
  };
}

// Norsk lytting: OpenAI-transkripsjon av telefonlyden (μ-law 8 kHz). Navnene hjelper den å skrive firmanavn riktig.
export const MAKS_LYTTEPROMPT = 1000;
export function lytteOppsett(env, kunde = {}, sporsmal = "") {
  const navn = [kunde.firma, kunde.oppsett && kunde.oppsett.firma, "Orvelo", "Petter", "Eva"].filter(Boolean).join(", ");
  // Det sekretæren nettopp spurte om, hjelper talegjenkjenningen å gjette riktig ord (30.11: «kvinnelig» ble
  // «Det gjør jeg du», «Nordfrakt» ble «God frakt»).
  const spurt = sporsmal ? ` Sekretæren spurte nettopp: «${String(sporsmal).slice(-200)}»` : "";
  // OpenAI godtar høyst 1024 tegn i ledeteksten (3.12: med 80 gatenavn ble den 1882 tegn, og lytteren startet ikke).
  // Grunnteksten og spørsmålet kommer først; så lytteord, steder og gatenavn (nærmeste først) så langt det er plass.
  const o = kunde.oppsett || {};
  let prompt = `Telefonsamtale på norsk (mange dialekter) med en sekretær. Første svar er ofte «mannlig» eller «kvinnelig». Innringeren sier firmanavn (ofte med ord som Nord, Sør, Vest, Øst, Bygg, Rør, Rørlegger, Elektro, Maler, Snekker, Murmester, Tak, Frakt, Transport, Service, AS), kan stave navn bokstav for bokstav, og sier adresser, telefonnumre, dager og klokkeslett. Navn: ${navn}.`;
  const plass = MAKS_LYTTEPROMPT - spurt.length;
  if (prompt.length > plass) prompt = prompt.slice(0, Math.max(0, plass));
  const legg = (tittel, ord) => {
    const med = [];
    for (const w of ord || []) { if (prompt.length + ` ${tittel}: ${[...med, w].join(", ")}.`.length > plass) break; med.push(w); }
    if (med.length) prompt += ` ${tittel}: ${med.join(", ")}.`;
  };
  // Ord som er hørt feil i tidligere samtaler (gatenavn, stedsnavn, firmanavn, fagord), se lytteord nedenfor.
  legg("Ord innringere ofte sier", (kunde.lytteord || []).slice(0, 60));
  // Gater og steder nær firmaet (fra Kartverket, nærmeste først): innringerne bor oftest i nærheten (Preben 3.12).
  legg("Steder firmaet dekker", (o.steder || []).slice(0, 15));
  legg("Gatenavn i nærheten", (o.gater || []).slice(0, 80));
  prompt += spurt;
  return {
    type: "transcription",
    audio: {
      input: {
        format: { type: "audio/pcmu" },
        noise_reduction: { type: "near_field" },
        transcription: {
          model: env.LYTTE_MODELL || "gpt-4o-transcribe",
          language: "no",
          prompt,
        },
        turn_detection: {
          type: "server_vad",
          threshold: Number(env.LYTTE_TERSKEL) || 0.5,
          prefix_padding_ms: 300,
          // Kortere deler «Ja. Det stemmer.» i to replikker. Etter spørsmål om navn, adresse eller nummer venter vi lenger:
          // folk tar pauser midt i en adresse eller et nummer, og i simuleringen 2.12 svarte Petter da før de var ferdige (40 avbrudd).
          silence_duration_ms: lytteStilleMs(env, sporsmal),
        },
      },
    },
  };
}

// Første replikk: Gemini har ikke «si nøyaktig dette», så vi ber om det.
export const geminiStart = (forste) => ({
  clientContent: {
    turns: [{ role: "user", parts: [{ text: `(Telefonsamtalen er koblet til. Start med å si nøyaktig dette, og ikke noe mer: «${forste}»)` }] }],
    turnComplete: true,
  },
});

// Øktoppsettet for Grok. Eksportert så tools/test-petter.mjs tester det samme som telefonen bruker.
export function sesjon(env, kunde) {
  const o = kunde.oppsett; // telefonlinje for en kunde
  return {
    voice: env.STEMME || "liora",
    instructions: (o ? o.instruksjoner : kunde.inn ? innringInstruks(kunde) + (kunde.rolle ? "\n\n" + kunde.rolle : "") : instruksjoner(kunde.navn, kunde.firma)) + laerdomTekst(kunde.laerdom),
    tools: o ? o.verktoy : kunde.inn ? INN_VERKTOY(kunde) : VERKTOY,
    // Telefonlinjer har støy, og folk tar små pauser midt i setninger. Litt høyere terskel og lengre pause
    // før Petter svarer gir færre falske avbrytelser og færre ganger han snakker i munnen på kunden.
    turn_detection: {
      type: "server_vad",
      threshold: Number(env.VAD_TERSKEL) || 0.6,
      prefix_padding_ms: 300,
      silence_duration_ms: Number(env.VAD_STILLE_MS) || 450,
    },
    audio: {
      input: { format: { type: "audio/pcmu" }, transcription: { language_hint: "no", keyterms: (o ? o.keyterms || [] : ["Orvelo", "Preben", "Petter", "KI-sekretær", kunde.firma]).filter(Boolean) } },
      output: { format: { type: "audio/pcmu" } },
    },
  };
}

export function forsteReplikk(kunde) {
  if (kunde.oppsett) return kunde.oppsett.forste;
  const hei = kunde.navn ? `God dag, ${kunde.navn.split(" ")[0]}!` : "God dag!";
  return kunde.inn
    ? kunde.velgStemme
      ? "God dag! Du har kommet til Petter, den digitale sekretæren til Orvello. Vil du ha en mannlig eller kvinnelig sekretær?"
      : "God dag! Du har kommet til Petter, den digitale sekretæren til Orvello. Hva heter firmaet ditt?"
    : `${hei} Det er Petter fra Orvelo, en KI-assistent. Du ba om en samtale for å høre hvordan en KI-sekretær høres ut. Passer det nå?`;
}

// tlfWs = WebSocket fra Telnyx eller Twilio. urlParam = parameterne fra stream-URL-en (Telnyx).
// Eksportert så tools/test-petter-samtale.mjs kan kjøre en hel samtale lokalt.
export async function koblSamtale(env, tlfWs, urlParam, ctx) {
  let streamSid = null;
  let callSid = null;
  let erTelnyx = false;
  let kunde = {};
  let xai = null;
  let lenkeSendt = false;
  let notat = null; // sammendraget agenten skriver
  let rapportSendt = false;
  const logg = []; // hele samtalen, som tekst
  const demoHendelser = []; // hva som skjedde i demoen ved innringing
  const brregTreff = new Map(); // org.nr -> treff fra Brønnøysund i denne samtalen
  // Gemini kan bli stille etter et verktøysvar eller når kunden snakket mens den svarte. Da dytter vi den i gang igjen.
  let venterSvarFra = 0, dyttet = false;
  let kundeSnakker = false; // lytteren hører tale nå (fra speech_started til speech_stopped): ikke dytt midt i
  let kundeSnakkerFra = 0;
  let demoLaget = 0, jobber = false; // jobber: lager sekretær nå, ikke spør «er du der?»
  const linjeData = { bookinger: [], beskjeder: [], verktoy: [] }; // telefonlinje: det som ble booket og sendt
  const tid = () => {
    const sek = Math.round((Date.now() - startet) / 1000);
    return `${Math.floor(sek / 60)}:${String(sek % 60).padStart(2, "0")}`;
  };
  const startet = Date.now();
  const ventende = []; // lyd fra kunden før Grok er klar
  const utKo = []; // lyd fra Grok før telefonstrømmen har sagt «start»
  let tlfKlar = false;
  let avbrutt = false; // kunden avbrøt: dropp resten av lyden fra svaret som ble avbrutt
  let lydSlutt = 0; // når lyden vi har sendt er ferdig spilt av hos kunden (ms, omtrent)
  let sisteAktivitet = Date.now(); // sist noen snakket
  let spurtOmTilstede = false;
  let avslutter = false;
  let spurtOmMer = false;

  // Det innringeren sa sist (Gemini: teksten som ikke er logget ennå, ellers siste «Kunde:»-linje).
  let uloggetKunde = "";
  let stemmevalgFerdig = false; // demonummeret: første svar på «mannlig eller kvinnelig?» er sjekket
  const sisteKundeTekst = () => {
    if (uloggetKunde.trim()) return uloggetKunde.trim();
    const l = [...logg].reverse().find((x) => / Kunde: /.test(x));
    return l ? l.replace(/^.*? Kunde: /, "").trim() : "";
  };
  const tilTlf = (obj) => { try { tlfWs.send(JSON.stringify(obj)); } catch {} };
  const sendLyd = (payload) => {
    if (!tlfKlar) { if (utKo.length < 400) utKo.push(payload); return; }
    // PCMU er 8000 byte i sekundet. Hold oversikt over når lyden er ferdig avspilt.
    const ms = (payload.length * 3 / 4) / 8;
    lydSlutt = Math.max(lydSlutt, Date.now()) + ms;
    sisteAktivitet = Date.now();
    if (erTelnyx) tilTlf({ event: "media", media: { payload } });
    else if (streamSid) tilTlf({ event: "media", streamSid, media: { payload } });
  };
  let elStopp = () => {}; // ElevenLabs: stopp svaret som lages (settes nedenfor)
  const lydDbg = (...a) => { if (env.LYD_DEBUG) console.log("LYD", Date.now() % 1000000, ...a); };
  const stoppLyd = () => {
    lydDbg("stoppLyd", "rest", Math.max(0, lydSlutt - Date.now()));
    elStopp();
    lydSlutt = Date.now();
    if (erTelnyx) tilTlf({ event: "clear" }); else if (streamSid) tilTlf({ event: "clear", streamSid });
  };
  // Lokal avbryting. Gemini lager svaret raskere enn det spilles av, så hele replikken ligger ofte i kø hos Twilio
  // før kunden sier «nei». Da sender Gemini ingen «interrupted», og kunden må høre ferdig. Hører vi tydelig tale
  // fra kunden mens Petter snakker, tømmer vi køen selv med en gang.
  const avbrytNiva = Number(env.AVBRYT_NIVA) || 900;
  const avbrytMs = Number(env.AVBRYT_MS) || 160;
  // Med norsk lytting vet vi hva kunden sa: et kort «ja», «mm» eller «ja flott» mens Petter snakker skal ikke kutte
  // spørsmålet (Preben 3.12: «Hvilken adresse gjelder det?» ble kuttet av «ja flott», og han sa «fikk ikke tak i adressen»).
  // Da stopper vi på teksten (alt annet enn en kvittering), eller når kunden har snakket lenge.
  const langTaleMs = Number(env.AVBRYT_LANG_MS) || 700;
  let langTale = null;
  let taleMs = 0;
  let lokalStopp = false; // vi stoppet lyden selv: dropp resten av dette svaret
  // Gemini holder på med en replikk (fra første bit til turnComplete/interrupted). lokalStopp skal bare gjelde den
  // replikken som ble avbrutt. Ellers ble neste svar kastet: 11.12 hørte innringeren 25 sek stillhet i 3 av 20 lydsimuleringer,
  // mens svaret sto i loggen. dropFra: når lokalStopp ble satt (sikring: slippes etter 8 sek).
  let genererer = false, dropFra = 0;
  let lydBitTeller = 0; // lydbiter fra Gemini i denne replikken (LYD_DEBUG)
  let navneForsok = 0; // sjekk_navn i denne samtalen
  let kuttet = false; // Petter ble avbrutt: kunden hørte ikke slutten (sies til modellen sammen med neste kundetekst)
  // Hilsenen («… mannlig eller kvinnelig sekretær?») kan ikke avbrytes. Folk sier gjerne «hallo?» når de blir koblet
  // til, og da ble hilsenen kuttet før spørsmålet kom (Preben 2.12). Vernet slipper når første replikk er ferdig spilt.
  let forsteTurFerdig = false, hilsenVern = env.HILSEN_VERN !== "av";
  const hilsenKo = []; // det innringeren sa mens Gemini ennå lagde hilsenen (ellers avbryter teksten hilsenen)
  const vernHilsen = () => {
    if (hilsenVern && forsteTurFerdig && !elOpptatt() && Date.now() >= lydSlutt) hilsenVern = false;
    return hilsenVern;
  };
  const snakker = () => !avslutter && !vernHilsen() && (Date.now() < lydSlutt || elOpptatt());
  const stoppPetter = () => {
    clearTimeout(langTale);
    if (!snakker()) return;
    lokalStopp = !gemini || genererer; if (lokalStopp) dropFra = Date.now(); avbrutt = true; kuttet = true;
    // Kommer det ingen tekst etter avbruddet (støy, et kremt), må Petter ikke bli stående stille: svarvakten dytter etter 4 sek.
    // 11.12: to av 20 lydsimuleringer fikk 17–24 sek stillhet etter et avbrudd, til «Er du der fortsatt?».
    venterSvarFra = Date.now(); dyttet = false;
    stoppLyd();
  };
  const sjekkAvbryt = (payload) => {
    if (avslutter || Date.now() >= lydSlutt || vernHilsen()) { taleMs = 0; return; }
    const ms = avbrytLyd(payload, avbrytNiva);
    taleMs = ms.tale ? taleMs + ms.ms : Math.max(0, taleMs - ms.ms);
    if (taleMs >= (lytterKlar ? langTaleMs : avbrytMs)) {
      taleMs = 0;
      lokalStopp = !gemini || genererer; if (lokalStopp) dropFra = Date.now();
      venterSvarFra = Date.now(); dyttet = false; // se stoppPetter
      avbrutt = true;
      kuttet = true;
      stoppLyd();
    }
  };
  const tilXai = (obj) => { if (xai && xai.readyState === 1) xai.send(JSON.stringify(obj)); };
  // Gemini: xai er da WebSocket-en til Gemini, og geminiKlar blir satt når oppsettet er godtatt.
  // let: får Gemini ikke startet (3.12: «You exceeded your current quota»), tar OpenAI over samtalen (reserve).
  let motor = velgMotor(env);
  let gemini = motor === "gemini", openai = motor === "openai";
  let reserveBrukt = false, sekretaerHarSnakket = false;
  const funksjonsnavn = {}; // OpenAI: call_id -> verktøynavn
  let geminiKlar = false;
  // Norsk lytting (Preben 30.11): Gemini hører norsk telefonlyd dårlig. OpenAI gpt-4o-transcribe gjør talen om til
  // tekst, og Gemini får teksten og svarer med samme stemme. LYTTING=gemini gir den gamle måten (Gemini hører selv).
  // LYTTER=gemini: Gemini Transcribe Live hører (150 testklipp: 57 % riktig mot OpenAI 48 %). Men i Prebens første ekte
  // samtale 14.12 hørte den mye dårligere («Preben» ble «Kebab»), så OpenAI er standard igjen og Gemini lytter i skyggen.
  const lytterGemini = env.LYTTER === "gemini" && !!env.GEMINI_API_KEY;
  let norskLytting = gemini && env.LYTTING !== "gemini" && (lytterGemini || !!env.OPENAI_API_KEY);
  let lytter = null, lytterKlar = false, lytterFeil = false, lytterFerdig = false, lytterForsok = 0;
  // Lyden fra innringeren de siste 30 sekundene, så ett svar kan skrives ned på nytt av Scribe.
  const lydBiter = []; let lydForste = 0, taleStart = -1, sistSpurt = "";
  const svarLyd = new Map(); // item_id -> lydbitene for det svaret
  let tekstKo = Promise.resolve();
  const fjernMerker = lagMerkefilter();
  const lytterVent = []; // lyd før lytteren er klar
  const tekstVent = []; // tekst fra innringeren mens Gemini-økten kobler til (stemmebytte)
  let geminiTekst = null; // gir teksten til den aktive Gemini-økten
  const glBuf = []; // Gemini-lytteren får 100 ms om gangen (5 Twilio-biter)
  const tilLytter = (pcmu, igjen = false) => {
    if (!igjen) { lydBiter.push(pcmu); if (lydBiter.length > 1500) { lydBiter.shift(); lydForste++; } if (lytterGemini) egSjekk(pcmu); else if (skygge) skyggeLyd(pcmu); }
    if (!lytterKlar) { if (lytterVent.length < 500) lytterVent.push(pcmu); return; }
    if (lytterGemini) {
      glBuf.push(pcmu);
      if (glBuf.length < 5) return;
      try { lytter.send(JSON.stringify({ realtimeInput: { audio: { data: ulawTilPcm8k(glBuf.splice(0)), mimeType: "audio/pcm;rate=8000" } } })); } catch {}
      return;
    }
    try { lytter.send(JSON.stringify({ type: "input_audio_buffer.append", audio: pcmu })); } catch {}
  };
  const innSt = { forrige: 0 }, utSt = {};
  const sendInnLyd = (pcmu) => {
    if (norskLytting && !lytterFeil) return tilLytter(pcmu);
    if (gemini) tilXai({ realtimeInput: { audio: { data: ulawTilPcm16k(pcmu, innSt), mimeType: "audio/pcm;rate=16000" } } });
    else tilXai({ type: "input_audio_buffer.append", audio: pcmu });
  };
  let bytter = false; // holder på å bytte stemme (ny OpenAI-økt)
  const motorKlar = () => !bytter && xai && xai.readyState === 1 && (!gemini || geminiKlar);
  // Be Petter si noe (f.eks. «er du der?»), uten at kunden har sagt noe.
  const be = (instruks) => gemini
    ? tilXai({ clientContent: { turns: [{ role: "user", parts: [{ text: `(${instruks})` }] }], turnComplete: true } })
    : tilXai({ type: "response.create", response: { instructions: instruks } });

  // Stillhet: spør én gang om de er der etter 20 sek, legg på etter 12 sek til. Sparer minutter på telefonsvarer og glemte samtaler.
  const stilleMs = Number(env.STILLE_MS) || 20000;
  const stilleSjekk = setInterval(() => {
    if (avslutter || !xai) return;
    if (jobber) { sisteAktivitet = Date.now(); return; }
    if (kundeSnakker && Date.now() - kundeSnakkerFra > 30000) kundeSnakker = false; // sikring hvis speech_stopped uteblir
    if (gemini && venterSvarFra && !dyttet && !kundeSnakker && Date.now() - venterSvarFra > (Number(env.DYTT_MS) || 4000) && Date.now() > lydSlutt) {
      dyttet = true;
      logg.push(`[${tid()}] (svarte ikke, dyttet)`);
      be(kuttet
        ? "Du ble avbrutt, men innringeren sa ikke noe du fikk med deg. Si kort det viktigste av det du holdt på å si, eller still spørsmålet ditt på nytt."
        : "Innringeren venter på svar. Svar nå kort på det de sa sist, eller si hva som skjer videre.");
    }
    const stille = Date.now() - Math.max(sisteAktivitet, lydSlutt);
    if (!spurtOmTilstede && stille > stilleMs) {
      spurtOmTilstede = true;
      sisteAktivitet = Date.now();
      be("Det har vært stille en stund. Spør kort og vennlig om personen fortsatt er der.");
    } else if (spurtOmTilstede && stille > stilleMs * 0.6) {
      avslutter = true;
      logg.push(`[${tid()}] (lagt på etter stillhet)`);
      leggPaa(0);
    }
  }, Math.min(2000, stilleMs / 4));

  async function leggPaa(etterMs) {
    avslutter = true;
    clearInterval(stilleSjekk);
    await new Promise((r) => setTimeout(r, etterMs));
    // Vent til ha det-replikken faktisk er spilt av (maks 12 sek), så den ikke kuttes midt i.
    for (let i = 0; i < 40 && (Date.now() < lydSlutt + 600 || elOpptatt()); i++) await new Promise((r) => setTimeout(r, 300));
    if (callSid && erTelnyx) await telnyx(env, `calls/${encodeURIComponent(callSid)}/actions/hangup`, {});
    else if (callSid) await twilio(env, `Calls/${callSid}.json`, { Status: "completed" });
    try { tlfWs.close(1000, "ferdig"); } catch {}
    try { xai && xai.close(1000, "ferdig"); } catch {}
    lytterFerdig = true;
    try { lytter && lytter.close(1000, "ferdig"); } catch {}
    try { skygge && skygge.close(1000, "ferdig"); } catch {}
  }

  // Gi Petter rollen som firmaets sekretær (funnet eller nylig laget).
  function spillSekretaer(p, hendelse) {
    kunde.firma = p.navn;
    demoHendelser.push(hendelse);
    const rolle = rolleInstruks(p);
    kunde.rolle = rolle;
    // Hele instruksjonen på nytt (med språkregelen), ikke bare rollen.
    if (openai) tilXai({ type: "session.update", session: { type: "realtime", instructions: openaiSesjon(env, kunde).instructions } });
    else if (!gemini) tilXai({ type: "session.update", session: { instructions: sesjon(env, kunde).instructions } });
    return { funnet: true, firma: p.navn, instruksjoner: rolle, merk: "Følg disse instruksjonene fra nå av, når du spiller sekretæren." };
  }

  async function kjorVerktoy(navn, args) {
    // Navne-løkka (lydsim 11.12: åtte runder «Takk, da retter jeg til …» på ett etternavn). Etter to forsøk noteres navnet
    // som usikkert, og kunden retter det på SMS-en (Preben 11.12). NAVNEFORSOK overstyrer.
    if (navn === "sjekk_navn" && ++navneForsok > (Number(env.NAVNEFORSOK) || 2)) {
      return { info: "Ikke spør om navnet flere ganger. Si «Takk, da skriver jeg det slik, og du får alt på SMS, så kan du rette det der.», skriv navnet slik du best har forstått det med «(usikker)» bak, og gå videre til neste ting." };
    }
    if (kunde.linje && navn !== "legg_paa") {
      // Kundens egen sekretær: verktøyet kjøres i orvelo-sekretar, likt med chatten.
      try {
        const d = await tilSekretar(env, "/telefon/verktoy", { kunde: kunde.linje, fra: kunde.til, navn, args });
        const res = d.res || { feil: "Ingen svar." };
        linjeData.bookinger.push(...(d.bookinger || []));
        linjeData.beskjeder.push(...(d.beskjeder || []));
        linjeData.verktoy.push({ tur: logg.filter((l) => / Kunde: /.test(l)).length, navn, args, res });
        return res;
      } catch (e) {
        console.log("telefon-verktøy feilet", e && e.message);
        return { feil: "Det gikk ikke akkurat nå. Si at du noterer det, og be kunden ringe igjen litt senere hvis det haster." };
      }
    }
    if (navn === "finn_firma") {
      args.navn = samleStaving(args.navn);
      const r = await finnFirma(env, args.navn);
      if (r.funnet) return spillSekretaer(r.profil, `Fant sekretæren til ${r.profil.navn} (${r.profil.id})`);
      demoHendelser.push(`Søkte etter «${String(args.navn || "").slice(0, 60)}»: ${r.flere ? "flere treff" : "ingen treff"}`);
      if (r.flere) return r;
      // Ingen sekretær ennå: søk i Brønnøysundregistrene, så Petter kan lage en med en gang.
      const treff = await tilSekretar(env, "/telefon/firmasok", { navn: args.navn }).then((d) => d.treff || []).catch(() => []);
      for (const t of treff) brregTreff.set(t.orgnr, t);
      if (!treff.length) return { funnet: false, grunn: "Fant verken en sekretær eller firmaet i Brønnøysundregistrene." };
      demoHendelser.push(`Brønnøysund: ${treff.map((t) => `${t.navn} (${t.sted})`).join(", ")}`);
      return { funnet: false, brreg: treff.map((t) => ({ orgnr: t.orgnr, navn: t.navn, sted: t.sted, fag: t.fag })),
        merk: "Vi har ikke laget en sekretær for dette firmaet ennå. Spør om det er ett av disse (navn og sted). Bekrefter de, bruk lag_demo." };
    }
    if (navn === "lag_demo") {
      const orgnr = String(args.orgnr || "").replace(/\D/g, "");
      if (!brregTreff.has(orgnr)) return { ok: false, feil: "Bruk bare et org.nr fra treffene i finn_firma." };
      if (demoLaget >= 2) return { ok: false, feil: "Du har allerede laget to sekretærer i denne samtalen." };
      demoLaget++;
      jobber = true;
      try {
        const d = await tilSekretar(env, "/telefon/lagdemo", { orgnr, fra: kunde.til });
        return spillSekretaer(d.profil, `Laget ny sekretær for ${d.profil.navn} (${d.profil.id})${d.nettside ? " fra " + d.nettside : " uten nettside"}`);
      } catch (e) {
        demoHendelser.push(`Fikk ikke laget sekretær (${orgnr}): ${e && e.message}`);
        return { ok: false, feil: "Det gikk ikke å lage sekretæren akkurat nå. Følg punkt 5 i instruksjonene." };
      } finally { jobber = false; sisteAktivitet = Date.now(); }
    }
    if (navn === "bytt_stemme") {
      const til = args.stemme === "kvinne" ? "Eva" : "Petter";
      if ((kunde.agent || "Petter") === til) return { ok: true, info: `Du er allerede ${til}. Fortsett samtalen.` };
      // Bytt bare når innringeren faktisk har bedt om det. «Du passer fint», «samme det» o.l. betyr at de beholder den som snakker.
      // Teksten fra talegjenkjenningen er ofte feil på norsk telefonlyd («Nördliche Stille»), så vi stopper bare byttet når
      // den tydelig sier at de vil beholde stemmen. Ellers stoler vi på at modellen hørte riktig.
      const sagt = sisteKundeTekst();
      const annen = til === "Eva" ? "Petter" : "Eva";
      // Med norsk lytting har vi pålitelig tekst: bytt bare når innringeren faktisk ba om den andre stemmen.
      const strengt = norskLytting && !lytterFeil && sagt && !BE_OM_STEMME[til].test(sagt);
      if (strengt || (sagt && !STEMMEORD[til].test(sagt) && (BEHOLD.test(sagt) || STEMMEORD[annen].test(sagt))))
        return { ok: false, info: `Innringeren sa «${sagt.slice(0, 80)}» og ba ikke om ${til === "Eva" ? "kvinnestemme" : "mannsstemme"}. Ikke bytt. Si «Den er grei.» og fortsett som ${kunde.agent || "Petter"}.` };
      if (await byttStemme(til)) return { byttet: true };
      return { ok: false, info: "Stemmen kunne ikke byttes akkurat nå. Beklag kort og fortsett selv." };
    }
    // Sekretæren leser ikke opp innringerens nummer (modellen leste sifrene feil): «innringer» eller tomt = nummeret de ringer fra.
    if ((navn === "bestill_demo" || navn === "legg_igjen_beskjed") && normaliserNummer(kunde.til)) args.mobil = rettMobil(args.mobil, normaliserNummer(kunde.til));
    if (navn === "bestill_demo") {
      demoHendelser.push(`Demo-bestilling: ${[args.hva, args.dag, args.klokkeslett, args.navn, args.mobil, args.adresse].filter(Boolean).join(" · ")}`);
      return { ok: true, info: "Bestilt i demoen. Si at kunden får en SMS med bekreftelse (i demoen sendes den ikke)." };
    }
    if (navn === "legg_igjen_beskjed") {
      args.beskjed = String(args.beskjed || "").replace(/^\s*(haster|akutt|hastesak)\s*[:!.-]?\s*/i, "HASTER: ");
      if (!/\d{8,}/.test(String(args.mobil || "").replace(/\D/g, "")))
        return { ok: false, feil: "Beskjeden er IKKE sendt ennå. Haster det, si først det trygge rådet og hva som skjer videre. Spør så om navn og mobilnummer, gjenta nummeret, og send beskjeden når du har det." };
      demoHendelser.push(`Demo-beskjed: ${[args.beskjed, args.navn, args.mobil].filter(Boolean).join(" · ")}`);
      return { ok: true, info: "Beskjeden er notert i demoen." };
    }
    if (navn === "send_bookinglenke") {
      if (!normaliserNummer(kunde.til)) return { ok: false, melding: "Nummeret er ikke en norsk mobil. Si at de kan booke via lenken i e-posten." };
      if (lenkeSendt) return { ok: true, melding: "Lenken er allerede sendt." };
      const r = await sendSms(env, kunde.til,
        `Hei! Her er lenken for å booke et uforpliktende møte (30 min) med Preben i Orvelo: ${env.BOOKING_URL || BOOKING_URL_DEFAULT}`);
      lenkeSendt = r.ok;
      return r.ok ? { ok: true, melding: "SMS med bookinglenke er sendt." } : { ok: false, melding: "SMS feilet. Si at Preben sender lenken." };
    }
    if (navn === "noter_for_preben") {
      notat = args;
      return { ok: true };
    }
    if (navn === "legg_paa") {
      // Innringing: legg aldri på før sekretæren har spurt om det er noe mer (Preben 30.11).
      if ((kunde.inn || kunde.linje) && !spurtOmMer && !SPURT_OM_MER.test(logg.join(" ")) && !KUNDE_FERDIG.test(sisteKundeTekst())) {
        spurtOmMer = true;
        return { ok: false, info: "Ikke legg på ennå. Spør først «Er det noe annet jeg kan hjelpe deg med?» og vent på svar. Legg på først når innringeren sier nei eller ha det." };
      }
      leggPaa(800);
      return { ok: true };
    }
    return { ok: false, melding: "Ukjent verktøy" };
  }

  // Felles for begge lytterne: innringeren begynner å snakke, slutter å snakke, og en ferdig replikk.
  function taleBegynte() {
    kundeSnakker = true; kundeSnakkerFra = Date.now();
    taleStart = Math.max(lydForste, lydForste + lydBiter.length - 15); // 300 ms før talen
    // Innringeren begynner å snakke: stopp Petter med en gang (resten av svaret droppes).
    sisteAktivitet = Date.now();
    spurtOmTilstede = false;
    // Ikke stopp på hvert «ja» og «mm»: vent på teksten, eller stopp hvis kunden snakker lenge.
    clearTimeout(langTale);
    if (env.AVBRYT !== "av" && snakker()) langTale = setTimeout(stoppPetter, langTaleMs);
  }
  function taleSluttet() { kundeSnakker = false; if (venterSvarFra) venterSvarFra = Math.max(venterSvarFra, Date.now()); clearTimeout(langTale); }
  // Uferdig replikk: hold den i opptil UFERDIG_MS (1,5 sek) etter at innringeren tier, og slå den sammen med det som kommer.
  let holdTekst = "", holdBiter = null, holdTimer = null, holdFra = 0;
  function replikkInn(t, biter) {
    if (holdTimer) {
      clearTimeout(holdTimer); holdTimer = null;
      t = `${holdTekst} ${t}`.replace(/\s+/g, " ").trim();
      biter = holdBiter && biter ? holdBiter.concat(biter) : (biter || holdBiter);
      holdTekst = ""; holdBiter = null;
    }
    if (env.UFERDIG !== "av" && erUferdig(t)) {
      holdTekst = t; holdBiter = biter; holdFra = Date.now();
      holdTimer = setTimeout(slippHold, Number(env.UFERDIG_MS) || 1500);
      return;
    }
    replikkFerdig(t, biter);
  }
  function slippHold() {
    // Snakker de fortsatt, vent på resten (men aldri mer enn 8 sek).
    if (kundeSnakker && Date.now() - holdFra < 8000) { holdTimer = setTimeout(slippHold, 300); return; }
    const t = holdTekst, b = holdBiter;
    holdTekst = ""; holdBiter = null; holdTimer = null;
    replikkFerdig(t, b);
  }
  function replikkFerdig(t0, biter) {
    const ore = biter && biter.length > 10 && SPURT_KONTAKT.test(sistSpurt) ? andreOre(env) : "";
    const spurtDa = sistSpurt;
    // Køen holder rekkefølgen på replikkene når én av dem venter på det andre øret.
    tekstKo = tekstKo.then(async () => {
      let t = t0;
      // Svar på navn, adresse eller nummer: bruk det andre ørets nedskrift (hører slike bedre). Feiler det, brukes lytterens.
      if (ore) {
        try {
          const wav = ulawTilWav(biter);
          const s2 = ore === "gemini" ? await geminiSkrivNed(env, wav, lytteOppsett(env, kunde, spurtDa).audio.input.transcription.prompt) : await scribeSkrivNed(env, wav);
          if (/[\p{L}\d]/u.test(s2)) { if (s2 !== t) { console.log(`Andre øre (${ore}):`, s2, "| Lytter:", t); skyggeNotat("Andre øre", s2); } t = s2; }
        } catch (err) { console.log(`Andre øre (${ore}) feilet, bruker lytterens`, err && err.message); }
      }
      if (!/[\p{L}\d]/u.test(t)) return;
      if (snakker()) {
        // Kunden sa noe mens Petter snakket. En kvittering («ja», «mm», «hallo?») lar vi passere uten å kutte ham.
        if (erKvittering(t)) { logg.push(`[${tid()}] Kunde (mens Petter snakket): ${t}`); return; }
        if (env.AVBRYT !== "av") stoppPetter();
      }
      if (geminiTekst && geminiKlar) geminiTekst(t); else tekstVent.push(t);
    });
  }

  function lytterStengt(denne, c) {
    if (lytter !== denne) return;
    lytterKlar = false;
    if (lytterFerdig) return;
    // Lytteren falt ut midt i samtalen: koble til på nytt, ellers ble Petter døv resten av samtalen.
    console.log("Lytter-feil: lytteren stengte", c && c.code, c && c.reason);
    if (lytterForsok++ < 3) startLytting();
    else { lytterFeil = true; console.log("Lytter-feil: Gemini hører selv resten av samtalen"); }
  }
  function lytterFeilet(e) {
    // Uten lytter hører Gemini selv, som før.
    console.log("Norsk lytting feilet, Gemini hører selv", e && e.message);
    lytterFeil = true;
    while (lytterVent.length) ventende.push(lytterVent.shift());
    if (motorKlar()) while (ventende.length) sendInnLyd(ventende.shift());
  }

  // Gemini Transcribe Live (14.12). Modellen deler talen i biter ved korte pauser (LYTTE_VAD_MS) og sender ferdig tekst for
  // hver bit. Vi samler bitene og gir replikken videre når innringeren har vært stille så lenge lytteStilleMs sier.
  let glTekst = "", glStart = -1, glVent = null, glEttervent = false;
  function glFerdig() {
    glVent = null;
    if (!glTekst.trim() && !glEttervent) { glEttervent = true; glVent = setTimeout(glFerdig, 700); return; } // teksten kom ikke ennå
    const t = glTekst.replace(/^[\s.,;:!?…-]+/, "").replace(/\s+/g, " ").trim();
    const biter = glStart >= 0 ? lydBiter.slice(Math.max(0, glStart - lydForste)) : null;
    glTekst = ""; glStart = -1; glEttervent = false;
    if (t) { egLevert += " " + t; replikkInn(t, biter); }
    else if (biter && biter.length >= 25 && env.RESERVEORE !== "av") reserveSkrivNed(biter, "tale uten tekst"); // hørte tale, men fikk ingen tekst
  }

  // Reserveøre (14.12): Transcribe Live hører av og til ikke en replikk i det hele tatt, særlig lav stemme med støy
  // (lydtesten: tre samtaler ble stille i 25 sek). Vi måler selv lydstyrken på innringerens linje. Var det tale som lytteren
  // ikke reagerte på, skriver Gemini flash ned den biten og gir den videre.
  let egStart = -1, egTaleMs = 0, egStilleMs = 0, egUdekket = 0, egLevert = "", stoyGulv = 200, glIAktivitet = false;
  const egVent = []; // tidspunkt for talebiter lytteren ennå ikke har reagert på
  function egSjekk(pcmu) {
    if (env.RESERVEORE === "av" || !lytterKlar) return;
    const rms = lydRms(pcmu), na = Date.now();
    stoyGulv = rms < stoyGulv ? stoyGulv * 0.9 + rms * 0.1 : stoyGulv + (rms - stoyGulv) * 0.002;
    const tale = rms > Math.max(Number(env.RESERVE_NIVA) || 250, stoyGulv * 3);
    while (egVent.length && na - egVent[0] > 800) { egVent.shift(); egUdekket += 20; } // lytteren reagerte ikke innen 0,8 sek
    if (tale) {
      if (egStart < 0) { egStart = Math.max(lydForste, lydForste + lydBiter.length - 16); egUdekket = 0; egLevert = ""; egTaleMs = 0; }
      egTaleMs += 20; egStilleMs = 0;
      if (!glIAktivitet) egVent.push(na);
      return;
    }
    if (egStart < 0) return;
    egStilleMs += 20;
    if (egStilleMs < lytteStilleMs(env, sistSpurt) + 1000) return; // la lytteren bli ferdig først
    egUdekket += glIAktivitet ? 0 : egVent.length * 20; egVent.length = 0;
    const start = egStart, udekket = egUdekket, levert = egLevert.trim(), taleMs = egTaleMs;
    egStart = -1; egUdekket = 0; egLevert = ""; egTaleMs = 0;
    if (udekket < 600 || taleMs < 600) return;
    reserveSkrivNed(lydBiter.slice(Math.max(0, start - lydForste)), levert ? "hørte bare en del" : "hørte ingenting", levert);
  }
  const normTekst = (x) => String(x).toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();
  async function reserveSkrivNed(biter, grunn, levert = "") {
    try {
      const t = await geminiSkrivNed(env, ulawTilWav(biter), "Er det ingen tydelig tale, svar med en tom tekst.", Number(env.RESERVE_VENT_MS) || 5000);
      console.log(`Reserveøre (${grunn}):`, t, levert ? `| Lytter: ${levert}` : "");
      if (!/[\p{L}\d]/u.test(t)) return;
      if (levert) {
        const a = normTekst(t), b = normTekst(levert);
        if (!a || b.includes(a) || a.length < b.length + 8) return; // lytteren fikk med seg det meste
        replikkFerdig(`(Lytteren fikk bare med seg en del av det innringeren sa. Alt de sa var: «${t}») `, null);
        return;
      }
      replikkFerdig(t, null);
    } catch (e) { console.log("Reserveøre feilet", e && e.message); }
  }
  async function startGeminiLytting(o) {
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent", {
        headers: { Upgrade: "websocket", "x-goog-api-key": env.GEMINI_API_KEY },
      });
      if (!r.webSocket) throw new Error(`status ${r.status}`);
      lytter = r.webSocket;
      lytter.accept();
      const denne = lytter;
      lytter.send(JSON.stringify(geminiLytteOppsett(env, kunde, o)));
      const dek = new TextDecoder();
      let ko = Promise.resolve();
      // Gemini sender JSON som binære rammer, i Workers som Blob (må leses asynkront). Køen holder rekkefølgen.
      lytter.addEventListener("message", (m) => { ko = ko.then(async () => {
        let e;
        try {
          const d = m.data;
          e = JSON.parse(typeof d === "string" ? d : d && typeof d.text === "function" && !(d instanceof Uint8Array) ? await d.text() : dek.decode(d));
        } catch { return; }
        if (e.setupComplete) {
          lytterKlar = true; lytterForsok = 0;
          while (lytterVent.length) tilLytter(lytterVent.shift(), true);
          return;
        }
        const va = e.voiceActivity && e.voiceActivity.type;
        const sc = e.serverContent || {};
        if (env.LYTT_DEBUG && (va || sc.inputTranscription || e.error)) console.log("LYTT", va || "", (sc.inputTranscription && sc.inputTranscription.text) || (e.error && JSON.stringify(e.error)) || "");
        if (va === "ACTIVITY_START") {
          glIAktivitet = true; egVent.length = 0; // talen rett før regnes som hørt
          clearTimeout(glVent); glVent = null;
          taleBegynte();
          if (glStart >= 0) taleStart = glStart; else glStart = taleStart; // fortsettelse av samme replikk
          return;
        }
        if (sc.inputTranscription && sc.inputTranscription.text) glTekst += " " + sc.inputTranscription.text.replace(/^[\s.,;:!?…-]+/, ""); // en ny bit kan starte med «. »
        if (va === "ACTIVITY_END") {
          glIAktivitet = false;
          taleSluttet();
          taleStart = -1;
          clearTimeout(glVent);
          glVent = setTimeout(glFerdig, Math.max(0, lytteStilleMs(env, sistSpurt) - (Number(env.LYTTE_VAD_MS) || LYTTE_VAD_MS)));
          return;
        }
        if (e.goAway) console.log("Lytter: goAway", JSON.stringify(e.goAway));
        if (e.error) console.log("Lytter-feil", JSON.stringify(e.error).slice(0, 300));
      }); });
      lytter.addEventListener("close", (c) => lytterStengt(denne, c));
    } catch (e) { lytterFeilet(e); }
  }

  // Skyggetest (Preben 14.12): den gamle hørselen (OpenAI) styrer samtalen. Gemini Transcribe Live lytter samtidig uten å
  // påvirke noe, og begge nedskriftene sendes side om side på e-post etter samtalen. Live-testen 14.12 hørte «Preben» som
  // «Kebab» med 0,3 sek pausegrense og høy følsomhet, så skyggen prøver lengre pause og vanlig følsomhet (SKYGGE_VAD_MS,
  // SKYGGE_FOLSOMHET=hoy). SKYGGE=av slår av.
  let skygge = null, skyggeKlar = false, skyggeForsok = 0;
  const skyggeBuf = [], skyggeLogg = [];
  function skyggeNotat(hvem, t) {
    if (!t || !/[\p{L}\d]/u.test(t) || skyggeLogg.length > 400) return;
    const ms = Date.now() - startet;
    const sist = skyggeLogg[skyggeLogg.length - 1];
    // Biter fra den nye hørselen tett etter hverandre hører til samme replikk.
    if (hvem === "Ny" && sist && sist.hvem === "Ny" && ms - sist.slutt < 1500) { sist.t += " " + t; sist.slutt = ms; return; }
    skyggeLogg.push({ ms, slutt: ms, hvem, t });
  }
  function skyggeLyd(pcmu) {
    if (!skyggeKlar) { if (skyggeBuf.length < 500) skyggeBuf.push(pcmu); return; }
    skyggeBuf.push(pcmu);
    if (skyggeBuf.length < 5) return;
    try { skygge.send(JSON.stringify({ realtimeInput: { audio: { data: ulawTilPcm8k(skyggeBuf.splice(0)), mimeType: "audio/pcm;rate=8000" } } })); } catch {}
  }
  async function startSkygge(o) {
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent", {
        headers: { Upgrade: "websocket", "x-goog-api-key": env.GEMINI_API_KEY },
      });
      if (!r.webSocket) throw new Error(`status ${r.status}`);
      skygge = r.webSocket;
      skygge.accept();
      const denne = skygge;
      const opp = geminiLytteOppsett({ ...env, LYTTE_VAD_MS: env.SKYGGE_VAD_MS || "700", LYTTE_FOLSOMHET: env.SKYGGE_FOLSOMHET === "hoy" ? "" : "vanlig" }, kunde, o);
      skygge.send(JSON.stringify(opp));
      const dek = new TextDecoder();
      let ko = Promise.resolve();
      skygge.addEventListener("message", (m) => { ko = ko.then(async () => {
        let e;
        try {
          const d = m.data;
          e = JSON.parse(typeof d === "string" ? d : d && typeof d.text === "function" && !(d instanceof Uint8Array) ? await d.text() : dek.decode(d));
        } catch { return; }
        if (e.setupComplete) { skyggeKlar = true; skyggeForsok = 0; const b = skyggeBuf.splice(0); while (b.length) skyggeLyd(b.shift()); return; }
        const sc = e.serverContent || {};
        if (sc.inputTranscription && sc.inputTranscription.text) skyggeNotat("Ny", sc.inputTranscription.text.replace(/^[\s.,;:!?…-]+/, "").trim());
        if (e.error) console.log("Skygge-feil", JSON.stringify(e.error).slice(0, 300));
      }); });
      skygge.addEventListener("close", (c) => {
        if (skygge !== denne) return;
        skyggeKlar = false;
        if (lytterFerdig) return;
        console.log("Skygge stengte", c && c.code, c && c.reason);
        if (skyggeForsok++ < 3) startSkygge(o);
      });
    } catch (e) { console.log("Skygge feilet", e && e.message); skygge = null; }
  }
  // Teksten i skygge-e-posten: tid, hvem som hørte, og hva. Telefonnumre skjules.
  function skyggeTekst() {
    const mmss = (ms) => `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
    const navn = { Gammel: "Gammel hørsel", Ny: "Ny hørsel   ", "Andre øre": "Andre øre   " };
    const hendelser = skyggeLogg.map((x) => `[${mmss(x.ms)}] ${navn[x.hvem] || x.hvem}: ${x.t}`);
    return hendelser.join("\n").replace(/\+?\d[\d ]{7,}/g, "[nummer]");
  }

  async function skyggeVarsel() {
    if (!skyggeLogg.some((x) => x.hvem === "Ny") || env.SKYGGE_EPOST === "av") return;
    await varsle(env, `Skyggetest hørsel: ${kunde.firma || kunde.linje || kunde.til}`, {
      Hva: "Gammel hørsel (OpenAI) styrte samtalen. Ny hørsel (Gemini Transcribe Live) lyttet bare. Andre øre = nedskriften som ble brukt på navn, adresse og nummer.",
      Tidspunkt: new Date(startet).toISOString(), Varighet: tid(),
      Innringeren: skyggeTekst(),
      Samtalen: logg.join("\n").replace(/\+?\d[\d ]{7,}/g, "[nummer]"),
    }).catch((e) => console.log("skygge-varsel feilet", e && e.message));
  }

  async function startLytting(o) {
    if (lytterGemini) return startGeminiLytting(o);
    try {
      const r = await fetch("https://api.openai.com/v1/realtime?intent=transcription", {
        headers: { Upgrade: "websocket", Authorization: `Bearer ${env.OPENAI_API_KEY}` },
      });
      if (!r.webSocket) throw new Error(`status ${r.status}`);
      lytter = r.webSocket;
      lytter.accept();
      lytter.send(JSON.stringify({ type: "session.update", session: lytteOppsett(env, kunde, forsteReplikk(kunde)) }));
      lytter.addEventListener("message", (m) => {
        let e;
        try { e = JSON.parse(m.data); } catch { return; }
        if (env.LYTT_DEBUG) console.log("LYTT", e.type, e.transcript || (e.error && e.error.message) || "");
        if (e.type === "input_audio_buffer.speech_started") { taleBegynte(); return; }
        if (e.type === "input_audio_buffer.speech_stopped") { taleSluttet(); return; }
        if (e.type === "input_audio_buffer.committed") {
          if (taleStart >= 0 && e.item_id) {
            svarLyd.set(e.item_id, lydBiter.slice(taleStart - lydForste));
            if (svarLyd.size > 5) svarLyd.delete(svarLyd.keys().next().value);
          }
          taleStart = -1;
          return;
        }
        if (e.type === "conversation.item.input_audio_transcription.completed") {
          const biter = svarLyd.get(e.item_id); svarLyd.delete(e.item_id);
          skyggeNotat("Gammel", (e.transcript || "").trim());
          replikkInn((e.transcript || "").trim(), biter);
          return;
        }
        if (e.type === "conversation.item.input_audio_transcription.failed") {
          // Det innringeren sa ble ikke tekstet: be dem si det igjen i stedet for å bli stille (da spurte Petter «Er du fortsatt der?»).
          console.log("Lytter-feil: teksting feilet", JSON.stringify(e.error || e).slice(0, 200));
          if (geminiTekst && geminiKlar) geminiTekst("(Du hørte ikke hva innringeren sa. Be dem kort si det én gang til.)");
          return;
        }
        if (e.type === "error") console.log("Lytter-feil", JSON.stringify(e).slice(0, 300));
      });
      const denne = lytter;
      lytter.addEventListener("close", (c) => lytterStengt(denne, c));
      lytterKlar = true;
      while (lytterVent.length) tilLytter(lytterVent.shift(), true);
    } catch (e) { lytterFeilet(e); }
  }

  async function startGrok() {
    // Telefonlinje: hent sekretærens oppsett samtidig som vi kobler til Grok, så det ikke tar lenger før han svarer.
    const oppsett = kunde.linje && !kunde.oppsett
      ? tilSekretar(env, "/telefon/oppsett", { kunde: kunde.linje, fra: kunde.til }).catch((e) => { console.log("telefon-oppsett feilet", e && e.message); return null; })
      : null;
    // Gemini-lytteren får ordlisten (gatenavn nær firmaet) når økten starter, så den venter på oppsettet. Lyden imens tas vare på.
    if (norskLytting) { if (lytterGemini && oppsett) oppsett.then((o) => startLytting(o)); else startLytting(); }
    if (norskLytting && !lytterGemini && env.GEMINI_API_KEY && env.SKYGGE !== "av") { if (oppsett) oppsett.then((o) => startSkygge(o)); else startSkygge(); }
    const [r, o] = await Promise.all([openai
      ? fetch(`https://api.openai.com/v1/realtime?model=${encodeURIComponent(env.OPENAI_MODELL || OPENAI_MODELL)}`, {
        headers: { Upgrade: "websocket", Authorization: `Bearer ${env.OPENAI_API_KEY}` },
      })
      : gemini
      ? fetch("https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent", {
        headers: { Upgrade: "websocket", "x-goog-api-key": env.GEMINI_API_KEY },
      })
      : fetch(`https://api.x.ai/v1/realtime?model=${MODEL}`, {
        headers: { Upgrade: "websocket", Authorization: `Bearer ${env.XAI_API_KEY}` },
      }), oppsett]);
    if (o && o.instruksjoner) { kunde.oppsett = o; kunde.firma = o.firma || ""; }
    if (!r.webSocket) {
      console.log(`Fikk ikke kontakt med ${motor}`, r.status, (await r.text()).slice(0, 300));
      leggPaa(0);
      return;
    }
    xai = r.webSocket;
    xai.accept();
    if (kunde.linje && !kunde.oppsett) {
      // Fikk vi ikke hentet sekretæren: si det kort og legg på (bedre enn en sekretær som ikke vet noe).
      kunde.oppsett = { instruksjoner: "Si bare replikken du har fått, ikke noe mer.", verktoy: [], keyterms: [],
        forste: "God dag! Beklager, vi har et teknisk problem akkurat nå. Prøv å ringe igjen om litt." };
      logg.push(`[${tid()}] (fikk ikke hentet sekretæren, la på)`);
      leggPaa(9000);
    }
    if (gemini) { startGemini(xai, forsteReplikk(kunde)); return; }
    const forste = forsteReplikk(kunde);
    if (openai) {
      tilXai({ type: "session.update", session: openaiSesjon(env, kunde) });
      tilXai({ type: "response.create", response: { instructions: `Start samtalen med å si nøyaktig dette, og ikke noe mer: «${forste}»` } });
    } else {
      tilXai({ type: "session.update", session: sesjon(env, kunde) });
      tilXai({
        type: "conversation.item.create",
        item: {
          type: "force_message", role: "assistant", interruptible: true,
          content: [{ type: "output_text", text: forste }],
        },
      });
    }
    while (ventende.length) sendInnLyd(ventende.shift());
    lytt(xai);
  }

  // Ny OpenAI-økt med en annen stemme midt i samtalen (OpenAI lar ikke stemmen byttes etter at økten har snakket).
  // Den nye økten får samtalen så langt i instruksjonene og hilser selv. Lyd fra kunden mens vi bytter, venter i køen.
  async function byttStemme(til) {
    if (!(openai || gemini) || kunde.linje || bytter) return false;
    bytter = true;
    try {
      const r = gemini
        ? await fetch("https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent", {
          headers: { Upgrade: "websocket", "x-goog-api-key": env.GEMINI_API_KEY },
        })
        : await fetch(`https://api.openai.com/v1/realtime?model=${encodeURIComponent(env.OPENAI_MODELL || OPENAI_MODELL)}`, {
          headers: { Upgrade: "websocket", Authorization: `Bearer ${env.OPENAI_API_KEY}` },
        });
      if (!r.webSocket) { console.log(`Stemmebytte: fikk ikke kontakt med ${motor}`, r.status); return false; }
      const ny = r.webSocket;
      ny.accept();
      const gammel = xai;
      const fra = kunde.agent || "Petter";
      kunde.agent = til;
      demoHendelser.push(`Byttet stemme: ${fra} -> ${til}`);
      logg.push(`[${tid()}] (byttet til ${til})`);
      xai = ny;
      const sa = logg.filter((l) => / (Kunde|Petter|Eva): /.test(l)).slice(-16).join("\n");
      const historikk = sa ? `# Samtalen så langt (${fra} snakket før deg)\n${sa}` : "";
      const hei = til === "Eva"
        ? (kunde.firma ? "God dag! Jeg er Eva, og jeg tar over herfra." : "Det er Eva her. Hva heter firmaet ditt?")
        : "Det er Petter igjen. Da tar jeg over.";
      if (gemini) {
        // Gemini: ny økt med den nye stemmen. Lyden fra kunden venter i køen til oppsettet er godtatt.
        geminiKlar = false;
        startGemini(ny, hei, historikk);
      } else {
        lytt(ny);
        const s = openaiSesjon(env, kunde);
        if (historikk) s.instructions += "\n\n" + historikk;
        tilXai({ type: "session.update", session: s });
        tilXai({ type: "response.create", response: { instructions: `Si nøyaktig dette, og ikke noe mer: «${hei}»` } });
      }
      try { gammel && gammel.close(1000, "byttet stemme"); } catch {}
      return true;
    } catch (e) {
      console.log("Stemmebytte feilet", e && e.message);
      return false;
    } finally {
      bytter = false;
      if (motorKlar()) while (ventende.length) sendInnLyd(ventende.shift());
    }
  }

  // Hendelser fra OpenAI/Grok. Hendelser fra en økt vi har byttet bort fra, ignoreres.
  function lytt(ws) {
    ws.addEventListener("message", async (m) => {
      if (ws !== xai) return;
      let e;
      try { e = JSON.parse(m.data); } catch { return; }
      const t = e.type;
      if (t === "response.created") { avbrutt = false; return; }
      if (t === "response.output_audio.delta" || t === "response.audio.delta") {
        if (!avbrutt) sendLyd(e.delta);
        return;
      }
      if (t === "response.output_audio_transcript.done" || t === "response.audio_transcript.done") {
        if (e.transcript && e.transcript.trim()) logg.push(`[${tid()}] ${kunde.agent || "Petter"}: ${e.transcript.trim()}${avbrutt ? " (avbrutt)" : ""}`);
        return;
      }
      if (t.includes("input_audio_transcription.completed")) {
        if (e.transcript && e.transcript.trim()) logg.push(`[${tid()}] Kunde: ${e.transcript.trim()}`);
        return;
      }
      if (t === "input_audio_buffer.speech_started") {
        // Kunden begynte å snakke: stopp det som spilles, og dropp resten av svaret som er på vei.
        sisteAktivitet = Date.now();
        spurtOmTilstede = false;
        if (Date.now() < lydSlutt) avbrutt = true;
        stoppLyd();
        return;
      }
      if (t === "input_audio_buffer.speech_stopped") { sisteAktivitet = Date.now(); return; }
      if ((t === "response.output_item.added" || t === "response.output_item.done") && e.item && e.item.type === "function_call") {
        funksjonsnavn[e.item.call_id] = e.item.name;
        return;
      }
      if (t === "response.function_call_arguments.done") {
        let args = {};
        try { args = JSON.parse(e.arguments || "{}"); } catch {}
        const navn = e.name || funksjonsnavn[e.call_id];
        const res = await kjorVerktoy(navn, args);
        if (res && res.byttet) return; // ny økt med ny stemme har tatt over
        tilXai({ type: "conversation.item.create", item: { type: "function_call_output", call_id: e.call_id, output: JSON.stringify(res) } });
        if (navn !== "legg_paa" || !res.ok) tilXai({ type: "response.create" });
        return;
      }
      if (t === "error") console.log(`${motor}-feil`, JSON.stringify(e).slice(0, 300));
    });
    ws.addEventListener("close", () => { if (ws !== xai) return; clearInterval(stilleSjekk); try { tlfWs.close(1000, "grok lukket"); } catch {} });
  }

  // ws = Gemini-økten, forste = det Petter/Eva sier først, ekstra = tekst lagt til instruksjonene (samtalen så langt ved stemmebytte).
  // ---------- ElevenLabs som munn ----------
  // Gemini lager fortsatt lyd, men vi bruker teksten (outputTranscription) og lar ElevenLabs lese den opp, rett i
  // telefonformatet (μ-law 8 kHz), én setning om gangen. Får vi ikke lyd fra ElevenLabs, spilles
  // Gemini-lyden for den replikken i stedet, så samtalen aldri blir stille. STEMME_MOTOR=gemini slår det av.
  const elPaa = motor === "gemini" && !!env.ELEVENLABS_API_KEY && env.STEMME_MOTOR !== "gemini";
  const elAktive = new Set();
  elStopp = () => { for (const t of elAktive) t.stopp(); };
  // Grunnen til at ElevenLabs ikke virket skrives én gang i samtaleloggen, så den synes i e-posten.
  let elFeilLogget = false;
  const elLoggFeil = (grunn) => { if (elFeilLogget) return; elFeilLogget = true; logg.push(`[${tid()}] (ElevenLabs virket ikke, bruker Gemini-stemmen: ${String(grunn || "ukjent").slice(0, 160)})`); };
  // Kommer det ingen lyd fra ElevenLabs innen EL_VENT_MS etter at første tekstbit er sendt (eller EL_MAKS_MS etter
  // første Gemini-lyd, hvis teksten aldri kommer), spilles Gemini-lyden, så det aldri blir stille.
  const EL_VENT_MS = Number(env.ELEVENLABS_VENT_MS) || 2500;
  const EL_MAKS_MS = Math.max(EL_VENT_MS, Number(env.ELEVENLABS_MAKS_MS) || 5000);
  const elVakt = (t, ms, hva) => {
    clearTimeout(t.vakt);
    t.vakt = setTimeout(() => { if (!t.fikkLyd && !t.stoppet && !t.feil) t.reserve(`ingen lyd ${ms} ms etter ${hva}`); }, ms);
  };
  function elOpptatt() { for (const t of elAktive) if (!t.ferdig && !t.stoppet) return true; return false; }
  function elStemme() {
    const o = kunde.oppsett;
    const a = (o && { cedar: "Petter", marin: "Eva", Petter: "Petter", Eva: "Eva" }[o.stemme]) || kunde.agent || "Petter";
    return a === "Eva" ? (env.ELEVENLABS_EVA || EL_STEMME.Eva) : (env.ELEVENLABS_PETTER || EL_STEMME.Petter);
  }
  // Rask vei (standard): eleven_flash_v2_5 over WebSocket. Teksten sendes bit for bit, og ElevenLabs begynner å lese
  // før setningen er ferdig. Like rask som Gemini-stemmen i testsamtalene (rundt 2 s svartid).
  function elTurWs() {
    const t = { geminiLyd: [], fikkLyd: false, feil: false, stoppet: false, ferdig: false, ws: null };
    elAktive.add(t);
    const slutt = () => { t.ferdig = true; elAktive.delete(t); };
    const reserve = (grunn) => {
      if (t.fikkLyd || t.feil || t.stoppet) return;
      t.feil = true;
      clearTimeout(t.vakt);
      console.log("ElevenLabs feilet, bruker Gemini-stemmen:", grunn);
      elLoggFeil(grunn);
      if (!t.stoppet) for (const u of t.geminiLyd) sendLyd(u);
      t.geminiLyd = [];
    };
    t.reserve = reserve;
    t.stopp = () => { t.stoppet = true; clearTimeout(t.vakt); t.geminiLyd = []; try { t.ws && t.ws.close(1000, "avbrutt"); } catch {} slutt(); };
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${elStemme()}/stream-input?model_id=${encodeURIComponent(elModell())}`
      + "&output_format=ulaw_8000&language_code=no&auto_mode=true&inactivity_timeout=30";
    t.klar = fetch(url, { headers: { Upgrade: "websocket", "xi-api-key": env.ELEVENLABS_API_KEY } }).then((r) => {
      if (!r.webSocket) throw new Error(`status ${r.status}`);
      const ws = r.webSocket;
      ws.accept();
      t.ws = ws;
      if (t.stoppet) { try { ws.close(1000, "avbrutt"); } catch {} return null; }
      ws.addEventListener("message", (m) => {
        let e; try { e = JSON.parse(typeof m.data === "string" ? m.data : new TextDecoder().decode(m.data)); } catch { return; }
        if (e.audio && !t.stoppet && !t.feil) { t.fikkLyd = true; clearTimeout(t.vakt); t.geminiLyd = []; sendLyd(e.audio); }
        if (e.isFinal) { reserve("ingen lyd"); slutt(); try { ws.close(1000, "ferdig"); } catch {} }
        else if (e.error || (e.message && !e.audio)) reserve(e.error || e.message);
      });
      ws.addEventListener("close", (c) => { reserve(`lukket ${c && c.code} ${(c && c.reason) || ""}`.trim()); slutt(); });
      ws.addEventListener("error", () => { reserve("feil"); slutt(); });
      ws.send(JSON.stringify({ text: " ", voice_settings: { stability: 0.5, similarity_boost: 0.8, speed: Number(env.ELEVENLABS_FART) || 1.05 } }));
      return ws;
    }).catch((e) => { reserve(e && e.message); slutt(); return null; });
    t.ko = t.klar;
    // Gemini-teksten kommer nesten ord for ord. Sendes den slik, leser ElevenLabs hvert ord for seg og det hakker,
    // så vi samler til hel setning eller ledd (. ! ? : ; ,) og ber ElevenLabs lese den med en gang (flush).
    t.rest = "";
    const sendBit = (x, flush) => { t.ko = t.ko.then((ws) => { if (ws && !t.stoppet) { try { ws.send(JSON.stringify(flush ? { text: x, flush: true } : { text: x })); } catch { reserve("send"); } } return ws; }); };
    t.tekst = (x) => {
      if (t.stoppet) return;
      t.rest += x;
      const m = t.rest.match(/^([\s\S]*[.!?:;,])(\s+)/);
      if (!m || !/[\p{L}\d]/u.test(m[1])) return;
      if (!t.tekstSendt) { t.tekstSendt = true; if (!t.fikkLyd) elVakt(t, EL_VENT_MS, "første tekst"); }
      sendBit(m[1] + " ", true);
      t.rest = t.rest.slice(m[0].length);
    };
    t.avslutt = () => {
      const rest = t.rest.trim(); t.rest = "";
      if (rest) { if (!t.tekstSendt) { t.tekstSendt = true; if (!t.fikkLyd) elVakt(t, EL_VENT_MS, "første tekst"); } sendBit(rest + " ", true); }
      t.ko = t.ko.then((ws) => { if (ws && !t.stoppet) { try { ws.send(JSON.stringify({ text: "" })); } catch {} } return ws; });
    };
    t.gemini = (u) => {
      if (t.stoppet || t.fikkLyd) return;
      if (t.feil) { sendLyd(u); return; }
      t.geminiLyd.push(u);
      if (!t.vakt) elVakt(t, EL_MAKS_MS, "første Gemini-lyd");
    };
    return t;
  }
  const elModell = () => env.ELEVENLABS_MODELL || EL_MODELL;
  // Modeller som ikke virker over WebSocket (eleven_v4_turbo) hentes setning for setning over HTTP.
  const elTur = () => (/v4/.test(elModell()) ? elTurHttp() : elTurWs());

  // Tregere vei: eleven_v4_turbo uttaler æøå litt bedre, men virker ikke over WebSocket, så den hentes per setning.
  function elTurHttp() {
    // Teksten deles i setninger. Hver setning hentes som en strøm (HTTP) med en gang den er ferdig, og spilles i rekkefølge.
    const t = { geminiLyd: [], fikkLyd: false, feil: false, stoppet: false, ferdig: false, rest: "", deler: [], avsluttet: false, styring: [] };
    elAktive.add(t);
    const slutt = () => { t.ferdig = true; elAktive.delete(t); };
    const reserve = (grunn) => {
      if (t.fikkLyd || t.feil) { if (!t.feil) console.log("ElevenLabs feilet midt i en replikk:", grunn); return; }
      t.feil = true;
      clearTimeout(t.vakt);
      console.log("ElevenLabs feilet, bruker Gemini-stemmen:", grunn);
      elLoggFeil(grunn);
      if (!t.stoppet) for (const u of t.geminiLyd) sendLyd(u);
      t.geminiLyd = [];
    };
    t.reserve = reserve;
    t.stopp = () => { t.stoppet = true; clearTimeout(t.vakt); t.geminiLyd = []; for (const a of t.styring) { try { a.abort(); } catch {} } slutt(); };
    const hent = (setning) => {
      const a = new AbortController();
      t.styring.push(a);
      return fetch(`https://api.elevenlabs.io/v1/text-to-speech/${elStemme()}/stream?output_format=ulaw_8000`, {
        method: "POST",
        signal: a.signal,
        headers: { "xi-api-key": env.ELEVENLABS_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ text: setning, model_id: elModell(), language_code: "no",
          voice_settings: { stability: 0.5, similarity_boost: 0.8, speed: Number(env.ELEVENLABS_FART) || 1.05 } }),
      });
    };
    let venter = null; // vekker spill-løkka når en ny setning er klar
    const vekk = () => { if (venter) { const v = venter; venter = null; v(); } };
    t.legg = (setning) => { if (!t.stoppet && /[\p{L}\d]/u.test(setning)) { t.deler.push(hent(setning).catch((e) => e)); vekk(); } };
    (async () => {
      for (let i = 0; ; i++) {
        while (i >= t.deler.length && !t.avsluttet && !t.stoppet) await new Promise((r) => { venter = r; });
        if (t.stoppet || i >= t.deler.length) break;
        const r = await t.deler[i];
        if (t.stoppet) break;
        if (!r || r instanceof Error || !r.ok || !r.body) { reserve(r instanceof Error ? r.message : `status ${r && r.status}`); if (!t.fikkLyd) break; continue; }
        const les = r.body.getReader();
        try {
          for (;;) {
            const { done, value } = await les.read();
            if (done || t.stoppet || t.feil) break;
            if (value && value.length) { t.fikkLyd = true; clearTimeout(t.vakt); t.geminiLyd = []; sendLyd(tilB64(value)); }
          }
        } catch (e) { reserve(e && e.message); }
      }
      if (!t.fikkLyd && !t.stoppet) reserve("ingen lyd");
      slutt();
    })();
    // Tekst fra Gemini: send hele setninger videre så snart de er ferdige.
    t.tekst = (x) => {
      if (t.stoppet || t.feil) return;
      if (!t.tekstSendt) { t.tekstSendt = true; if (!t.fikkLyd) elVakt(t, EL_VENT_MS + 1000, "første tekst"); }
      t.rest += x;
      const m = t.rest.match(/^([\s\S]*[.!?:])(\s+)/);
      if (m) { t.legg(m[1].trim()); t.rest = t.rest.slice(m[0].length); }
    };
    t.avslutt = () => { if (!t.feil) t.legg(t.rest.trim()); t.rest = ""; t.avsluttet = true; vekk(); };
    // Gemini-lyden for replikken: tas vare på til vi vet om ElevenLabs virker.
    t.gemini = (u) => {
      if (t.stoppet || t.fikkLyd) return;
      if (t.feil) { sendLyd(u); return; }
      t.geminiLyd.push(u);
      if (!t.vakt) elVakt(t, EL_MAKS_MS, "første Gemini-lyd");
    };
    return t;
  }

  function startGemini(ws, forste, ekstra = "") {
    const oppsett = geminiOppsett(env, kunde);
    if (ekstra) oppsett.setup.systemInstruction.parts[0].text += "\n\n" + ekstra;
    tilXai(oppsett);
    let innTekst = "", utTekst = "";
    let tur = null; // ElevenLabs-replikken som lages nå
    const nyTur = () => { if (elPaa && !tur && !lokalStopp) tur = elTur(); return tur; };
    const loggKunde = () => { if (innTekst.trim()) logg.push(`[${tid()}] Kunde: ${innTekst.trim()}`); innTekst = ""; uloggetKunde = ""; };
    // Demonummeret: svarer innringeren «kvinnelig» på første spørsmål, bytter vi til Eva selv, også om modellen glemmer verktøyet.
    const sjekkStemmevalg = async () => {
      if (!kunde.velgStemme || stemmevalgFerdig || (kunde.agent || "Petter") !== "Petter") return false;
      const t = innTekst.trim();
      if (!t) return false;
      stemmevalgFerdig = true;
      if (!STEMMEORD.Eva.test(t) || /ikke\s+(en\s+)?(kvin|dame)/i.test(t)) return false;
      loggKunde();
      return await byttStemme("Eva");
    };
    const loggAda = () => {
      if (/[\p{L}\d]/u.test(utTekst)) {
        logg.push(`[${tid()}] ${kunde.agent || "Petter"}: ${utTekst.trim()}${avbrutt ? " (avbrutt)" : ""}`);
        sistSpurt = utTekst.trim();
        sekretaerHarSnakket = true;
        if (lytterKlar && !lytterGemini && env.LYTT_OPPDATER !== "av") { try { lytter.send(JSON.stringify({ type: "session.update", session: lytteOppsett(env, kunde, utTekst.trim()) })); } catch {} }
      }
      utTekst = ""; avbrutt = false;
    };
    // Norsk lytting: teksten fra lytteren blir innringerens replikk.
    const tekstInn = async (tekst) => {
      if (env.LYTT_DEBUG) console.log("TEKSTINN", ws !== xai ? "feil-okt" : "", hilsenVern && !forsteTurFerdig ? "i-ko" : "", tekst);
      if (ws !== xai) return;
      if (hilsenVern && !forsteTurFerdig) { hilsenKo.push(tekst); return; }
      innTekst += (innTekst ? " " : "") + tekst;
      uloggetKunde = innTekst;
      venterSvarFra = Date.now(); dyttet = false;
      sisteAktivitet = Date.now();
      spurtOmTilstede = false;
      if (await sjekkStemmevalg()) return; // Eva tar over og hilser selv
      loggAda();
      loggKunde();
      // Et nytt svar kommer: det forrige er avbrutt eller ferdig, så lyden skal ikke lenger holdes tilbake.
      // (Ellers ble hele neste svar droppet når innringeren avbrøt etter at Gemini var ferdig med replikken.)
      // Holder Gemini ennå på med forrige replikk, er resten av den utdatert: dropp den til den er ferdig.
      lokalStopp = genererer; if (lokalStopp) dropFra = Date.now();
      lydDbg("tekstInn", "gen", genererer, "->lokalStopp", lokalStopp, tekst.slice(0, 40));
      tur = null;
      const hint = kuttet ? KUTTET_HINT : ""; kuttet = false;
      tilXai({ clientContent: { turns: [{ role: "user", parts: [{ text: hint + merkInnringerNr(tekst, kunde.til) }] }], turnComplete: true } });
    };
    geminiTekst = tekstInn;
    const dek = new TextDecoder();
    // Gemini sender JSON som binære rammer. Med vår compatibility_date kommer de som Blob i Workers (ikke ArrayBuffer),
    // og Blob må leses asynkront. Køen holder rekkefølgen på lydbitene.
    let ko = Promise.resolve();
    ws.addEventListener("message", (m) => {
      const d = m.data;
      const tekst = typeof d === "string" ? d : (d && typeof d.text === "function") ? d.text() : dek.decode(d);
      ko = ko.then(() => tekst).then((t) => { behandle(t); }, () => {});
    });
    async function behandle(t) {
      if (ws !== xai) return; // en økt vi har byttet bort fra
      let e;
      try { e = JSON.parse(t); } catch { return; }
      if (e.setupComplete) {
        geminiKlar = true;
        tilXai(geminiStart(forste));
        while (ventende.length) sendInnLyd(ventende.shift());
        while (tekstVent.length) await tekstInn(tekstVent.shift());
        return;
      }
      const sc = e.serverContent;
      if (sc) {
        if (sc.inputTranscription && sc.inputTranscription.text) {
          innTekst += sc.inputTranscription.text;
          uloggetKunde = innTekst;
          venterSvarFra = Date.now(); dyttet = false;
          sisteAktivitet = Date.now();
          spurtOmTilstede = false;
        }
        if (sc.interrupted) lydDbg("interrupted", "gen", genererer, "lokalStopp", lokalStopp);
        if (sc.interrupted) {
          // Kunden begynte å snakke: stopp det som spilles. Gemini sender ikke mer av det avbrutte svaret.
          lokalStopp = false; genererer = false;
          sisteAktivitet = Date.now();
          spurtOmTilstede = false;
          if (Date.now() < lydSlutt || elOpptatt()) { avbrutt = true; kuttet = true; }
          stoppLyd();
          tur = null;
          loggAda();
        }
        if (sc.modelTurn && sc.modelTurn.parts) {
          if (await sjekkStemmevalg()) return;
          loggKunde();
          genererer = true;
          if (lokalStopp && Date.now() - dropFra > 8000) lokalStopp = false; // sikring: aldri kast lyd lenger enn 8 sek
          for (const p of sc.modelTurn.parts) {
            if (p.inlineData && p.inlineData.data) {
              if (lokalStopp) { lydDbg("dropper lyd"); continue; } // kunden avbrøt dette svaret (svarvakten venter fortsatt, så den dytter hvis ingenting kommer)
              venterSvarFra = 0; lydBitTeller++;
              const ut = pcm24kTilUlaw(p.inlineData.data, utSt);
              if (!ut) continue;
              if (nyTur()) tur.gemini(ut); else sendLyd(ut);
            }
          }
        }
        if (sc.outputTranscription && sc.outputTranscription.text) {
          // Gemini skriver av og til merker som «<no speech>{pause}» (10 av 100 simulerte samtaler 2.12). Slike skal aldri leses opp.
          const bit = fjernMerker(sc.outputTranscription.text);
          utTekst += bit;
          if (bit && !lokalStopp && nyTur()) tur.tekst(bit);
        }
        if (sc.turnComplete) {
          forsteTurFerdig = true;
          if (tur) { tur.avslutt(); tur = null; }
          lydDbg("turnComplete", "lokalStopp", lokalStopp, "lydbiter", lydBitTeller, "tekst", utTekst.slice(0, 50), "elPaa", !!elPaa, "rest", Math.max(0, lydSlutt - Date.now())); lydBitTeller = 0;
          lokalStopp = false; genererer = false; if (await sjekkStemmevalg()) return; loggKunde(); loggAda();
          for (const t of hilsenKo.splice(0)) await tekstInn(t);
        }
        return;
      }
      if (e.toolCall && e.toolCall.functionCalls) {
        if (await sjekkStemmevalg()) return;
        loggKunde();
        const svar = [];
        for (const f of e.toolCall.functionCalls) {
          const res = await kjorVerktoy(f.name, f.args || {});
          if (res && res.byttet) return; // ny økt med ny stemme har tatt over
          svar.push({ id: f.id, name: f.name, response: f.name === "legg_paa" && res.ok ? { ok: true, info: "Samtalen avsluttes. Ikke si mer." } : res });
        }
        tilXai({ toolResponse: { functionResponses: svar } });
        if (!svar.some((x) => x.name === "legg_paa" && x.response.ok)) { venterSvarFra = Date.now(); dyttet = false; }
        return;
      }
      if (e.error) console.log("Gemini-feil", JSON.stringify(e).slice(0, 300));
    }
    ws.addEventListener("close", (c) => {
      if (ws !== xai) return;
      if (c && c.code && c.code !== 1000) console.log("Gemini lukket", c.code, String(c.reason || "").slice(0, 200));
      // Lukket Gemini før sekretæren har sagt noe (kvote brukt opp, feil nøkkel, nedetid): OpenAI tar over samtalen,
      // med sin egen stemme og lytting, i stedet for at innringeren møter stillhet. RESERVE=av slår det av.
      if (c && c.code !== 1000 && !sekretaerHarSnakket && !reserveBrukt && env.OPENAI_API_KEY && env.RESERVE !== "av") {
        reserveBrukt = true;
        console.log("Gemini feilet før første replikk, bytter til OpenAI");
        logg.push(`[${tid()}] (Gemini feilet: ${String((c && c.reason) || c.code).slice(0, 80)}, OpenAI tar over)`);
        motor = "openai"; gemini = false; openai = true;
        if (norskLytting) { norskLytting = false; lytterFerdig = true; try { lytter && lytter.close(1000, "reserve"); } catch {} }
        xai = null;
        startGrok().catch((e) => { console.log("reserve feilet", e && e.message); try { tlfWs.close(1000, "reserve feilet"); } catch {} });
        return;
      }
      clearInterval(stilleSjekk); try { tlfWs.close(1000, "gemini lukket"); } catch {}
    });
  }

  tlfWs.addEventListener("message", async (m) => {
    let e;
    try { e = JSON.parse(m.data); } catch { return; }
    if (e.event === "media") {
      if (e.media.track && e.media.track !== "inbound") return;
      if (env.AVBRYT !== "av") sjekkAvbryt(e.media.payload);
      if (norskLytting && !lytterFeil) { tilLytter(e.media.payload); return; }
      if (motorKlar()) sendInnLyd(e.media.payload);
      else if (ventende.length < 250) ventende.push(e.media.payload);
      return;
    }
    if (e.event === "start") {
      erTelnyx = !!e.start.call_control_id;
      streamSid = e.start.streamSid || e.stream_id || null;
      callSid = e.start.callSid || e.start.call_control_id || null;
      if (tidligStart) {
        // Grok ble startet da strømmen koblet til. Sjekk at innringingen gjelder denne samtalen, og send lyden som venter.
        if (kunde.inn && urlParam.cid !== callSid) {
          console.log("Innringing: feil samtale-id");
          leggPaa(0);
          return;
        }
        tlfKlar = true;
        while (utKo.length) sendLyd(utKo.shift());
        return;
      }
      tlfKlar = true;
      const p = e.start.customParameters || {};
      const kjent = await sjekkParam(p);
      // Innringing via Twilio: parameterne er signert for akkurat denne samtalen.
      if (!kjent || (kjent.inn && p.cid !== callSid)) {
        if (kjent) console.log("Innringing: feil samtale-id");
        try { tlfWs.close(1008, "ugyldig"); } catch {}
        return;
      }
      kunde = kjent;
      kunde.laerdom = await hentLaerdom(env, laerdomId(kunde));
      kunde.lytteord = await hentLytteord(env, laerdomId(kunde));
      setTimeout(() => leggPaa(0), MAKS_SEK * 1000);
      await startGrok();
      return;
    }
    if (e.event === "stop") {
      try { xai && xai.close(1000, "lagt på"); } catch {}
      await rapportNaa();
    }
  });
  tlfWs.addEventListener("close", async () => {
    clearInterval(stilleSjekk);
    try { xai && xai.close(1000, "lagt på"); } catch {}
    lytterFerdig = true;
    try { lytter && lytter.close(1000, "lagt på"); } catch {}
    try { skygge && skygge.close(1000, "lagt på"); } catch {}
    await rapportNaa();
  });

  // Sjekker de signerte parameterne. Gir kunde-objektet, eller null hvis noe er galt.
  async function sjekkParam(p) {
    if (p.modus === "inn") {
      const forventet = await hmac(env.TWILIO_AUTH_TOKEN, `inn|${p.cid}|${p.fra}|${p.ts}` + (p.kunde ? `|${p.kunde}` : ""));
      if (!likt(p.sig, forventet) || Date.now() - Number(p.ts) > 2 * 60 * 1000) { console.log("Ugyldig innringing-signatur"); return null; }
      // Demonummeret (ikke en kundes linje): innringeren velger mannlig eller kvinnelig sekretær først. STEMMEVALG=av slår det av.
      const velgStemme = !p.kunde && (openai || gemini) && env.STEMMEVALG !== "av";
      return { til: p.fra || "ukjent", navn: "", firma: "", inn: true, linje: p.kunde || "", ...(velgStemme ? { velgStemme } : {}) };
    }
    // Sjekk at samtalen faktisk ble startet av /ring (signert), ellers legg på.
    const forventet = await hmac(env.TWILIO_AUTH_TOKEN, `samtale|${p.til}|${p.ts}`);
    if (!likt(p.sig, forventet) || Date.now() - Number(p.ts) > 15 * 60 * 1000) { console.log("Ugyldig samtale-signatur"); return null; }
    return { til: p.til, navn: p.navn || "", firma: p.firma || "" };
  }

  // Telnyx legger parameterne i URL-en, så vi kan koble til Grok med en gang strømmen åpnes,
  // i stedet for å vente på «start». Det sparer rundt et halvt sekund før Petter sier hei.
  let tidligStart = false;
  if (urlParam && urlParam.sig) {
    const kjent = await sjekkParam(urlParam);
    if (!kjent) { try { tlfWs.close(1008, "ugyldig"); } catch {} return; }
    tidligStart = true;
    kunde = kjent;
    kunde.laerdom = await hentLaerdom(env, laerdomId(kunde));
    kunde.lytteord = await hentLytteord(env, laerdomId(kunde));
    setTimeout(() => leggPaa(0), MAKS_SEK * 1000);
    await startGrok();
  }

  // Én e-post per samtale: sammendrag + hele samtalen som tekst.
  // Rapporten (e-post, drift og feilsjekk) må få kjøre ferdig etter at telefonen har lagt på. Uten waitUntil
  // kan Workers stoppe den underveis (30.11: ingen e-post og ingen feilsjekk etter samtalene).
  function rapportNaa() {
    const p = sendRapport().catch((e) => console.log("rapport feilet", e && e.message));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
    return p;
  }
  async function sendRapport() {
    if (rapportSendt || !kunde.til) return;
    rapportSendt = true;
    if (kunde.linje) {
      // Kundens egen linje: beskjeder og bookinger har allerede gått til firmaet. Her logges bare samtalen
      // (ukesrapport, kostnad og kvalitetssjekk i orvelo-sekretar). Nummeret til den som ringte tas ikke med.
      const utskrift = logg.map((l) => { const m = l.match(/^\[[^\]]*\] (Kunde|Petter): (.*)$/); return m ? [m[1] === "Kunde" ? "kunde" : "ai", m[2].replace(/\+?\d[\d ]{7,}/g, "[nummer]")] : null; }).filter(Boolean);
      // fra: nummeret de ringte fra, så sekretæren kan be firmaet ringe tilbake hvis ingenting ble sendt (lagres ikke i loggen).
      await tilSekretar(env, "/telefon/slutt", { kunde: kunde.linje, fra: kunde.til, start: new Date(startet).toISOString(), sek: Math.round((Date.now() - startet) / 1000),
        utskrift, bookinger: linjeData.bookinger, beskjeder: linjeData.beskjeder, verktoy: linjeData.verktoy })
        .catch((e) => console.log("telefon-slutt feilet", e && e.message));
      await feilsjekk(env, laerdomId(kunde), logg, kunde.laerdom, "kundens telefonlinje").catch((e) => console.log("feilsjekk feilet", e && e.message));
      await skyggeVarsel();
      return;
    }
    await skyggeVarsel();
    const n = notat || {};
    const varselStatus = await varsle(env, `${kunde.inn ? "Innringing" : "Orvelo-samtale"}: ${kunde.firma || kunde.til} (interesse: ${n.interesse || "ukjent"})`, {
      Retning: kunde.inn ? "Kunden ringte demonummeret" : "Agenten ringte kunden",
      Demo: demoHendelser.join("\n"),
      Nummer: kunde.til, Navn: kunde.navn || "", Firma: kunde.firma || "",
      Tidspunkt: new Date(startet).toISOString(),
      Varighet: tid(),
      Interesse: n.interesse || "", Bransje: n.bransje || "", "Ønsket tid": n.onsket_tid || "",
      Sammendrag: n.sammendrag || "Agenten skrev ikke sammendrag (kunden la kanskje på).",
      "Bookinglenke sendt": lenkeSendt ? "ja" : "nei",
      Samtale: logg.length ? logg.join("\n") : "(ingen tekst registrert)",
    });
    // Kostnad (Orvelos egne salgssamtaler) og sporbar logg til kvalitetssjekken på /drift i orvelo-sekretar.
    // Bare når KV-en KUNDER er koblet til. Nummeret lagres ikke i sporet.
    // Feilsjekken først, så status for e-post og feilsjekk står i sporet på /drift (der vi kan se om noe svikter).
    const sjekk = await feilsjekk(env, laerdomId(kunde), logg, kunde.laerdom, kunde.inn ? "demonummeret" : "utgående samtale")
      .then((r) => (r ? `${r.funn.length} funn` : "hoppet over"), (e) => { console.log("feilsjekk feilet", e && e.message); return "feilet: " + (e && e.message); });
    if (env.KUNDER) await lagreDrift(env, Math.round((Date.now() - startet) / 1000), logg, kunde.inn ? "ring-inn" : "ring-ut", n, { varsel: varselStatus, feilsjekk: sjekk }).catch((e) => console.log("drift feilet", e && e.message));
  }
}

// ---------- feilsjekk etter hver samtale og lærdommer ----------
// Etter hver samtale leser Grok samtalen og finner det Petter/Eva gjorde feil, med forslag til en ny regel.
// Funnene lagres som feilsjekk:<id>:<tid> (60 dager). Preben godtar eller avviser forslagene på /drift (fanen Feilsjekk) i orvelo-sekretar.
// Godtatte regler lagres i laerdom:<id> og legges til instruksjonene fra neste samtale.
// id = kundens id på egen telefonlinje, ellers «orvelo» (demonummeret og utgående samtaler).
const FEILSJEKK_DAGER = 60, MAKS_LAERDOM = 40;
export const laerdomId = (kunde) => kunde.linje ? String(kunde.linje).replace(/[^a-z0-9-]/gi, "").slice(0, 60) : "orvelo";
export async function hentLaerdom(env, id) {
  if (!env.KUNDER) return [];
  try { const l = await env.KUNDER.get("laerdom:" + id, "json"); return Array.isArray(l) ? l : []; } catch { return []; }
}
// Lytteord: ord sekretæren hørte feil, så innringeren måtte rette eller gjenta dem (2.12: «Håsteinsgata»).
// Feilsjekken finner dem, og de legges automatisk i ledeteksten til talegjenkjenningen fra neste samtale.
// Bare gatenavn, stedsnavn, firmanavn og fagord, aldri navn på personer eller telefonnumre (personvern).
const LYTTEORD_DAGER = 180, MAKS_LYTTEORD = 60;
export async function hentLytteord(env, id) {
  if (!env.KUNDER) return [];
  try { const l = await env.KUNDER.get("lytteord:" + id, "json"); return Array.isArray(l) ? l.filter((x) => typeof x === "string") : []; } catch { return []; }
}
export function rensLytteord(ord) {
  return (Array.isArray(ord) ? ord : []).map((o) => String(o || "").replace(/\s+/g, " ").trim())
    .filter((o) => o.length >= 3 && o.length <= 40 && !/\d{3,}/.test(o) && /^[\p{L}][\p{L}\p{N} .'-]*$/u.test(o));
}
export async function lagreLytteord(env, id, nye) {
  const rene = rensLytteord(nye);
  if (!env.KUNDER || !rene.length) return [];
  const gamle = await hentLytteord(env, id);
  const sett = new Map();
  for (const o of [...rene, ...gamle]) if (!sett.has(o.toLowerCase())) sett.set(o.toLowerCase(), o); // nyeste først
  const liste = [...sett.values()].slice(0, MAKS_LYTTEORD);
  await env.KUNDER.put("lytteord:" + id, JSON.stringify(liste), { expirationTtl: LYTTEORD_DAGER * 86400 });
  return rene;
}
export function laerdomTekst(laerdom) {
  const l = (laerdom || []).filter((x) => x && x.regel);
  if (!l.length) return "";
  return "\n\nLÆRDOMMER FRA TIDLIGERE SAMTALER (godkjent av Preben, følg dem alltid):\n" + l.map((x) => "- " + x.regel).join("\n");
}
const FEILSJEKK_SYSTEM = `Du kvalitetssjekker en telefonsamtale mellom en innringer og en norsk digital telefonsekretær (Petter eller Eva).
Finn konkrete feil sekretæren gjorde. Eksempler: misforsto eller gjentok feil navn, firmanavn, adresse eller nummer; byttet ikke stemme da innringeren ba om det (eller byttet uten at de ba om det);
sa «okei»/«ok», «hei» eller «hallo»; sa forkortelsen «KI»; brukte engelske ord; ble stille eller svarte ikke; stilte samme spørsmål flere ganger; avbrøt; lovet noe den ikke kan vite (priser, tider);
avsluttet uten å oppsummere; ga feil eller uhøflig svar; forsto ikke fagord.
Ikke regn med feil i transkripsjonen av innringeren (talegjenkjenning kan høre feil). Ikke foreslå regler som allerede står i listen over gjeldende lærdommer.
For hver feil: skriv en kort regel på norsk (én setning, i du-form, til sekretæren) som ville hindret feilen neste gang. Regelen skal gjelde generelt, ikke bare denne innringeren, og ikke inneholde navn eller telefonnummer.
I tillegg: list ord sekretæren hørte eller uttalte feil, slik at innringeren måtte rette eller gjenta dem («Nei, Håsteinsgata»), under "hortFeil". Ta bare med gatenavn, stedsnavn, firmanavn og fagord, skrevet riktig slik innringeren mente dem. Aldri navn på personer, og aldri telefonnumre eller husnumre.
Svar som JSON: {"feil":[{"hva":"kort beskrivelse av feilen","sitat":"kort sitat fra samtalen","regel":"forslag til ny regel","alvor":"hoy|middels|lav"}],"hortFeil":["Håsteinsgata"]}. Ingen feil: {"feil":[],"hortFeil":[]}. Maks 5 feil og 5 ord.`;
export async function feilsjekk(env, id, logg, laerdom, kanal) {
  const gem = env.KI_TEKST !== "grok" && !!env.GEMINI_API_KEY; // Preben 4.12: Gemini i stedet for Grok
  if (!env.KUNDER || !(gem || env.XAI_API_KEY) || env.FEILSJEKK === "av") return null;
  const linjer = logg.filter((l) => / (Kunde|Petter|Eva): /.test(l)).map((l) => l.replace(/\+?\d[\d ]{7,}/g, "[nummer]"));
  if (linjer.length < 3) return null; // for kort til å si noe
  const bruker = `Kanal: ${kanal}\nGjeldende lærdommer:\n${(laerdom || []).map((x) => "- " + x.regel).join("\n") || "(ingen)"}\n\nSamtalen:\n${linjer.slice(-120).join("\n")}`;
  const r = await fetch(gem ? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions" : "https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${gem ? env.GEMINI_API_KEY : env.XAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: gem ? env.GEMINI_TEKST_MODELL || "gemini-flash-latest" : env.TEKST_MODELL || "grok-4-fast-non-reasoning",
      temperature: 0.1, response_format: { type: "json_object" }, ...(gem ? { reasoning_effort: "low" } : {}),
      messages: [{ role: "system", content: FEILSJEKK_SYSTEM }, { role: "user", content: bruker }] }),
  });
  if (!r.ok) throw new Error((gem ? "Gemini" : "Grok") + " svarte " + r.status);
  const d = await r.json();
  const innhold = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "{}";
  let funn = [], hortFeil = [];
  try {
    const j = JSON.parse(innhold.slice(innhold.indexOf("{"), innhold.lastIndexOf("}") + 1));
    funn = j.feil || []; hortFeil = (j.hortFeil || []).slice(0, 5);
  } catch { funn = []; }
  const kort = (t, n) => String(t || "").replace(/\+?\d[\d ]{7,}/g, "[nummer]").slice(0, n);
  funn = funn.filter((f) => f && f.regel).slice(0, 5).map((f, i) => ({ nr: i, hva: kort(f.hva, 200), sitat: kort(f.sitat, 200), regel: kort(f.regel, 300),
    alvor: ["hoy", "middels", "lav"].includes(f.alvor) ? f.alvor : "middels", status: "ny" }));
  const t = Date.now();
  const lagt = await lagreLytteord(env, id, hortFeil).catch(() => []);
  const rec = { id, kanal, t: new Date(t).toISOString(), funn, lytteord: lagt, samtale: linjer.slice(-120) };
  // Nøkkelen sorterer nyeste først (omvendt tid).
  await env.KUNDER.put(`feilsjekk:${id}:${String(9e15 - t).padStart(16, "0")}`, JSON.stringify(rec),
    { expirationTtl: FEILSJEKK_DAGER * 86400, metadata: { n: funn.length, a: funn.filter((f) => f.status === "ny").length, t: rec.t, k: kanal } });
  return rec;
}

// ---------- kostnad og spor (samme format som orvelo-sekretar, se /drift der) ----------
const SPOR_DAGER = 30, KOST_DAGER = 400;
const osloDato = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
export async function lagreDrift(env, sek, logg, kanal, notat, status = {}) {
  const id = "orvelo";
  const key = `kost:${id}:${osloDato(Date.now()).slice(0, 7)}`;
  const k = (await env.KUNDER.get(key, "json")) || {};
  k.talesek = (k.talesek || 0) + sek; k.taleokter = (k.taleokter || 0) + 1; k.sist = new Date().toISOString();
  await env.KUNDER.put(key, JSON.stringify(k), { expirationTtl: KOST_DAGER * 86400 });
  if (!logg.length) return;
  const meldinger = logg.map((l) => { const m = l.match(/^\[[^\]]*\] (Kunde|Petter|Eva): (.*)$/); return m ? [m[1] === "Kunde" ? "kunde" : "ai", m[2].replace(/\+?\d[\d ]{7,}/g, "[nummer]")] : ["info", l]; });
  const rec = { id, kanal, t: new Date(Date.now() - sek * 1000).toISOString(), prov: false, meldinger: meldinger.slice(-80), verktoy: [],
    flagg: notat && notat.sammendrag ? [] : ["Agenten skrev ikke sammendrag"], info: { sek, interesse: (notat && notat.interesse) || "", ...status } };
  await env.KUNDER.put(`spor:${osloDato(Date.now())}:${id}:${Math.random().toString(36).slice(2, 10)}`, JSON.stringify(rec),
    { expirationTtl: SPOR_DAGER * 86400, metadata: { f: rec.flagg.length, k: kanal, p: 0 } });
}

// ---------- endepunkter ----------

async function kodeEndepunkt(request, env) {
  let b = {};
  try { b = await request.json(); } catch {}
  if (b.nettside) return json({ ok: true }); // felle for roboter
  const til = normaliserNummer(b.nummer);
  if (!til) return json({ feil: "Skriv inn et norsk mobilnummer (8 siffer)." }, 400);
  if (!b.samtykke) return json({ feil: "Du må krysse av for at vi får ringe deg." }, 400);
  const ip = request.headers.get("CF-Connecting-IP") || "ukjent";
  if (forMange("kode:" + ip, 5, 60 * 60 * 1000) || forMange("kode:" + til, 3, 60 * 60 * 1000)) {
    return json({ feil: "Mange forsøk. Prøv igjen senere." }, 429);
  }
  const test = env.TEST_NUMMER && normaliserNummer(env.TEST_NUMMER) === til;
  const kode = test ? "0000" : String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, "0");
  const ts = Date.now();
  const sig = await hmac(env.TWILIO_AUTH_TOKEN, `kode|${til}|${kode}|${ts}`);
  if (test) return json({ ok: true, billett: `${ts}.${sig}`, test: true });
  // Koden går via Sveve i orvelo-sekretar (Twilio-SMS fra «Orvelo» når ikke norske telefoner, 17.12). Twilio er reserve.
  let r = null;
  if (env.TWILIO_AUTH_TOKEN && (env.SEKRETAR || env.SEKRETAR_URL)) {
    const d = await tilSekretar(env, "/telefon/kodesms", { til, kode }).catch(() => null);
    if (d && d.sms && d.sms.ok) r = { ok: true };
  }
  if (!r) r = await sendSms(env, til, `Din kode fra Orvelo: ${kode}`);
  if (!r.ok) return json({ feil: `Fikk ikke sendt SMS (${twilioFeil(r)}).` }, 502);
  return json({ ok: true, billett: `${ts}.${sig}` });
}

async function ringEndepunkt(request, env, url) {
  let b = {};
  try { b = await request.json(); } catch {}
  const til = normaliserNummer(b.nummer);
  if (!til || !b.samtykke) return json({ feil: "Mangler nummer eller samtykke." }, 400);
  if (forMange("ring:" + til, 4, 60 * 60 * 1000)) return json({ feil: "Mange forsøk. Prøv igjen senere." }, 429);
  const [tsTekst, sig] = String(b.billett || "").split(".");
  const ts = Number(tsTekst);
  const kode = String(b.kode || "").replace(/\D/g, "");
  if (!ts || Date.now() - ts > KODE_GYLDIG_MS) return json({ feil: "Koden har gått ut. Be om en ny." }, 400);
  if (!likt(sig, await hmac(env.TWILIO_AUTH_TOKEN, `kode|${til}|${kode}|${ts}`))) {
    return json({ feil: "Feil kode. Sjekk SMS-en og prøv igjen." }, 400);
  }

  const navn = String(b.navn || "").slice(0, 60).trim();
  const firma = String(b.firma || "").slice(0, 80).trim();
  const naa = String(Date.now());
  const samtaleSig = await hmac(env.TWILIO_AUTH_TOKEN, `samtale|${til}|${naa}`);
  const wss = `wss://${url.host}/media`;

  if (elUtKlar(env)) {
    // Eva (ElevenLabs) ringer fra demonummeret, samme agent som svarer 55 60 83 23 (Preben 17.12). Hun kan lage
    // demoen deres, sende bookinglenken og sende en ferdig utfylt avtale med 14 dager gratis.
    const r = await elRingUt(env, { til, navn, firma });
    if (!r.ok) return json({ feil: `Fikk ikke ringt (${r.feil}).` }, 502);
  } else if (brukTelnyx(env)) {
    // Telnyx sender ikke egne parametere i stream-starten, så de ligger i URL-en (signert som før).
    const q = new URLSearchParams({ til, ts: naa, sig: samtaleSig, navn, firma });
    const r = await telnyx(env, "calls", {
      connection_id: env.TELNYX_CONNECTION_ID, to: til, from: env.TELNYX_FROM,
      stream_url: `${wss}?${q}`, stream_track: "inbound_track",
      stream_bidirectional_mode: "rtp", stream_bidirectional_codec: "PCMU",
      time_limit_secs: MAKS_SEK,
    });
    if (!r.ok) return json({ feil: `Fikk ikke ringt (${telnyxFeil(r)}).` }, 502);
  } else {
    const r = await ringTwilio(env, til, wss, naa, samtaleSig, navn, firma);
    if (!r.ok) return json({ feil: `Fikk ikke ringt (${twilioFeil(r)}).` }, 502);
  }

  // Samtykkelogg: Preben får en e-post per samtykke (tidspunkt, nummer, tekst de krysset av for).
  await varsle(env, `Samtykke: ${firma || til} ba om å bli ringt`, {
    Nummer: til, Navn: navn, Firma: firma, Tidspunkt: new Date().toISOString(),
    "Bekreftet med SMS-kode": "ja", Samtykketekst: SAMTYKKETEKST,
  });
  return json({ ok: true });
}

function ringTwilio(env, til, wss, naa, samtaleSig, navn, firma) {
  const twiml =
    `<Response><Connect><Stream url="${xmlEsc(wss)}">` +
    `<Parameter name="til" value="${xmlEsc(til)}"/><Parameter name="ts" value="${naa}"/>` +
    `<Parameter name="sig" value="${samtaleSig}"/><Parameter name="navn" value="${xmlEsc(navn)}"/>` +
    `<Parameter name="firma" value="${xmlEsc(firma)}"/></Stream></Connect></Response>`;

  return twilio(env, "Calls.json", { To: til, From: env.TWILIO_FROM, Twiml: twiml, TimeLimit: String(MAKS_SEK) });
}

// Telefonlinjen: linje:<+47nummer> i KV -> kunde-id (settes på /lag, del 4). "" = Orvelos eget demonummer.
export async function finnLinje(env, til) {
  if (!env.KUNDER) return "";
  let s = String(til || "").replace(/[\s().-]/g, "");
  if (s.startsWith("0047")) s = "+" + s.slice(2);
  if (/^\d{8}$/.test(s)) s = "+47" + s;
  if (!/^\+47\d{8}$/.test(s)) return "";
  const id = await env.KUNDER.get("linje:" + s).catch(() => null);
  return id && /^[a-z0-9-]{1,80}$/.test(id) ? id : "";
}

// Kall til orvelo-sekretar, signert med TWILIO_AUTH_TOKEN. Bruker service-bindingen SEKRETAR
// (workers.dev-adresser kan ikke alltid kalle hverandre direkte), ellers SEKRETAR_URL.
export async function tilSekretar(env, sti, data) {
  const body = JSON.stringify(data);
  const ts = String(Date.now());
  const init = { method: "POST", headers: { "Content-Type": "application/json", "X-Orvelo-Ts": ts, "X-Orvelo-Sig": await hmac(env.TWILIO_AUTH_TOKEN, `tlf|${ts}|${body}`) }, body };
  const base = (env.SEKRETAR_URL || "https://orvelo-sekretar.preben-m-hilleren.workers.dev").replace(/\/$/, "");
  const r = env.SEKRETAR ? await env.SEKRETAR.fetch(new Request(base + sti, init)) : await fetch(base + sti, init);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.feil || `HTTP ${r.status}`);
  return d;
}

// Svarer et innkommende anrop og kobler det til /media med signerte parametere.
async function svarInnringing(env, url, pl) {
  const cid = String(pl.call_control_id || "");
  if (!cid) return;
  const fra = String(pl.from || "").slice(0, 20);
  const id = `calls/${encodeURIComponent(cid)}/actions`;
  // Er nummeret som ble ringt en kundes telefonlinje? Da svarer Petter som kundens sekretær.
  const kunde = await finnLinje(env, pl.to);
  const grense = kunde ? forMange("inn:" + kunde, 120, 60 * 60 * 1000) : forMange("inn:alle", 60, 60 * 60 * 1000);
  if (forMange("inn:" + fra, 6, 60 * 60 * 1000) || grense) {
    await telnyx(env, `${id}/reject`, { cause: "USER_BUSY" });
    return;
  }
  const ts = String(Date.now());
  const sig = await hmac(env.TWILIO_AUTH_TOKEN, `inn|${cid}|${fra}|${ts}` + (kunde ? `|${kunde}` : ""));
  const q = new URLSearchParams({ modus: "inn", cid, fra, ts, sig, ...(kunde ? { kunde } : {}) });
  const r = await telnyx(env, `${id}/answer`, {
    stream_url: `wss://${url.host}/media?${q}`, stream_track: "inbound_track",
    stream_bidirectional_mode: "rtp", stream_bidirectional_codec: "PCMU",
  });
  if (!r.ok) console.log("Klarte ikke å svare innringing", telnyxFeil(r));
}

// Twilio signerer webhooken: HMAC-SHA1 av adressen + alle feltene sortert, med TWILIO_AUTH_TOKEN, i base64.
export async function twilioSignaturOk(env, adresse, felt, signatur) {
  let data = adresse;
  for (const k of Object.keys(felt).sort()) data += k + felt[k];
  const key = await crypto.subtle.importKey("raw", enc.encode(env.TWILIO_AUTH_TOKEN), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return likt(String(signatur || ""), btoa(String.fromCharCode(...mac)));
}

const twimlSvar = (xml) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${xml}</Response>`, { headers: { "Content-Type": "text/xml; charset=utf-8" } });

// Innringing til et Twilio-nummer (kundens telefonlinje eller Orvelos eget nummer). Samme flyt som Telnyx:
// finn kunden på nummeret som ble ringt, og koble samtalen til /media med signerte parametere.
async function twilioInnringing(request, env, url, mangler) {
  const felt = Object.fromEntries(new URLSearchParams(await request.text()));
  if (!(await twilioSignaturOk(env, request.url, felt, request.headers.get("X-Twilio-Signature")))) {
    console.log("Twilio-innringing: ugyldig signatur");
    return new Response("Ugyldig signatur", { status: 403 });
  }
  if (mangler.length || env.INNRING === "av") return twimlSvar(`<Reject reason="busy"/>`);
  const cid = String(felt.CallSid || "");
  const fra = String(felt.From || "").slice(0, 20);
  if (!cid) return twimlSvar(`<Reject/>`);
  const kunde = await finnLinje(env, felt.To);
  const grense = kunde ? forMange("inn:" + kunde, 120, 60 * 60 * 1000) : forMange("inn:alle", 60, 60 * 60 * 1000);
  if (forMange("inn:" + fra, 6, 60 * 60 * 1000) || grense) return twimlSvar(`<Reject reason="busy"/>`);
  const ts = String(Date.now());
  const sig = await hmac(env.TWILIO_AUTH_TOKEN, `inn|${cid}|${fra}|${ts}` + (kunde ? `|${kunde}` : ""));
  const p = { modus: "inn", cid, fra, ts, sig, ...(kunde ? { kunde } : {}) };
  const param = Object.entries(p).map(([k, v]) => `<Parameter name="${k}" value="${xmlEsc(v)}"/>`).join("");
  return twimlSvar(`<Connect><Stream url="${xmlEsc(`wss://${url.host}/media`)}">${param}</Stream></Connect>`);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Telefonen bruker Gemini (og OpenAI som reserve); Grok-nøkkelen (XAI_API_KEY) ble slettet 7.12 og trengs ikke lenger.
    // Før 11.12 sto XAI_API_KEY her, så alle innringinger fikk «opptatt» etter at nøkkelen ble slettet.
    const mangler = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"].filter((k) => !env[k]);
    if (!env.GEMINI_API_KEY && !env.OPENAI_API_KEY && !env.XAI_API_KEY) mangler.push("GEMINI_API_KEY eller OPENAI_API_KEY");
    if (!brukTelnyx(env) && !env.TWILIO_FROM) mangler.push("TWILIO_FROM eller TELNYX_*");

    // Telnyx sender hendelser hit. Innkommende anrop besvares og kobles til Grok; resten svarer vi bare OK på.
    if (url.pathname === "/telnyx" && request.method === "POST") {
      let h = {};
      try { h = await request.json(); } catch {}
      const d = h.data || {};
      const pl = d.payload || {};
      if (d.event_type === "call.initiated" && pl.direction === "incoming" && brukTelnyx(env) && !mangler.length && env.INNRING !== "av") {
        await svarInnringing(env, url, pl);
      }
      return new Response("ok");
    }

    // ElevenLabs Agents (test 15.12): oppstart, verktøy og samtaleslutt. Se el-agent.js.
    if (url.pathname.startsWith("/el/")) return elRute(request, env, url, ctx);

    // Twilio: «A call comes in» på et Twilio-nummer peker hit.
    if (url.pathname === "/twilio/innring" && request.method === "POST") return twilioInnringing(request, env, url, mangler);

    if (url.pathname === "/media") {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Forventer WebSocket", { status: 426 });
      if (mangler.length) return new Response("Ikke satt opp", { status: 500 });
      const [klient, server] = Object.values(new WebSocketPair());
      server.accept();
      koblSamtale(env, server, Object.fromEntries(url.searchParams), ctx);
      return new Response(null, { status: 101, webSocket: klient });
    }

    if (request.method === "POST" && (url.pathname === "/kode" || url.pathname === "/ring")) {
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) return json({ feil: "Ikke tillatt" }, 403);
      if (mangler.length) return json({ feil: "Tjenesten er ikke satt opp ennå." }, 500);
      return url.pathname === "/kode" ? kodeEndepunkt(request, env) : ringEndepunkt(request, env, url);
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(side(url.searchParams.get("firma") || "", env.BOOKING_URL || BOOKING_URL_DEFAULT, elUtKlar(env) ? "Eva" : "Petter"), {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Robots-Tag": "noindex" },
      });
    }

    return new Response("Ikke funnet", { status: 404 });
  },
};

// ---------- «ring meg»-siden ----------

const SAMTYKKETEKST =
  "Jeg ber om at Orvelo ringer meg én gang på dette nummeret med en KI-assistent (automatisk stemme) " +
  "for å fortelle om KI-sekretær-tjenesten og avtale et møte.";

export function side(firma, bookingUrl, agent = "Petter") {
  const f = xmlEsc(firma.slice(0, 80));
  return `<!doctype html>
<html lang="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hør KI-sekretæren · Orvelo</title>
<style>
:root{--bg:#f6f7fb;--kort:#fff;--tekst:#141826;--dempet:#5b6275;--aksent:#5b5bf0;--aksent2:#3d3dd0;--kant:#e3e6ef;--feil:#c62828;--ok:#1b7f4b}
@media (prefers-color-scheme:dark){:root{--bg:#0e1018;--kort:#171a26;--tekst:#eef0f7;--dempet:#a3a9bd;--aksent:#8a8aff;--aksent2:#a5a5ff;--kant:#2a2f42;--feil:#ff8a80;--ok:#6fdc9f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tekst);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:460px;margin:0 auto;padding:40px 16px}
.kort{background:var(--kort);border:1px solid var(--kant);border-radius:16px;padding:24px}
h1{font-size:1.6rem;line-height:1.25;margin:0 0 8px}p{margin:0 0 16px;color:var(--dempet)}
label{display:block;font-weight:600;margin:14px 0 6px}input[type=text],input[type=tel]{width:100%;padding:12px;border:1px solid var(--kant);border-radius:10px;background:transparent;color:inherit;font:inherit}
.sjekk{display:flex;gap:10px;align-items:flex-start;margin:16px 0;font-size:.9rem;color:var(--dempet)}.sjekk input{margin-top:4px;width:18px;height:18px;flex:none}
button{width:100%;padding:14px;border:0;border-radius:10px;background:var(--aksent);color:#fff;font:600 1rem inherit;cursor:pointer}button:hover{background:var(--aksent2)}button:disabled{opacity:.6;cursor:wait}
.melding{margin-top:12px;font-size:.95rem}.melding.feil{color:var(--feil)}.melding.ok{color:var(--ok)}
.skjult{display:none}.felle{position:absolute;left:-9999px}.liten{font-size:.85rem;margin-top:18px}.liten a{color:var(--aksent)}
</style></head><body><main><div class="kort">
<h1>Hør hvordan en KI-sekretær høres ut</h1>
<p>${agent === "Eva" ? "Legg inn mobilnummeret ditt, så ringer Eva, vår KI-sekretær, deg med en gang. Si hva firmaet ditt heter, så svarer hun som om hun var deres egen sekretær. Liker du det du hører, sender hun deg en lenke der du starter 14 dager gratis, eller en lenke for å avtale en prat med Preben." : "Legg inn mobilnummeret ditt, så ringer Petter, vår KI-assistent, deg om et øyeblikk. Han forteller hvordan Orvelo kan svare telefonen for bedriften din, og kan avtale et kort møte med Preben."}</p>
<form id="steg1">
<label for="navn">Navnet ditt</label><input id="navn" type="text" autocomplete="name" maxlength="60">
<label for="firma">Bedrift</label><input id="firma" type="text" value="${f}" maxlength="80">
<label for="nummer">Mobilnummer</label><input id="nummer" type="tel" inputmode="tel" autocomplete="tel" placeholder="912 34 567" required>
<input class="felle" id="nettside" tabindex="-1" autocomplete="off">
<div class="sjekk"><input id="samtykke" type="checkbox" required><label for="samtykke" style="margin:0;font-weight:400">${SAMTYKKETEKST}</label></div>
<button id="knapp1">Send meg en kode</button></form>
<form id="steg2" class="skjult">
<label for="kode">Koden du fikk på SMS</label><input id="kode" type="tel" inputmode="numeric" maxlength="4" autocomplete="one-time-code">
<button id="knapp2" style="margin-top:14px">Ring meg nå</button></form>
<div id="melding" class="melding" role="status"></div>
<p class="liten">Vil du heller booke et møte direkte? <a href="${xmlEsc(bookingUrl)}">Velg en tid her</a>.<br>Nummeret brukes bare til denne ene samtalen.</p>
</div></main>
<script>
const $=id=>document.getElementById(id);let billett="";
function vis(t,k){const m=$("melding");m.textContent=t;m.className="melding "+(k||"");}
function data(){return{navn:$("navn").value,firma:$("firma").value,nummer:$("nummer").value,samtykke:$("samtykke").checked,nettside:$("nettside").value};}
async function post(sti,body){const r=await fetch(sti,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.feil||"Noe gikk galt");return d;}
$("steg1").onsubmit=async e=>{e.preventDefault();$("knapp1").disabled=true;vis("Sender kode …");
 try{const d=await post("/kode",data());billett=d.billett||"";$("steg1").classList.add("skjult");$("steg2").classList.remove("skjult");$("kode").focus();vis(d.test?"Testmodus: koden er 0000.":"Vi har sendt deg en kode på SMS.","ok");}
 catch(err){vis(err.message,"feil");}finally{$("knapp1").disabled=false;}};
$("steg2").onsubmit=async e=>{e.preventDefault();$("knapp2").disabled=true;vis("Ringer deg …");
 try{await post("/ring",{...data(),kode:$("kode").value,billett});vis("Telefonen din ringer om noen sekunder. Ta den!","ok");}
 catch(err){vis(err.message,"feil");$("knapp2").disabled=false;}};
</script></body></html>`;
}
