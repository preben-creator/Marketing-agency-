// Tester telefonlinjen for kunder uten ekte telefon, Grok eller SMS:
//   - Preben legger inn et nummer på /lag (del 4) -> linje:<nummer> i KV, ett nummer kan bare ha én kunde
//   - /telefon/* i orvelo-sekretar krever signatur, og svarer bare når linjen er slått på
//   - en innringing til nummeret blir besvart som kundens egen sekretær (instruksjoner, verktøy, første replikk)
//   - verktøyene (ledige tider, booking) kjøres i orvelo-sekretar, timen havner i kalenderen, firmaet får e-post
//   - etter samtalen logges den til ukesrapporten og kvalitetssjekken, uten innringerens nummer
//   - Orvelos eget demonummer (uten linje) virker som før
//
//   node tools/test-telefonlinje.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const lager = new Map();
const KV = {
  get: async (k, t) => (lager.has(k) ? (t === "json" ? JSON.parse(lager.get(k)) : lager.get(k)) : null),
  put: async (k, v) => { lager.set(k, String(v)); },
  delete: async (k) => { lager.delete(k); },
  list: async ({ prefix = "" } = {}) => ({ keys: [...lager.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
};
const demo = JSON.parse(readFileSync(new URL("./demo-profiler.json", import.meta.url)));
await KV.put("kunde:lia-frisor", JSON.stringify({ ...demo["demo-frisor"], id: "lia-frisor" }));
await KV.put("kunde:annen-kunde", JSON.stringify({ ...demo["demo-rorlegger"], id: "annen-kunde" }));
await KV.put("chat:lia-frisor", JSON.stringify({ varselEpost: "lia@example.com" }));

const felles = { TWILIO_AUTH_TOKEN: "hemmelig", KUNDER: KV };
const sekEnv = { ...felles, XAI_API_KEY: "x", ADMIN_KODE: "admin", VARSEL_EPOST: "preben@example.com" };
const ringEnv = { ...felles, HILSEN_VERN: "av", XAI_API_KEY: "x", TWILIO_ACCOUNT_SID: "AC", TELNYX_API_KEY: "k", TELNYX_CONNECTION_ID: "c",
  TELNYX_FROM: "+4756994025", VARSEL_EPOST: "preben@example.com", STILLE_MS: "60000", LYTTER: "openai", SKYGGE: "av" }; // Gemini-lytteren og skyggen har egne tester
const vent = (ms) => new Promise((r) => setTimeout(r, ms));

// --- etterligninger: WebSocket, Telnyx, xAI, e-post ---
class FakeWs {
  constructor() { this.l = {}; this.ut = []; this.readyState = 1; this.lukket = false; }
  accept() {}
  addEventListener(t, f) { (this.l[t] ||= []).push(f); }
  send(d) { this.ut.push(JSON.parse(d)); }
  close() { if (this.lukket) return; this.lukket = true; this.readyState = 3; for (const f of this.l.close || []) f({}); }
  emit(obj) { for (const f of this.l.message || []) f({ data: this.blob ? new Blob([JSON.stringify(obj)]) : JSON.stringify(obj) }); }
}
let serverWs, xaiWs;
const openaiWs = [], geminiWs = [], elWs = [];
let elFeil = false, elHold = null;
const elSok = [], gemOre = [];
globalThis.WebSocketPair = function () { serverWs = new FakeWs(); return { 0: new FakeWs(), 1: serverWs }; };
const OrigResponse = globalThis.Response;
globalThis.Response = class extends OrigResponse {
  constructor(body, init = {}) { super(body, init.status === 101 ? { ...init, status: 200 } : init); }
};
const kall = [];
globalThis.fetch = async (url, opt = {}) => {
  url = String(url);
  kall.push({ url, body: opt.body });
  if (url.startsWith("https://api.x.ai/v1/realtime")) { xaiWs = new FakeWs(); return { webSocket: xaiWs, status: 101 }; }
  if (url.includes("api.elevenlabs.io/") && url.includes("/stream-input")) {
    if (elFeil) return { status: 400 };
    const w = new FakeWs(); elSok.push(w); return { webSocket: w, status: 101 };
  }
  if (url.includes("ws.geonorge.no/adresser")) {
    const q = new URL(url).searchParams;
    const rad = (navn, nr) => ({ adressenavn: navn, adressetekst: `${navn} ${nr}`, nummer: nr, bokstav: "", postnummer: "5056", poststed: "BERGEN", kommunenavn: "BERGEN" });
    if (q.get("sok")) return new OrigResponse(JSON.stringify({ adresser: [rad("Solheimslien", 12), rad("Solheimsgaten", 3), rad("Sollien", 4)] }));
    if (q.get("adressenavn") === "Solheimslien" && q.get("nummer") === "47") return new OrigResponse(JSON.stringify({ adresser: [rad("Solheimslien", 47)] }));
    return new OrigResponse(JSON.stringify({ adresser: [] }));
  }
  if (url.includes("ssb.no/_/service/mimir/nameSearch")) {
    const q = new URL(url).searchParams.get("name").toUpperCase();
    const tall = { "ØDEGÅRD": 4230, ODEGARD: 11, "ÅSE": 9000, HANSEN: 50000, KARI: 60000, PREBEN: 3000, HILLEREN: 40 }[q];
    return new OrigResponse(JSON.stringify({ response: { docs: tall ? [{ name: q, count: tall, type: "family" }] : [] } }));
  }
  if (url.includes("api.elevenlabs.io/v1/speech-to-text")) {
    const f = opt.body; elSok.push({ stt: f.get("model_id"), fil: f.get("file") });
    return new OrigResponse(JSON.stringify({ text: "Åse Mjeldheim." }));
  }
  if (url.includes("api.elevenlabs.io")) {
    elWs.push(JSON.parse(opt.body).text);
    if (elFeil) return new OrigResponse("feil", { status: 400 });
    if (elHold) await elHold;
    return new OrigResponse(new Uint8Array([1, 2, 3]), { status: 200 });
  }
  if (url.includes("generativelanguage.googleapis.com") && url.includes(":generateContent")) {
    const b = JSON.parse(opt.body); gemOre.push({ prompt: b.contents[0].parts[0].text, lyd: b.contents[0].parts[1].inlineData.data });
    return OrigResponse.json({ candidates: [{ content: { parts: [{ text: "Åse Mjeldheim." }] } }] });
  }
  if (url.includes("generativelanguage.googleapis.com")) { const w = new FakeWs(); geminiWs.push(w); return { webSocket: w, status: 101 }; }
  if (url.startsWith("https://api.openai.com/v1/realtime")) { const w = new FakeWs(); openaiWs.push(w); return { webSocket: w, status: 101 }; }
  if (url.includes("data.brreg.no")) {
    if (url.includes("enheter?navn=")) return OrigResponse.json({ _embedded: { enheter: [{ organisasjonsnummer: "912345678", navn: "FJELL RØR AS", naeringskode1: { beskrivelse: "Rørleggerarbeid" }, forretningsadresse: { poststed: "BERGEN" } }] } });
    if (url.includes("/enheter/912345678")) return OrigResponse.json({ organisasjonsnummer: "912345678", navn: "FJELL RØR AS", hjemmeside: "", epostadresse: "post@gmail.com",
      naeringskode1: { beskrivelse: "Rørleggerarbeid" }, forretningsadresse: { adresse: ["Fjellveien 12"], postnummer: "5019", poststed: "BERGEN", kommune: "BERGEN" } });
    return new OrigResponse("{}", { status: 404 });
  }
  if (url.includes("api.x.ai/v1/chat/completions") && String(opt.body || "").includes("Du lager en profil"))
    return OrigResponse.json({ choices: [{ message: { content: JSON.stringify({ navn: "Fjell Rør AS", kortnavn: "Fjell Rør", bransje: "rørleggerfirma", type: "befaring", tjenester: [["Rør", [["Lekkasje", "pris etter befaring"]]]], apent: {}, usikkert: [] }) } }], usage: {} });
  if (url.includes("api.x.ai/v1/chat/completions") && String(opt.body || "").includes("Kunden ringte, og fikk en SMS"))
    return OrigResponse.json({ choices: [{ message: { content: JSON.stringify({ navn: "Kari Nordmann", adresse: "Solheimslien 47", gjelder: "", annet: "", alt_ok: false }) } }], usage: {} });
  if (url.includes("api.x.ai/v1/chat/completions")) return OrigResponse.json({ choices: [{ message: { role: "assistant", content: '{"tema":"Bestilte dameklipp","kategori":"booking"}' } }], usage: {} });
  if (url.startsWith("https://sveve.no/SMS/SendMessage")) return OrigResponse.json({ response: { msgOkCount: 1, stdSMSCount: 1, ids: [4242] } });
  if (url.includes("raw.githubusercontent.com")) return new OrigResponse("<html></html>");
  if (url.includes("orvelo-sekretar")) throw new Error("Skal gå via service-bindingen, ikke workers.dev");
  return new OrigResponse("{}", { status: 200, headers: { "Content-Type": "application/json" } });
};

const sek = (await import("../worker/sekretar-worker.js")).default;
const ring = (await import("../worker/ringeagent-worker.js")).default;
const ventPaa = [];
const ctx = { waitUntil: (p) => ventPaa.push(p) };
ringEnv.SEKRETAR = { fetch: (req) => sek.fetch(req, sekEnv, ctx) };

let feil = 0;
async function test(navn, f) {
  try { await f(); console.log("OK   " + navn); }
  catch (e) { feil++; console.log("FEIL " + navn + "\n     " + (e && e.message) + (process.env.STACK ? "\n" + e.stack : "")); }
}
async function sekKall(sti, body, hoder = {}) {
  const r = await sek.fetch(new Request("https://sek.example" + sti, { method: "POST", headers: { "Content-Type": "application/json", ...hoder }, body: JSON.stringify(body) }), sekEnv, ctx);
  await Promise.all(ventPaa.splice(0));
  return { status: r.status, d: await r.json().catch(() => ({})) };
}
const admin = (id, tillegg) => sekKall("/tillegg/admin", { kode: "admin", id, ...(tillegg ? { tillegg } : {}) });

// 1. Linjen settes på /lag
await test("Nummeret på /lag lager linje:<nummer> -> kunde", async () => {
  const r = await admin("lia-frisor", { kalender: { pa: true }, telefon: { nummer: "56 99 40 25" } });
  assert.equal(r.status, 200, JSON.stringify(r.d));
  assert.equal(r.d.tillegg.telefon.nummer, "+4756994025");
  assert.equal(await KV.get("linje:+4756994025"), "lia-frisor");
});
await test("Samme nummer kan ikke brukes av en annen kunde", async () => {
  const r = await admin("annen-kunde", { telefon: { nummer: "+4756994025" } });
  assert.equal(r.status, 409);
  assert.equal(await KV.get("linje:+4756994025"), "lia-frisor");
});
await test("Ugyldig nummer blir tomt (linjen av)", async () => {
  const r = await admin("annen-kunde", { telefon: { nummer: "123" } });
  assert.equal(r.d.tillegg.telefon.nummer, "");
});

// 2. /telefon/* krever signatur
await test("/telefon/oppsett uten signatur blir avvist", async () => {
  const r = await sekKall("/telefon/oppsett", { kunde: "lia-frisor" });
  assert.equal(r.status, 401);
});
await test("/telefon/oppsett med feil signatur blir avvist", async () => {
  const r = await sekKall("/telefon/oppsett", { kunde: "lia-frisor" }, { "X-Orvelo-Ts": String(Date.now()), "X-Orvelo-Sig": "0".repeat(64) });
  assert.equal(r.status, 401);
});

// 3. En ekte innringing til linjen, fra Telnyx til ferdig booking
let streamUrl = "";
await test("Innringing til linjen besvares med kundens id i signert strøm", async () => {
  kall.length = 0;
  const h = { data: { event_type: "call.initiated", payload: { direction: "incoming", call_control_id: "v3:abc", from: "+4791234567", to: "+4756994025" } } };
  await ring.fetch(new Request("https://ring.example/telnyx", { method: "POST", body: JSON.stringify(h) }), ringEnv);
  const svar = kall.find((k) => k.url.includes("/actions/answer"));
  assert.ok(svar, "Telnyx skal få answer");
  streamUrl = JSON.parse(svar.body).stream_url;
  assert.match(streamUrl, /kunde=lia-frisor/);
});
await test("Endret kunde-id i strømmen blir avvist", async () => {
  const u = new URL(streamUrl.replace("wss:", "https:"));
  u.searchParams.set("kunde", "annen-kunde");
  xaiWs = null;
  await ring.fetch(new Request(u, { headers: { Upgrade: "websocket" } }), ringEnv);
  await vent(20);
  assert.equal(xaiWs, null, "Grok skal ikke startes");
});

let tlf;
await test("Petter svarer som kundens sekretær (instruksjoner, verktøy, hilsen)", async () => {
  xaiWs = null;
  await ring.fetch(new Request(streamUrl.replace("wss:", "https:"), { headers: { Upgrade: "websocket" } }), ringEnv);
  await vent(50);
  tlf = serverWs;
  assert.ok(xaiWs, "Grok startet");
  const okt = xaiWs.ut.find((m) => m.type === "session.update").session;
  assert.match(okt.instructions, /Lia Frisør/);
  assert.match(okt.instructions, /# Telefon/);
  assert.match(okt.instructions, /nummeret kunden ringer fra\. Les det aldri opp/, "Petter vet at nummeret finnes, men leser det ikke opp");
  assert.doesNotMatch(okt.instructions, /912 34 567/, "nummeret leses ikke opp (modellen leste sifrene feil)");
  assert.doesNotMatch(okt.instructions, /Orvelos demonummer|finn_firma/);
  const navn = okt.tools.map((t) => t.name);
  assert.deepEqual(navn.sort(), ["finn_ledige_tider", "legg_igjen_beskjed", "legg_paa", "send_timeforesporsel", "sjekk_adresse", "sjekk_navn"]);
  assert.ok(okt.tools.every((t) => t.type === "function" && t.parameters), "verktøyene har realtime-formatet");
  const hei = xaiWs.ut.find((m) => m.item?.type === "force_message").item.content[0].text;
  assert.match(hei, /^Lia Frisør, god dag!/);
  assert.match(hei, /digitale assistenten/);
  tlf.emit({ event: "start", start: { call_control_id: "v3:abc" } });
});

const onsdag = (() => { const d = new Date(); do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== 3); return d.toISOString().slice(0, 10); })(); // en onsdag
async function verktoy(navn, args) {
  const for_ = xaiWs.ut.length;
  xaiWs.emit({ type: "response.function_call_arguments.done", name: navn, call_id: "c" + Math.random(), arguments: JSON.stringify(args) });
  for (let i = 0; i < 100 && !xaiWs.ut.slice(for_).some((m) => m.item?.type === "function_call_output"); i++) await vent(10);
  await Promise.all(ventPaa.splice(0));
  return JSON.parse(xaiWs.ut.slice(for_).find((m) => m.item?.type === "function_call_output").item.output);
}
let tid = "";
await test("finn_ledige_tider kjøres i orvelo-sekretar med kundens åpningstider", async () => {
  const r = await verktoy("finn_ledige_tider", { dato: onsdag, behandling: "Dameklipp" });
  assert.ok(Array.isArray(r.ledige) && r.ledige.length, JSON.stringify(r));
  tid = r.ledige[0];
});
await test("send_timeforesporsel booker i kalenderen og varsler firmaet", async () => {
  kall.length = 0;
  const r = await verktoy("send_timeforesporsel", { navn: "Kari", mobil: "91234567", behandling: "Dameklipp", dato: onsdag, klokkeslett: tid });
  assert.equal(r.booket, true, JSON.stringify(r));
  const timer = await KV.get("timer:lia-frisor", "json");
  assert.equal(timer.length, 1);
  assert.equal(timer[0].kilde, "telefon");
  const epost = kall.find((k) => /formsubmit|resend/.test(k.url) && /telefonen/.test(k.body || ""));
  assert.ok(epost, "firmaet får e-post om timen fra telefonen");
});
await test("Time fra telefonen: kunden kan rette navn og adresse på lenken i SMS-en", async () => {
  const timer = await KV.get("timer:lia-frisor", "json");
  const t = timer[0];
  assert.ok(t.k, "timen har egen lenke (kalender på)");
  const side = await (await sek.fetch(new Request("https://sek.example/t/" + t.k), sekEnv, ctx)).text();
  assert.match(side, /<details class="rett" open><summary>Stemmer navn og adresse\?/);
  kall.length = 0;
  const f = new FormData(); f.set("gjor", "rett"); f.set("navn", "Kari Nordmann"); f.set("adresse", "Solheimslien 47");
  const svar = await (await sek.fetch(new Request("https://sek.example/t/" + t.k, { method: "POST", body: f }), sekEnv, ctx)).text();
  await Promise.all(ventPaa.splice(0));
  assert.match(svar, /Takk, rettet/);
  const etter = (await KV.get("timer:lia-frisor", "json"))[0];
  assert.equal(etter.navn, "Kari Nordmann"); assert.equal(etter.adresse, "Solheimslien 47");
  assert.ok(!etter.x, "timen er ikke avbestilt");
  assert.ok(kall.some((k) => /Kunden rettet opplysningene/.test(k.body || "")), "firmaet får beskjed");
});
await test("«innringer» som mobilnummer blir nummeret kunden ringer fra", async () => {
  kall.length = 0;
  const r = await verktoy("legg_igjen_beskjed", { navn: "Kari", mobil: "innringer", beskjed: "Vil ha tilbud på farge" });
  assert.ok(!r.feil, JSON.stringify(r));
  const alt = JSON.stringify(kall) + JSON.stringify([...lager.values()]);
  assert.match(alt, /91234567|912 ?34 ?567/, "beskjeden har innringerens nummer");
  assert.doesNotMatch(alt, /innringer"/, "ordet «innringer» lagres ikke som nummer");
});
await test("Beskjed fra telefonen: kunden får SMS uten lenke, svarer med det riktige, og firma og kunde får oppdatert info", async () => {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Oslo" }).format(new Date()));
  if (h < 8 || h >= 21) { console.log("     (hoppet over: SMS sendes ikke om natten)"); return; }
  Object.assign(sekEnv, { SMS_PA: "ja", TWILIO_ACCOUNT_SID: "AC", TWILIO_FROM: "+4755000000", SMS_TEST_NUMMER: "+4790000000", SMS_SVAR_NR: "+4740000000" });
  const forTillegg = await KV.get("tillegg:lia-frisor", "json");
  await admin("lia-frisor", { ...forTillegg, live: true });
  try {
    kall.length = 0;
    const r = await verktoy("legg_igjen_beskjed", { navn: "Kari Nordman", mobil: "innringer", adresse: "Solheimslia 47", beskjed: "Vil bli ringt opp om farge" });
    await Promise.all(ventPaa.splice(0));
    assert.ok(!r.feil, JSON.stringify(r));
    const sms = kall.find((k) => k.url.includes("api.twilio.com") && /Messages/.test(k.url));
    assert.ok(sms, "SMS sendt");
    const p = new URLSearchParams(String(sms.body));
    assert.equal(p.get("From"), "+4740000000", "sendt fra svarnummeret, så kunden kan svare");
    assert.doesNotMatch(p.get("Body"), /https?:\/\//, "ingen lenke i SMS-en");
    assert.match(p.get("Body"), /Navn: Kari Nordman\. Adresse: Solheimslia 47\. Gjelder: Vil bli ringt opp om farge/);
    assert.match(p.get("Body"), /Svar på denne SMS-en med det riktige/);
    // Kunden svarer på SMS-en (Twilio kaller webhooken).
    const { twilioSignatur } = await import("../worker/sekretar-worker.js");
    const svarInn = async (felt, sig) => {
      const adr = "https://sek.example/twilio/sms";
      const req = new Request(adr, { method: "POST", body: new URLSearchParams(felt),
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": sig || (await twilioSignatur("hemmelig", adr, felt)) } });
      const res = await sek.fetch(req, sekEnv, ctx);
      return { status: res.status, xml: await res.text() };
    };
    const feil = await svarInn({ From: "+4791234567", Body: "Kari Nordmann" }, "feil");
    assert.equal(feil.status, 403, "uten gyldig signatur avvises svaret");
    kall.length = 0;
    const ut = await svarInn({ From: "+4791234567", To: "+4740000000", Body: "Det er Kari Nordmann med to n, og jeg bor i Solheimslien 47" });
    await Promise.all(ventPaa.splice(0));
    assert.equal(ut.status, 200);
    assert.match(ut.xml, /<Message>Takk! Vi har oppdatert: Navn: Kari Nordmann\. Adresse: Solheimslien 47, 5056 Bergen\./, "kunden får oppdatert info: " + ut.xml);
    const rad = (await KV.get("chatinnboks:lia-frisor", "json")).find((x) => x.smsSvar);
    assert.equal(rad.navn, "Kari Nordmann"); assert.equal(rad.adresse, "Solheimslien 47, 5056 Bergen");
    const epost = kall.find((k) => /rettet opplysningene på SMS/.test(k.body || ""));
    assert.ok(epost, "firmaet får e-post med oppdatert info");
    assert.match(epost.body, /Kari Nordmann, Solheimslien 47, 5056 Bergen/);
    const ukjent = await svarInn({ From: "+4798765432", Body: "Hei" });
    assert.equal(ukjent.xml.includes("<Message>"), false, "ukjent avsender får ikke svar");
  } finally {
    for (const k of ["SMS_PA", "TWILIO_FROM", "SMS_TEST_NUMMER", "TWILIO_ACCOUNT_SID", "SMS_SVAR_NR"]) delete sekEnv[k];
    await KV.put("tillegg:lia-frisor", JSON.stringify(forTillegg));
  }
  const { telefonInstruksjoner, kanRetteSms } = await import("../worker/sekretar-worker.js");
  const p = { ...demo["demo-rorlegger"] };
  assert.match(telefonInstruksjoner(p, false, false, "+4791234567", true), /Du får en SMS med det jeg noterte. Er noe feil, svarer du bare på den/);
  assert.match(telefonInstruksjoner(p, false, false, "+4791234567", false), /så sjekker firmaet det når de ringer deg/, "uten SMS lover sekretæren ikke SMS");
  assert.match(telefonInstruksjoner(p, false, false, "+4791234567"), /aldri send_timeforesporsel/);
  assert.equal(kanRetteSms({ SMS_PA: "ja", SMS_SVAR_NR: "+4740000000" }, { live: false }), false, "ikke før kunden er live");
  assert.equal(kanRetteSms({ SMS_PA: "ja" }, { live: true }), false, "ikke uten et nummer som kan ta imot svar");
});
await test("Sveve: rette-SMS-en sendes med svarmulighet, og svaret retter beskjeden", async () => {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Oslo" }).format(new Date()));
  if (h < 8 || h >= 21) { console.log("     (hoppet over: SMS sendes ikke om natten)"); return; }
  Object.assign(sekEnv, { SMS_PA: "ja", SMS_TEST_NUMMER: "+4790000000", SVEVE_USER: "orvelo", SVEVE_PASSWD: "p", SVEVE_SVAR_KODE: "hemmeligkode" });
  const forTillegg = await KV.get("tillegg:lia-frisor", "json");
  await admin("lia-frisor", { ...forTillegg, live: true });
  try {
    kall.length = 0;
    const r = await verktoy("legg_igjen_beskjed", { navn: "Kari Nordman", mobil: "92345678", adresse: "Solheimslia 47", beskjed: "Vil ha tilbud på nytt bad" });
    await Promise.all(ventPaa.splice(0));
    assert.ok(!r.feil, JSON.stringify(r));
    const sms = kall.find((k) => k.url.startsWith("https://sveve.no/SMS/SendMessage"));
    assert.ok(sms, "SMS sendt via Sveve");
    const b = JSON.parse(sms.body);
    assert.equal(b.reply, true, "kunden kan svare"); assert.equal(b.to, "92345678");
    assert.doesNotMatch(b.msg, /https?:\/\//);
    const feil = await sek.fetch(new Request("https://sek.example/sveve/svar?k=feil", { method: "POST", body: new URLSearchParams({ number: "4792345678", msg: "x", id: "4242" }) }), sekEnv, ctx);
    assert.equal(feil.status, 403, "feil kode avvises");
    kall.length = 0;
    const ut = await sek.fetch(new Request("https://sek.example/sveve/svar?k=hemmeligkode", { method: "POST",
      body: new URLSearchParams({ number: "4792345678", msg: "Jeg heter Kari Nordmann og bor i Solheimslien 47", id: "4242" }) }), sekEnv, ctx);
    await Promise.all(ventPaa.splice(0));
    assert.equal(ut.status, 200);
    const kvit = kall.find((k) => k.url.startsWith("https://sveve.no/SMS/SendMessage"));
    assert.ok(kvit, "kunden får kvittering");
    const kb = JSON.parse(kvit.body);
    assert.match(kb.msg, /Vi har oppdatert: Navn: Kari Nordmann\. Adresse: Solheimslien 47, 5056 Bergen/);
    assert.equal(kb.reply_id, 4242, "samme meldingstråd");
    assert.ok(kall.some((k) => /rettet opplysningene på SMS/.test(k.body || "")), "firmaet får e-post");
  } finally {
    for (const k of ["SMS_PA", "SMS_TEST_NUMMER", "SVEVE_USER", "SVEVE_PASSWD", "SVEVE_SVAR_KODE"]) delete sekEnv[k];
    await KV.put("tillegg:lia-frisor", JSON.stringify(forTillegg));
  }
});
await test("Sveve-svar leses både som skjema, JSON og multipart", async () => {
  const { lesSveveKropp } = await import("../worker/sekretar-worker.js");
  const u = "https://sek.example/sveve/svar";
  assert.deepEqual(await lesSveveKropp(new Request(u, { method: "POST", body: new URLSearchParams({ msg: "Hei", number: "4791", id: "7" }) })), { msg: "Hei", number: "4791", id: "7" });
  assert.deepEqual(await lesSveveKropp(new Request(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ msg: "Hei", number: "4791", id: 7 }) })), { msg: "Hei", number: "4791", id: 7 });
  const fd = new FormData(); fd.set("msg", "Hei"); fd.set("number", "4791");
  assert.deepEqual(await lesSveveKropp(new Request(u, { method: "POST", body: fd })), { msg: "Hei", number: "4791" });
  assert.deepEqual(await lesSveveKropp(new Request(u + "?msg=Hei")), {});
});
await test("Hørt nummer som ligner innringerens nummer, blir innringerens nummer; et helt annet nummer beholdes", async () => {
  const { rettMobil } = await import("../worker/sekretar-worker.js");
  assert.equal(rettMobil("94814167", "+4794821763"), "+4794821763");
  assert.equal(rettMobil("948 28 653", "+4794827653"), "+4794827653");
  assert.equal(rettMobil("41234567", "+4794827653"), "41234567");
  assert.equal(rettMobil("innringer", "+4794827653"), "+4794827653");
});
await test("sjekk_adresse finner den nærmeste ekte adressen i Kartverkets register", async () => {
  const r = await verktoy("sjekk_adresse", { adresse: "Solheimstien 47, Løvstakken" });
  assert.equal(r.beste, "Solheimslien 47, 5056 Bergen", JSON.stringify(r));
  assert.match(r.info, /stemmer det/);
});
await test("sjekk_navn finner æ, ø og å som lyttingen mistet (SSBs navnestatistikk)", async () => {
  const r = await verktoy("sjekk_navn", { navn: "Ase Odegard" });
  assert.equal(r.navn, "Åse Ødegård", JSON.stringify(r));
  assert.ok(r.endret);
  assert.match(r.info, /med Å og Ø, stemmer det/);
  const v = await verktoy("sjekk_navn", { navn: "Kari Hansen" });
  assert.equal(v.navn, "Kari Hansen");
  assert.ok(!v.endret);
  assert.ok(!v.ukjent && /ser riktig ut/.test(v.info));
  // Et ord ingen heter (ElevenLabs-test 16.12: «Trøbbel» godkjent som navn): be kunden si og stave navnet.
  const { sjekkNavn } = await import("../worker/sekretar-worker.js");
  const t = await sjekkNavn({ KUNDER: KV }, "Trøbbel");
  assert.deepEqual(t.ukjent, ["Trøbbel"], JSON.stringify(t));
  assert.match(t.info, /hørt feil.*stave/);
  const p = await sjekkNavn({ KUNDER: KV }, "Preben Hilleren");
  assert.ok(!p.ukjent, JSON.stringify(p));
  // Stavet H-I-L-L-E-R-E-N hørt som «Hillered» (EL-test 16.12): foreslå navnet som låter likt og finnes.
  const h = await sjekkNavn({ KUNDER: KV }, "Preben Hillered");
  assert.equal(h.forslag, "Preben Hilleren", JSON.stringify(h));
  assert.match(h.info, /Preben Hilleren, stemmer det/);
  const { lydlikeNavn } = await import("../worker/sekretar-worker.js");
  assert.ok(lydlikeNavn("hillered").includes("hilleren"));
  assert.ok(lydlikeNavn("morgtal").includes("morgetal"));
  const { navneVarianter } = await import("../worker/sekretar-worker.js");
  assert.ok(navneVarianter("odegard", 2, 16).includes("ødegård"));
  assert.ok(navneVarianter("aasen", 2, 16).includes("åsen"));
  assert.ok(navneVarianter("Ødegard", 1).includes("ødegård"));
  assert.deepEqual(navneVarianter("Hansen-2"), []);
});
await test("Ukjent verktøy kjøres ikke", async () => {
  const r = await verktoy("finn_firma", { navn: "Annen kunde" });
  assert.ok(r.feil);
});
await test("Etter samtalen: logg til ukesrapport og kvalitetssjekk, uten nummeret", async () => {
  xaiWs.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Hei, jeg vil bestille dameklipp. Nummeret er 912 34 567." });
  xaiWs.emit({ type: "response.output_audio_transcript.done", transcript: "Timen er booket." });
  tlf.emit({ event: "stop" });
  for (let i = 0; i < 100 && ![...lager.keys()].some((k) => k.startsWith("spor:")); i++) { await vent(10); await Promise.all(ventPaa.splice(0)); }
  // (SMS-er logges også, for eksempel rettelenken etter en beskjed; her teller bare selve samtalen.)
  const logg = [...lager.entries()].filter(([k]) => k.startsWith("logg:lia-frisor:")).map(([, v]) => JSON.parse(v)).filter((x) => x.kanal !== "sms");
  assert.equal(logg.length, 1);
  assert.equal(logg[0].kanal, "telefon");
  assert.equal(logg[0].bookinger.length, 1);
  const spor = [...lager.entries()].filter(([k]) => k.startsWith("spor:")).map(([, v]) => v);
  assert.equal(spor.length, 1);
  assert.doesNotMatch(spor[0], /912 34 567/);
  assert.match(spor[0], /"kanal":"telefon"/);
  assert.ok(!kall.some((k) => /formsubmit/.test(k.url) && /Innringing/.test(k.body || "")), "Preben får ikke utskriften på e-post");
});

// 3b. Samme linje på et Twilio-nummer: webhooken må være signert av Twilio, og strømmen gjelder bare den samtalen
const { twilioSignaturOk } = await import("../worker/ringeagent-worker.js");
async function twilioSig(adresse, felt) {
  let data = adresse;
  for (const k of Object.keys(felt).sort()) data += k + felt[k];
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("hemmelig"), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)))));
}
async function twilioInn(felt, sig) {
  const adresse = "https://ring.example/twilio/innring";
  const r = await ring.fetch(new Request(adresse, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": sig ?? await twilioSig(adresse, felt) }, body: new URLSearchParams(felt) }), ringEnv);
  return { status: r.status, xml: await r.text() };
}
const tParam = (xml) => Object.fromEntries([...xml.matchAll(/<Parameter name="([^"]+)" value="([^"]*)"\/>/g)].map((m) => [m[1], m[2]]));
await test("Twilio: signaturen regnes ut som Twilio gjør (kjent eksempel)", async () => {
  // Eksempelet fra Twilios dokumentasjon om webhook-sikkerhet.
  const ok = await twilioSignaturOk({ TWILIO_AUTH_TOKEN: "12345" }, "https://mycompany.com/myapp.php?foo=1&bar=2",
    { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" }, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
  assert.equal(ok, true);
});
await test("Twilio: innringing uten gyldig signatur blir avvist", async () => {
  const r = await twilioInn({ CallSid: "CA1", From: "+4791234567", To: "+4756994025" }, "feil");
  assert.equal(r.status, 403);
});
let tStrom;
await test("Twilio: innringing til linjen kobles til strømmen med kundens id", async () => {
  const r = await twilioInn({ CallSid: "CAinn1", From: "+4791234567", To: "+4756994025" });
  assert.equal(r.status, 200);
  assert.match(r.xml, /<Connect><Stream url="wss:\/\/ring\.example\/media">/);
  tStrom = tParam(r.xml);
  assert.equal(tStrom.kunde, "lia-frisor");
  assert.equal(tStrom.modus, "inn");
});
await test("Twilio: strømmen for en annen samtale blir avvist", async () => {
  xaiWs = null;
  await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
  serverWs.emit({ event: "start", start: { callSid: "CAannen", streamSid: "MZ1", customParameters: tStrom } });
  await vent(30);
  assert.equal(xaiWs, null, "Petter skal ikke startes");
});
await test("Twilio: endret kunde-id blir avvist", async () => {
  xaiWs = null;
  await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
  serverWs.emit({ event: "start", start: { callSid: "CAinn1", streamSid: "MZ1", customParameters: { ...tStrom, kunde: "annen-kunde" } } });
  await vent(30);
  assert.equal(xaiWs, null, "Petter skal ikke startes");
});
await test("Twilio: Petter svarer som kundens sekretær og sender lyd med streamSid", async () => {
  xaiWs = null;
  await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
  const ws = serverWs;
  ws.emit({ event: "start", start: { callSid: "CAinn1", streamSid: "MZ1", customParameters: tStrom } });
  await vent(50);
  assert.ok(xaiWs, "Petter startet");
  const okt = xaiWs.ut.find((m) => m.type === "session.update").session;
  assert.match(okt.instructions, /Lia Frisør/);
  assert.match(xaiWs.ut.find((m) => m.item?.type === "force_message").item.content[0].text, /^Lia Frisør, god dag!/);
  xaiWs.emit({ type: "response.output_audio.delta", delta: "AAAA" });
  await vent(10);
  assert.ok(ws.ut.some((m) => m.event === "media" && m.streamSid === "MZ1"), "lyden går til Twilio-strømmen");
  ws.close();
});
await test("Twilio: Orvelos eget nummer (uten linje) svarer som demonummer", async () => {
  const r = await twilioInn({ CallSid: "CAdemo", From: "+4798765432", To: "+4755608323" });
  const p = tParam(r.xml);
  assert.equal(p.kunde, undefined);
  xaiWs = null;
  await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
  serverWs.emit({ event: "start", start: { callSid: "CAdemo", streamSid: "MZ2", customParameters: p } });
  await vent(30);
  const okt = xaiWs.ut.find((m) => m.type === "session.update").session;
  assert.match(okt.instructions, /Orvelos demonummer/);
  serverWs.close();
});
await test("Twilio: INNRING=av avviser samtalen", async () => {
  ringEnv.INNRING = "av";
  const r = await twilioInn({ CallSid: "CAav", From: "+4791111111", To: "+4756994025" });
  delete ringEnv.INNRING;
  assert.match(r.xml, /<Reject/);
});

await test("Twilio: uten Grok-nøkkel (slettet 7.12) svarer telefonen likevel når Gemini er satt opp", async () => {
  const x = ringEnv.XAI_API_KEY; delete ringEnv.XAI_API_KEY; ringEnv.GEMINI_API_KEY = "g";
  try {
    const r = await twilioInn({ CallSid: "CAgem", From: "+4791111199", To: "+4756994025" });
    assert.doesNotMatch(r.xml, /<Reject/, r.xml);
    assert.match(r.xml, /<Stream/);
  } finally { ringEnv.XAI_API_KEY = x; delete ringEnv.GEMINI_API_KEY; }
});

// 3c. Demonummeret med OpenAI: Petter spør om mannlig eller kvinnelig sekretær, og Eva tar over ved «kvinnelig»
await test("Demo (OpenAI): Petter spør først om mannlig eller kvinnelig KI-sekretær", async () => {
  ringEnv.OPENAI_API_KEY = "o";
  try {
    const r = await twilioInn({ CallSid: "CAeva", From: "+4798765432", To: "+4755608323" });
    openaiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAeva", streamSid: "MZ3", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = openaiWs[0];
    const okt = petter.ut.find((m) => m.type === "session.update").session;
    assert.equal(okt.audio.output.voice, "cedar");
    assert.ok(okt.tools.some((t) => t.name === "bytt_stemme"));
    assert.match(petter.ut.find((m) => m.type === "response.create").response.instructions, /Du har kommet til Petter.*mannlig eller kvinnelig sekretær/);
    // Innringeren sier «kvinnelig»: Petter bruker bytt_stemme, og en ny økt med stemmen marin hilser som Eva.
    petter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Kvinnelig, takk." });
    petter.emit({ type: "response.function_call_arguments.done", name: "bytt_stemme", call_id: "c1", arguments: '{"stemme":"kvinne"}' });
    await vent(30);
    assert.equal(openaiWs.length, 2, "ny økt for Eva");
    const eva = openaiWs[1];
    const evaOkt = eva.ut.find((m) => m.type === "session.update").session;
    assert.equal(evaOkt.audio.output.voice, "marin");
    assert.match(evaOkt.instructions, /Du er Eva/);
    assert.match(evaOkt.instructions, /Kunde: Kvinnelig, takk/);
    assert.match(eva.ut.find((m) => m.type === "response.create").response.instructions, /Det er Eva her/);
    assert.ok(petter.lukket, "Petters økt lukkes");
    assert.ok(!tlf.lukket, "telefonsamtalen fortsetter");
    assert.ok(!petter.ut.some((m) => m.item?.type === "function_call_output"), "ingen svar til den gamle økten");
    // Lyd fra Eva går til telefonen, og lyd fra kunden går til Eva.
    eva.emit({ type: "response.output_audio.delta", delta: "BBBB" });
    tlf.emit({ event: "media", media: { payload: "CCCC" } });
    await vent(10);
    assert.ok(tlf.ut.some((m) => m.event === "media" && m.media.payload === "BBBB"));
    assert.ok(eva.ut.some((m) => m.type === "input_audio_buffer.append" && m.audio === "CCCC"));
    tlf.close();
  } finally { delete ringEnv.OPENAI_API_KEY; }
});
await test("Kundens egen linje (OpenAI) spør ikke om stemme", async () => {
  ringEnv.OPENAI_API_KEY = "o";
  try {
    openaiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    serverWs.emit({ event: "start", start: { callSid: "CAinn1", streamSid: "MZ4", customParameters: tStrom } });
    await vent(50);
    const okt = openaiWs[0].ut.find((m) => m.type === "session.update").session;
    assert.ok(!okt.tools.some((t) => t.name === "bytt_stemme"));
    assert.doesNotMatch(okt.instructions, /mannlig eller kvinnelig/);
    serverWs.close();
  } finally { delete ringEnv.OPENAI_API_KEY; }
});

await test("Gemini-kvoten brukt opp før første replikk: OpenAI tar over samtalen i stedet for stillhet", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o";
  try {
    const r = await twilioInn({ CallSid: "CAres", From: "+4798765401", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; kall.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAres", streamSid: "MZr", customParameters: tParam(r.xml) } });
    await vent(30);
    const g = geminiWs[0];
    assert.ok(g, "Gemini først");
    for (const f of g.l.close || []) f({ code: 1011, reason: "You exceeded your current quota" });
    await vent(30);
    const ai = kall.filter((k) => k.url.startsWith("https://api.openai.com/v1/realtime?model="));
    assert.equal(ai.length, 1, "kobler til OpenAI-stemmen");
    const okt = openaiWs[openaiWs.length - 1];
    assert.ok(okt.ut.some((m) => m.type === "session.update"), "OpenAI-økten settes opp");
    assert.ok(okt.ut.some((m) => m.type === "response.create" && /God dag/.test(m.response.instructions)), "hilsenen sies av OpenAI");
    assert.ok(!tlf.lukket, "telefonen er ikke lagt på");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; }
});
await test("Demo (Gemini): Petter er Puck, sier «god dag», og Eva (Leda) tar over i en ny økt", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.GEMINI_STEMME = "Aoede"; // gammel verdi fra Ada-tiden skal ikke gjøre Petter til kvinne
  try {
    const r = await twilioInn({ CallSid: "CAgem", From: "+4798765400", To: "+4755608323" });
    geminiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAgem", streamSid: "MZ6", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    petter.blob = true; // Cloudflare gir Gemini-svarene som Blob (binære rammer)
    const oppsett = petter.ut[0].setup;
    assert.equal(oppsett.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Puck");
    assert.ok(oppsett.tools[0].functionDeclarations.some((f) => f.name === "bytt_stemme"));
    assert.match(oppsett.systemInstruction.parts[0].text, /Hils med «God dag!»/);
    assert.match(oppsett.systemInstruction.parts[0].text, /Murer: baderom.*fasadeoppussing/, "fagkunnskap for murer");
    assert.match(oppsett.systemInstruction.parts[0].text, /firmaet med nøyaktig det navnet de bekreftet/);
    assert.match(oppsett.systemInstruction.parts[0].text, /ringer fra \(987 65 400\)\. Les det aldri opp.*bruk dette nummeret/, "tilbyr nummeret de ringer fra");
    assert.match(oppsett.systemInstruction.parts[0].text, /«okei»/);
    assert.match(oppsett.systemInstruction.parts[0].text, /Ros aldri en opplysning/);
    assert.match(oppsett.systemInstruction.parts[0].text, /uttales «Orvello»/);
    assert.match(oppsett.systemInstruction.parts[0].text, /Takk, da retter jeg det.*aldri den gamle/, "retter opplysninger kunden korrigerer");
    petter.emit({ setupComplete: {} });
    await vent(10);
    assert.match(petter.ut[1].clientContent.turns[0].parts[0].text, /God dag! Du har kommet til Petter, den digitale sekretæren til Orvello.*mannlig eller kvinnelig/);
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.alloc(4800).toString("base64") } }] } } });
    await vent(10);
    assert.ok(tlf.ut.some((m) => m.event === "media" && m.streamSid === "MZ6"), "lyden fra Gemini (Blob) når telefonen");
    petter.emit({ serverContent: { inputTranscription: { text: "Kvinnelig." } } });
    petter.emit({ serverContent: { turnComplete: true } });
    petter.emit({ toolCall: { functionCalls: [{ id: "g1", name: "bytt_stemme", args: { stemme: "kvinne" } }] } });
    await vent(30);
    assert.equal(geminiWs.length, 2, "ny økt for Eva");
    const eva = geminiWs[1];
    eva.blob = true;
    assert.equal(eva.ut[0].setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Leda");
    assert.match(eva.ut[0].setup.systemInstruction.parts[0].text, /Du er Eva/);
    assert.match(eva.ut[0].setup.systemInstruction.parts[0].text, /Kunde: Kvinnelig/);
    assert.ok(petter.lukket && !tlf.lukket);
    assert.ok(!petter.ut.some((m) => m.toolResponse), "ingen svar til den gamle økten");
    tlf.emit({ event: "media", media: { payload: "//8=" } }); // venter til Eva er klar
    eva.emit({ setupComplete: {} });
    await vent(10);
    assert.match(eva.ut[1].clientContent.turns[0].parts[0].text, /Det er Eva her/);
    assert.ok(eva.ut.some((m) => m.realtimeInput), "lyden fra kunden går til Eva");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.GEMINI_STEMME; }
});
await test("Demo (Gemini): «går for den kvinnelige» bytter til Eva selv om modellen ikke bruker verktøyet", async () => {
  ringEnv.GEMINI_API_KEY = "g";
  try {
    const r = await twilioInn({ CallSid: "CAgem3", From: "+4798765402", To: "+4755608323" });
    geminiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAgem3", streamSid: "MZ8", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    petter.emit({ serverContent: { inputTranscription: { text: "Jeg går for den kvinnelige." } } });
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.alloc(480).toString("base64") } }] } } });
    await vent(30);
    assert.equal(geminiWs.length, 2, "ny økt for Eva");
    assert.match(geminiWs[1].ut[0].setup.systemInstruction.parts[0].text, /Du er Eva/);
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; }
});
await test("Demo (Gemini): feil teksting stopper ikke byttet når modellen ber om Eva", async () => {
  ringEnv.GEMINI_API_KEY = "g";
  try {
    const r = await twilioInn({ CallSid: "CAgem4", From: "+4798765403", To: "+4755608323" });
    geminiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAgem4", streamSid: "MZ9", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    petter.emit({ serverContent: { inputTranscription: { text: "Nördliche Stille." } } });
    petter.emit({ toolCall: { functionCalls: [{ id: "g4", name: "bytt_stemme", args: { stemme: "kvinne" } }] } });
    await vent(30);
    assert.equal(geminiWs.length, 2, "byttet til Eva");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; }
});
await test("Demo (Gemini): «du passer fint» bytter ikke til Eva", async () => {
  ringEnv.GEMINI_API_KEY = "g";
  try {
    const r = await twilioInn({ CallSid: "CAgem2", From: "+4798765401", To: "+4755608323" });
    geminiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAgem2", streamSid: "MZ7", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    assert.match(petter.ut[0].setup.systemInstruction.parts[0].text, /Bare hvis de tydelig sier kvinnelig/);
    assert.match(petter.ut[0].setup.systemInstruction.parts[0].text, /stemmer det\?/);
    petter.emit({ setupComplete: {} });
    await vent(10);
    petter.emit({ serverContent: { inputTranscription: { text: "Du passer fint, du." } } });
    petter.emit({ toolCall: { functionCalls: [{ id: "g2", name: "bytt_stemme", args: { stemme: "kvinne" } }] } });
    await vent(30);
    assert.equal(geminiWs.length, 1, "ingen ny økt");
    const svar = petter.ut.find((m) => m.toolResponse);
    assert.ok(svar && svar.toolResponse.functionResponses[0].response.ok === false, "byttet avvises");
    assert.match(svar.toolResponse.functionResponses[0].response.info, /Ikke bytt/);
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; }
});
await test("Demo (Gemini): blir Petter stille etter et verktøysvar, dyttes han i gang", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.DYTT_MS = "100";
  try {
    const r = await twilioInn({ CallSid: "CAgem3", From: "+4798765402", To: "+4755608323" });
    geminiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAgem3", streamSid: "MZ8", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    petter.emit({ toolCall: { functionCalls: [{ id: "g3", name: "noter_for_preben", args: { sammendrag: "test" } }] } });
    await vent(2600);
    const dytt = petter.ut.filter((m) => m.clientContent && /venter på svar/.test(m.clientContent.turns[0].parts[0].text));
    assert.equal(dytt.length, 1, "én dytt");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.DYTT_MS; }
});
await test("Kundens linje med kvinnestemme (Gemini) får Leda, og GEMINI_EVA_STEMME kan overstyre", async () => {
  ringEnv.GEMINI_API_KEY = "g";
  try {
    const { geminiStemme } = await import("../worker/ringeagent-worker.js");
    assert.equal(geminiStemme({}, { oppsett: { stemme: "marin" } }), "Leda");
    assert.equal(geminiStemme({ GEMINI_EVA_STEMME: "Kore" }, { oppsett: { stemme: "marin" } }), "Kore");
    assert.equal(geminiStemme({ GEMINI_EVA_STEMME: "Kore" }, { agent: "Eva" }), "Kore");
    assert.equal(geminiStemme({}, { oppsett: { stemme: "cedar" } }), "Puck");
    assert.equal(geminiStemme({ GEMINI_STEMME: "Aoede" }, {}), "Puck");
  } finally { delete ringEnv.GEMINI_API_KEY; }
});

// 3d. Demonummeret: ukjent firma slås opp i Brønnøysund, og Petter lager sekretæren under samtalen
await test("Demo: ukjent firma gir treff fra Brønnøysund, og lag_demo lager sekretæren", async () => {
  const r = await twilioInn({ CallSid: "CAbrreg", From: "+4798700000", To: "+4755608323" });
  xaiWs = null;
  await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
  const tlf = serverWs;
  tlf.emit({ event: "start", start: { callSid: "CAbrreg", streamSid: "MZ5", customParameters: tParam(r.xml) } });
  await vent(30);
  const ai = xaiWs;
  assert.ok(ai.ut.find((m) => m.type === "session.update").session.tools.some((t) => t.name === "lag_demo"));
  const svar = async (navn, args, id) => {
    ai.emit({ type: "response.function_call_arguments.done", name: navn, call_id: id, arguments: JSON.stringify(args) });
    for (let i = 0; i < 50 && !ai.ut.some((m) => m.item?.call_id === id); i++) await vent(20);
    return JSON.parse(ai.ut.find((m) => m.item?.call_id === id).item.output);
  };
  const f = await svar("finn_firma", { navn: "Fjell Rør" }, "f1");
  assert.equal(f.funnet, false);
  assert.equal(f.brreg[0].orgnr, "912345678");
  assert.equal(f.brreg[0].sted, "Bergen");
  const feilNr = await svar("lag_demo", { orgnr: "999999999" }, "f2");
  assert.equal(feilNr.ok, false, "bare org.nr fra treffene");
  const laget = await svar("lag_demo", { orgnr: "912 345 678" }, "f3");
  assert.equal(laget.funnet, true);
  assert.match(laget.instruksjoner, /Fjell Rør/);
  assert.ok(ai.ut.some((m) => m.type === "session.update" && /sekretæren til Fjell Rør/.test(m.session.instructions || "")));
  const id = [...lager.keys()].find((k) => k.startsWith("kunde:p-fjell-ror-"));
  assert.ok(id, "prøve-sekretæren er lagret");
  assert.equal(JSON.parse(lager.get(id)).provDemo.kilde, "telefon");
  tlf.close();
});

// 4. Linjen slås av
await test("Tomt nummer slår av linjen og fjerner linje:<nummer>", async () => {
  const r = await admin("lia-frisor", { kalender: { pa: true }, telefon: { nummer: "" } });
  assert.equal(r.d.tillegg.telefon.nummer, "");
  assert.equal(await KV.get("linje:+4756994025"), null);
});
await test("Uten linje er nummeret Orvelos demonummer som før", async () => {
  kall.length = 0;
  const h = { data: { event_type: "call.initiated", payload: { direction: "incoming", call_control_id: "v3:def", from: "+4798765432", to: "+4756994025" } } };
  await ring.fetch(new Request("https://ring.example/telnyx", { method: "POST", body: JSON.stringify(h) }), ringEnv);
  const u = JSON.parse(kall.find((k) => k.url.includes("/actions/answer")).body).stream_url;
  assert.doesNotMatch(u, /kunde=/);
  xaiWs = null;
  await ring.fetch(new Request(u.replace("wss:", "https:"), { headers: { Upgrade: "websocket" } }), ringEnv);
  await vent(30);
  const okt = xaiWs.ut.find((m) => m.type === "session.update").session;
  assert.match(okt.instructions, /Orvelos demonummer/);
  assert.ok(okt.tools.some((t) => t.name === "finn_firma"));
  serverWs.close();
});
await test("Demo (Gemini): «nei» stopper Petter med en gang, adressen gjentas, og han spør om noe annet før han legger på", async () => {
  ringEnv.GEMINI_API_KEY = "g";
  try {
    const r = await twilioInn({ CallSid: "CAnei", From: "+4798765401", To: "+4755608323" });
    geminiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAnei", streamSid: "MZ9", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    const tekst = petter.ut[0].setup.systemInstruction.parts[0].text;
    assert.match(tekst, /gjenta hele adressen/, "gjentar adressen");
    assert.match(tekst, /én ting om gangen.*Først navnet\. Så adressen.*nummeret de ringer fra/, "navn, så adresse, så bekreft nummeret");
    assert.match(tekst, /Er det noe annet jeg kan hjelpe deg med\?/, "spør om noe annet");
    assert.match(tekst, /«nei», «vent», «stopp».*stopp med en gang/, "stopper når kunden sier nei");
    petter.emit({ setupComplete: {} });
    await vent(10);
    // Gemini lager hele svaret (3 s lyd) på en gang og er ferdig før det er spilt av.
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.alloc(144000).toString("base64") } }] } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    assert.ok(!tlf.ut.some((m) => m.event === "clear"), "stille linje stopper ikke Petter");
    // Kunden sier «nei» (tydelig lyd i 200 ms) mens lyden fortsatt spilles.
    const hoyt = Buffer.alloc(160, 0x10).toString("base64");
    for (let i = 0; i < 10; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: hoyt } });
    await vent(10);
    assert.ok(tlf.ut.some((m) => m.event === "clear" && m.streamSid === "MZ9"), "lyden stoppes lokalt");
    // Legger ikke på før han har spurt om det er noe annet.
    petter.emit({ toolCall: { functionCalls: [{ id: "l1", name: "legg_paa", args: {} }] } });
    await vent(10);
    const svar1 = petter.ut.find((m) => m.toolResponse)?.toolResponse.functionResponses[0].response;
    assert.equal(svar1.ok, false, "første legg_paa uten spørsmål blir stoppet");
    assert.match(svar1.info, /noe annet/);
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; }
});
await test("Demo (Gemini) med norsk lytting: OpenAI skriver ned talen, Gemini får teksten og svarer", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o";
  try {
    const r = await twilioInn({ CallSid: "CAlytt", From: "+4798765402", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; kall.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAlytt", streamSid: "MZL", customParameters: tParam(r.xml) } });
    await vent(30);
    assert.ok(kall.some((k) => k.url.includes("api.openai.com/v1/realtime?intent=transcription")), "kobler til lytteren");
    const lytter = openaiWs[0];
    const okt = lytter.ut[0].session;
    assert.equal(okt.type, "transcription");
    assert.equal(okt.audio.input.transcription.language, "no");
    const petterOppsett = () => geminiWs[0].ut[0].setup;
    assert.equal(petterOppsett().generationConfig.speechConfig.languageCode, "nb-NO", "stemmen låses til norsk");
    assert.equal(okt.audio.input.format.type, "audio/pcmu");
    const petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    tlf.emit({ event: "media", media: { track: "inbound", payload: "//8=" } });
    await vent(5);
    assert.ok(lytter.ut.some((m) => m.type === "input_audio_buffer.append" && m.audio === "//8="), "lyden går til lytteren");
    assert.ok(!petter.ut.some((m) => m.realtimeInput), "Gemini får ikke lyden");
    // Petter snakker, og innringeren begynner å snakke: lyden stoppes.
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.alloc(96000).toString("base64") } }] } } });
    petter.emit({ serverContent: { outputTranscription: { text: "God dag! Vil du ha en mannlig eller kvinnelig sekretær?" } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    // Et kort «ja» mens Petter snakker kutter ham ikke (Preben 3.12: «ja flott» kuttet adressespørsmålet).
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "input_audio_buffer.speech_stopped" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Ja." });
    await vent(10);
    assert.ok(!tlf.ut.some((m) => m.event === "clear" && m.streamSid === "MZL"), "«ja» stopper ikke Petter");
    assert.ok(!petter.ut.some((m) => m.clientContent && /^Ja\.$/.test(m.clientContent.turns[0].parts[0].text)), "«ja» sendes ikke til Gemini mens han snakker");
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Mannlig er fint. Jeg ringer fra Rørlegger Jensen." });
    await vent(10);
    assert.ok(tlf.ut.some((m) => m.event === "clear" && m.streamSid === "MZL"), "stopper Petter når innringeren sier noe ekte");
    assert.ok(petter.ut.some((m) => m.clientContent && m.clientContent.turns[0].parts[0].text.startsWith("(Kunden snakket mens du snakket")), "Gemini får vite at kunden ikke hørte slutten");
    const tekst = petter.ut.filter((m) => m.clientContent).map((m) => m.clientContent.turns[0].parts[0].text);
    assert.ok(tekst.some((x) => x.endsWith("Mannlig er fint. Jeg ringer fra Rørlegger Jensen.")), "Gemini får teksten");
    assert.equal(geminiWs.length, 1, "bytter ikke til Eva");
    // Teksting feilet for én replikk: Petter ber dem si det igjen i stedet for å bli stille.
    lytter.emit({ type: "conversation.item.input_audio_transcription.failed", error: { message: "x" } });
    await vent(10);
    assert.ok(petter.ut.some((m) => m.clientContent && /hørte ikke hva innringeren sa/.test(m.clientContent.turns[0].parts[0].text)), "ber dem si det igjen");
    // Lytteren faller ut midt i samtalen: ny lytter, og lyden går dit (før ble Petter døv).
    lytter.close();
    await vent(30);
    assert.equal(openaiWs.length, 2, "kobler til lytteren på nytt");
    tlf.emit({ event: "media", media: { track: "inbound", payload: "AAA=" } });
    await vent(5);
    assert.ok(openaiWs[1].ut.some((m) => m.type === "input_audio_buffer.append" && m.audio === "AAA="), "lyden går til den nye lytteren");
    tlf.close();
    assert.ok(openaiWs[1].lukket, "lytteren lukkes når samtalen er slutt");
    assert.equal(openaiWs.length, 2, "kobler ikke til på nytt etter at samtalen er slutt");
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; }
});

await test("Uferdig setning («Ja gjerne, vi»): Petter venter og får hele replikken samlet (Preben 15.12: lar meg ikke snakke ferdig)", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.UFERDIG_MS = "60";
  try {
    const r = await twilioInn({ CallSid: "CAuf", From: "+4798765405", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; kall.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAuf", streamSid: "MZU", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0], lytter = openaiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    const tekster = () => petter.ut.filter((m) => m.clientContent).map((m) => m.clientContent.turns[0].parts[0].text);
    const før = tekster().length;
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "input_audio_buffer.speech_stopped" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Ja gjerne, vi" });
    await vent(20);
    assert.equal(tekster().length, før, "venter på resten av setningen");
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "input_audio_buffer.speech_stopped" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "tar onsdag." });
    await vent(20);
    const nye = tekster().slice(før);
    assert.equal(nye.length, 1, "én samlet replikk: " + JSON.stringify(nye));
    assert.ok(nye[0].endsWith("Ja gjerne, vi tar onsdag."), nye[0]);
    // Bare «Jeg heter» og så stillhet: slippes etter ventetiden, så Petter ikke blir stum.
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Jeg heter" });
    await vent(150);
    assert.ok(tekster().some((x) => x.endsWith("Jeg heter")), "uferdig replikk slippes etter ventetiden");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.UFERDIG_MS; }
});

await test("Skyggetest: OpenAI hører og styrer, Gemini Transcribe Live lytter ved siden av, begge på e-post etterpå", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; delete ringEnv.SKYGGE;
  try {
    const r = await twilioInn({ CallSid: "CAsk", From: "+4798765404", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; kall.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAsk", streamSid: "MZS", customParameters: tParam(r.xml) } });
    await vent(40);
    const erSkygge = (w) => w.ut[0] && w.ut[0].setup && /transcribe/.test(w.ut[0].setup.model);
    const skygge = geminiWs.find(erSkygge), petter = geminiWs.find((w) => !erSkygge(w)), lytter = openaiWs[0];
    assert.ok(skygge, "skyggen kobles til");
    assert.ok(lytter, "OpenAI-lytteren styrer");
    assert.equal(skygge.ut[0].setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 700, "lengre pause i skyggen");
    assert.ok(!skygge.ut[0].setup.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity, "vanlig følsomhet");
    petter.emit({ setupComplete: {} }); skygge.emit({ setupComplete: {} });
    for (let i = 0; i < 5; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: "//8=" } });
    await vent(10);
    assert.ok(lytter.ut.some((m) => m.type === "input_audio_buffer.append"), "OpenAI får lyden");
    assert.ok(skygge.ut.some((m) => m.realtimeInput), "skyggen får lyden");
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Jeg heter Kebab." });
    skygge.emit({ serverContent: { inputTranscription: { text: "Jeg heter" } } });
    skygge.emit({ serverContent: { inputTranscription: { text: "Preben." } } });
    await vent(20);
    const tekst = petter.ut.filter((m) => m.clientContent).map((m) => m.clientContent.turns[0].parts[0].text);
    assert.ok(tekst.some((x) => x.endsWith("Jeg heter Kebab.")), "Petter får den gamle hørselens tekst");
    assert.ok(!tekst.some((x) => /Preben/.test(x)), "skyggen påvirker ikke samtalen");
    tlf.close();
    await vent(50);
    const epost = kall.filter((k) => /varsel|formsubmit|resend/.test(k.url)).map((k) => String(k.body)).join("\n");
    assert.ok(/Skyggetest/.test(epost), "skygge-e-post sendes");
    assert.ok(/Gammel hørsel: Jeg heter Kebab\./.test(epost), "gammel hørsel i e-posten");
    assert.ok(/Ny hørsel +: Jeg heter Preben\./.test(epost), "ny hørsel i e-posten: " + epost.slice(0, 600));
    assert.ok(skygge.lukket, "skyggen lukkes");
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; ringEnv.SKYGGE = "av"; }
});

await test("Gemini Transcribe Live hører: ordliste med firmanavn, PCM 8 kHz, biter samles til én replikk, ny lytter hvis den faller ut", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.LYTTER = "gemini"; ringEnv.LYTTE_STILLE_MS = "400";
  try {
    const r = await twilioInn({ CallSid: "CAgl", From: "+4798765403", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; kall.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAgl", streamSid: "MZG", customParameters: tParam(r.xml) } });
    await vent(40);
    assert.equal(openaiWs.length, 0, "OpenAI-lytteren brukes ikke");
    const erLytter = (w) => w.ut[0] && w.ut[0].setup && /transcribe/.test(w.ut[0].setup.model);
    const lytter = geminiWs.find(erLytter);
    assert.ok(lytter, "kobler til Gemini Transcribe Live");
    const opp = lytter.ut[0].setup;
    assert.equal(opp.model, "models/gemini-transcribe-live-1");
    assert.deepEqual(opp.inputAudioTranscription.languageCodes, ["nb-NO"]);
    assert.ok(opp.inputAudioTranscription.customVocabulary.includes("Orvelo"), "ordlisten har firmanavn");
    assert.equal(opp.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 300);
    const petter = geminiWs.find((w) => !erLytter(w));
    petter.emit({ setupComplete: {} });
    // Lyd før lytteren er klar tas vare på og sendes når den er klar.
    for (let i = 0; i < 5; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: "//8=" } });
    await vent(5);
    assert.ok(!lytter.ut.some((m) => m.realtimeInput), "venter til lytteren er klar");
    lytter.emit({ setupComplete: {} });
    await vent(5);
    const lyd = lytter.ut.filter((m) => m.realtimeInput);
    assert.equal(lyd.length, 1, "100 ms om gangen");
    assert.equal(lyd[0].realtimeInput.audio.mimeType, "audio/pcm;rate=8000");
    assert.equal(Buffer.from(lyd[0].realtimeInput.audio.data, "base64").length, 20, "μ-law blir 16-bit PCM");
    assert.ok(!petter.ut.some((m) => m.realtimeInput), "Gemini-stemmen får ikke lyden");
    // To biter med kort pause blir én replikk.
    lytter.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_START" } });
    lytter.emit({ serverContent: { inputTranscription: { text: "Jeg heter" } } });
    lytter.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_END" } });
    await vent(40);
    lytter.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_START" } });
    lytter.emit({ serverContent: { inputTranscription: { text: ". Ola Nordmann." } } });
    lytter.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_END" } });
    await vent(40);
    const tekst = () => petter.ut.filter((m) => m.clientContent).map((m) => m.clientContent.turns[0].parts[0].text);
    assert.ok(!tekst().some((x) => /Ola Nordmann/.test(x)), "venter til innringeren har vært stille lenge nok");
    await vent(150);
    assert.ok(tekst().some((x) => x.endsWith("Jeg heter Ola Nordmann.")), "én replikk: " + tekst().join(" | "));
    assert.equal(tekst().filter((x) => /Jeg heter/.test(x)).length, 1, "sendes én gang");
    // Reserveøre: tydelig tale på linjen som lytteren ikke reagerer på, skrives ned av Gemini flash.
    lytter.blob = true; // i Workers kommer Gemini-rammene som Blob
    gemOre.length = 0;
    const hoy = Buffer.alloc(160, 0x10).toString("base64"), stille = Buffer.alloc(160, 0xff).toString("base64");
    for (let i = 0; i < 50; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: hoy } }); // 1 sek tale
    for (let i = 0; i < 30; i++) { tlf.emit({ event: "media", media: { track: "inbound", payload: stille } }); await vent(2); }
    await vent(900);
    for (let i = 0; i < 60; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: stille } });
    await vent(50);
    assert.equal(gemOre.length, 1, "reserveøret skriver ned talen lytteren ikke hørte");
    assert.ok(tekst().some((x) => x.endsWith("Åse Mjeldheim.")), "teksten går til Gemini");
    // Blob-rammer leses også.
    lytter.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_START" } });
    lytter.emit({ serverContent: { inputTranscription: { text: "Bøkeveien 4." } } });
    lytter.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_END" } });
    await vent(250);
    assert.ok(tekst().some((x) => x.endsWith("Bøkeveien 4.")), "Blob-rammer: " + tekst().join(" | "));
    // Lytteren faller ut: ny Gemini-lytter.
    lytter.close();
    await vent(30);
    assert.equal(geminiWs.filter(erLytter).length, 2, "kobler til lytteren på nytt");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; ringEnv.LYTTER = "openai"; delete ringEnv.LYTTE_STILLE_MS; }
});
await test("Svar på navnespørsmål skrives også ned av ElevenLabs Scribe (ANDRE_ORE=scribe), og Petter får Scribe sin versjon", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.ELEVENLABS_API_KEY = "e"; ringEnv.STEMME_MOTOR = "gemini"; ringEnv.ANDRE_ORE = "scribe";
  try {
    const r = await twilioInn({ CallSid: "CAscr", From: "+4798765409", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; elSok.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAscr", streamSid: "MZS", customParameters: tParam(r.xml) } });
    await vent(30);
    const lytter = openaiWs[0], petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    petter.emit({ serverContent: { outputTranscription: { text: "Hva er navnet ditt?" } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    for (let i = 0; i < 40; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: Buffer.alloc(160, 0x55).toString("base64") } });
    lytter.emit({ type: "input_audio_buffer.committed", item_id: "it1" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "it1", transcript: "Åse Ljenthain." });
    await vent(30);
    const tekst = petter.ut.filter((m) => m.clientContent).map((m) => m.clientContent.turns[0].parts[0].text);
    assert.ok(elSok.some((x) => x.stt === "scribe_v1" && x.fil && x.fil.size > 44 + 40 * 160), "Scribe får lyden av svaret");
    assert.ok(tekst.includes("Åse Mjeldheim."), "Petter får Scribe sin nedskrift: " + JSON.stringify(tekst));
    assert.ok(!tekst.includes("Åse Ljenthain."));
    // Et svar på noe annet enn navn/adresse/nummer går ikke via Scribe.
    elSok.length = 0;
    petter.emit({ serverContent: { outputTranscription: { text: "Hvilken dag passer?" } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    for (let i = 0; i < 40; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: Buffer.alloc(160, 0x55).toString("base64") } });
    lytter.emit({ type: "input_audio_buffer.committed", item_id: "it2" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "it2", transcript: "Torsdag." });
    await vent(30);
    assert.equal(elSok.filter((x) => x.stt).length, 0, "Scribe brukes ikke på andre svar");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.ELEVENLABS_API_KEY; delete ringEnv.STEMME_MOTOR; delete ringEnv.ANDRE_ORE; }
});
await test("Andre øre: svar på navnespørsmål skrives også ned av Gemini (med ledeteksten), og Petter får den versjonen", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.STEMME_MOTOR = "gemini";
  try {
    const r = await twilioInn({ CallSid: "CAgem", From: "+4798765410", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; gemOre.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAgem", streamSid: "MZS", customParameters: tParam(r.xml) } });
    await vent(30);
    const lytter = openaiWs[0], petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    petter.emit({ serverContent: { outputTranscription: { text: "Hva er navnet ditt?" } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    for (let i = 0; i < 40; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: Buffer.alloc(160, 0x55).toString("base64") } });
    lytter.emit({ type: "input_audio_buffer.committed", item_id: "it1" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "it1", transcript: "Åse Ljenthain." });
    await vent(30);
    const tekst = petter.ut.filter((m) => m.clientContent).map((m) => m.clientContent.turns[0].parts[0].text);
    assert.equal(gemOre.length, 1, "Gemini-øret får lyden av svaret");
    assert.ok(Buffer.from(gemOre[0].lyd, "base64").length > 44 + 40 * 160);
    assert.match(gemOre[0].prompt, /Hva er navnet ditt/, "ledeteksten har spørsmålet");
    assert.ok(tekst.includes("Åse Mjeldheim."), "Petter får Gemini-ørets nedskrift: " + JSON.stringify(tekst));
    assert.ok(!tekst.includes("Åse Ljenthain."));
    // Et svar på noe annet enn navn/adresse/nummer går ikke via det andre øret.
    gemOre.length = 0;
    petter.emit({ serverContent: { outputTranscription: { text: "Hvilken dag passer?" } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    for (let i = 0; i < 40; i++) tlf.emit({ event: "media", media: { track: "inbound", payload: Buffer.alloc(160, 0x55).toString("base64") } });
    lytter.emit({ type: "input_audio_buffer.committed", item_id: "it2" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "it2", transcript: "Torsdag." });
    await vent(30);
    assert.equal(gemOre.length, 0, "andre øre brukes ikke på andre svar");
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.STEMME_MOTOR; }
});
await test("Norsk lytting: «kvinnelig» bytter til Eva", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o";
  try {
    const r = await twilioInn({ CallSid: "CAlyt2", From: "+4798765403", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAlyt2", streamSid: "MZM", customParameters: tParam(r.xml) } });
    await vent(30);
    geminiWs[0].emit({ setupComplete: {} });
    await vent(10);
    openaiWs[0].emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Kvinnelig, takk." });
    await vent(30);
    assert.equal(geminiWs.length, 2, "ny økt for Eva");
    assert.match(geminiWs[1].ut[0].setup.systemInstruction.parts[0].text, /Kunde: Kvinnelig, takk/);
    tlf.close();
  } finally { delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; }
});
await test("firmaScore: «Nord Frakt» treffer ikke et annet firma, og stemmebytte krever tydelige ord", async () => {
  const { firmaScore, FIRMA_GRENSE, slugg, BE_OM_STEMME } = await import("../worker/ringeagent-worker.js");
  const s = slugg("Nord Frakt");
  for (const annen of ["nordnes-ror", "nord-bygg", "fjord-frakt", "nordic-transport"]) assert.ok(firmaScore(s, annen) < FIRMA_GRENSE, annen);
  assert.ok(firmaScore(s, "nord-frakt") >= FIRMA_GRENSE);
  assert.ok(firmaScore(slugg("Nordfrakt"), "nord-frakt") >= FIRMA_GRENSE, "skrevet sammen");
  assert.ok(firmaScore(slugg("Murmester Hilleren"), "murmester-hilleren-bergen") >= FIRMA_GRENSE, "starter med hele navnet");
  assert.ok(!BE_OM_STEMME.Petter.test("Jeg heter Ola Nordmann, han som ringte i går"));
  assert.ok(BE_OM_STEMME.Petter.test("Kan jeg få en mannlig sekretær?"));
  assert.ok(BE_OM_STEMME.Eva.test("Kvinnelig, takk."));
  const { samleStaving, lytteOppsett } = await import("../worker/ringeagent-worker.js");
  assert.equal(samleStaving("N O R D F R A K T"), "NORDFRAKT");
  assert.equal(samleStaving("N-O-R-D frakt"), "NORD frakt");
  assert.equal(samleStaving("Rørlegger Jensen"), "Rørlegger Jensen");
  assert.match(lytteOppsett({}, {}, "Hva heter firmaet ditt?").audio.input.transcription.prompt, /spurte nettopp: «Hva heter firmaet ditt\?»/);
});
await test("Sikkerhetsnett: ville kunden noe og ingenting ble sendt, får firmaet en beskjed om å ringe tilbake", async () => {
  const signert = async (sti, body) => {
    const raa = JSON.stringify(body), ts = String(Date.now());
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("hemmelig"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`tlf|${ts}|${raa}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const r = await sek.fetch(new Request("https://sek.example" + sti, { method: "POST", headers: { "X-Orvelo-Ts": ts, "X-Orvelo-Sig": sig }, body: raa }), sekEnv, ctx);
    await Promise.all(ventPaa.splice(0)); return r;
  };
  const gammel = globalThis.fetch;
  let svar = { tema: "ville ha time til klipp", kategori: "booking", oppfolging: true, navn: "Kari" };
  globalThis.fetch = async (url, opt) => String(url).includes("api.x.ai/v1/chat/completions") && String(opt?.body || "").includes("oppfolging")
    ? OrigResponse.json({ choices: [{ message: { content: JSON.stringify(svar) } }], usage: {} }) : gammel(url, opt);
  await admin("lia-frisor", { kalender: { pa: true }, telefon: { nummer: "56 99 40 25" } });
  try {
    const telle = async () => ((await KV.get("chatinnboks:lia-frisor", "json")) || []).length;
    const for_ = await telle();
    const utskrift = [["ai", "God dag!"], ["kunde", "Jeg vil gjerne ha time til klipp på fredag."], ["ai", "Er du der fortsatt?"]];
    const r1 = await signert("/telefon/slutt", { kunde: "lia-frisor", fra: "+4794827653", start: new Date().toISOString(), sek: 40, utskrift, bookinger: [], beskjeder: [] });
    assert.equal(r1.status, 200);
    const inn = (await KV.get("chatinnboks:lia-frisor", "json")) || [];
    assert.equal(inn.length, for_ + 1, "en ny beskjed");
    assert.match(inn[0].beskjed, /Ring kunden tilbake/);
    assert.equal(inn[0].mobil, "+4794827653");
    // Ble noe sendt, eller fikk kunden svar, kommer ingen ekstra beskjed.
    await signert("/telefon/slutt", { kunde: "lia-frisor", fra: "+4794827653", start: new Date().toISOString(), sek: 40, utskrift, bookinger: [{ id: "x" }], beskjeder: [] });
    svar = { ...svar, oppfolging: false, kategori: "pris" };
    await signert("/telefon/slutt", { kunde: "lia-frisor", fra: "+4794827653", start: new Date().toISOString(), sek: 40, utskrift, bookinger: [], beskjeder: [] });
    assert.equal(await telle(), for_ + 1);
    // Ville kunden ha time, får firmaet beskjed selv om modellen svarer «ingen oppfølging» (kunden sa «nei» til «noe annet?»).
    svar = { ...svar, oppfolging: false, kategori: "booking" };
    await signert("/telefon/slutt", { kunde: "lia-frisor", fra: "+4794827653", start: new Date().toISOString(), sek: 40, utskrift, bookinger: [], beskjeder: [] });
    assert.equal(await telle(), for_ + 2);
  } finally { globalThis.fetch = gammel; await admin("lia-frisor", { kalender: { pa: true }, telefon: { nummer: "" } }); }
});
await test("Adressesjekk: bare samme gate teller, og utenfor kommunen bare samme fylke", async () => {
  const { finnAdresse } = await import("../worker/sekretar-worker.js");
  const gammel = globalThis.fetch;
  const rad = (navn, nr, kommune, knr, sted) => ({ adressenavn: navn, adressetekst: `${navn} ${nr}`, nummer: String(nr), bokstav: "", postnummer: "5000", poststed: sted, kommunenavn: kommune, kommunenummer: knr });
  globalThis.fetch = async (url) => {
    const q = new URL(String(url)).searchParams;
    if (q.get("postnummer") === "5257") return OrigResponse.json({ adresser: [rad("Kokstadvegen", 55, "BERGEN", "4601", "KOKSTAD")] });
    if (q.get("sok") && q.get("kommunenavn") === "Bergen") return OrigResponse.json({ adresser: [rad("Damsgårdsveien", 1, "BERGEN", "4601", "BERGEN")] });
    if (q.get("sok") && q.get("sok").startsWith("Jord")) return OrigResponse.json({ adresser: [rad("Nordvågveien", 12, "NORDKAPP", "5603", "HONNINGSVÅG"), rad("Florvågvegen", 12, "ASKØY", "4627", "FLORVÅG")] });
    if (q.get("adressenavn") === "Damsgårdsveien") return OrigResponse.json({ adresser: [rad("Lille Damsgårdsveien", 44, "BERGEN", "4601", "BERGEN")] });
    if (q.get("adressenavn") === "Florvågvegen") return OrigResponse.json({ adresser: [rad("Florvågvegen", 12, "ASKØY", "4627", "FLORVÅG")] });
    return OrigResponse.json({ adresser: [] });
  };
  try {
    const { firmaKommune } = await import("../worker/sekretar-worker.js");
    assert.equal(await firmaKommune({ adresse: "Kokstadvegen 55, 5257 Kokstad" }), "Bergen", "kommunen fra postnummeret, ikke gatenavnet");
    const a = await finnAdresse("Damsgårdsveien 44, Laksevåg", "Bergen");
    assert.equal(a.treff[0].adresse, "Damsgårdsveien 44, Bergen");
    assert.equal(a.treff[0].finnesNummer, false);
    const b = await finnAdresse("Jordvågvegen 12", "Bergen");
    assert.deepEqual(b.treff.map((t) => t.adresse), ["Florvågvegen 12, 5000 Florvåg"]);
  } finally { globalThis.fetch = gammel; }
});
await test("Adresser nær firmaet: lytteren får gatenavnene, og adressesjekken foretrekker en gate i nærheten", async () => {
  const { finnAdresse, naerGater, hentNaerGater } = await import("../worker/sekretar-worker.js");
  const { lytteOppsett } = await import("../worker/ringeagent-worker.js");
  const gammel = globalThis.fetch;
  const rad = (navn, nr, kommune, sted) => ({ adressenavn: navn, adressetekst: `${navn} ${nr}`, nummer: String(nr), bokstav: "", postnummer: "5257", poststed: sted, kommunenavn: kommune, kommunenummer: "4601",
    representasjonspunkt: { lat: 60.29, lon: 5.26 } });
  let punktKall = 0;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url)); const q = u.searchParams;
    if (u.pathname.endsWith("/punktsok")) { punktKall++; return OrigResponse.json({ adresser: [rad("Kokstadvegen", 1, "BERGEN"), rad("Kokstadvegen", 3, "BERGEN"), rad("Breiholten", 2, "BERGEN"), rad("Hjellestadvegen", 9, "BERGEN")] }); }
    if (q.get("adressenavn") === "Kokstadvegen" && q.get("nummer") === "55") return OrigResponse.json({ adresser: [rad("Kokstadvegen", 55, "BERGEN", "KOKSTAD")] });
    // Hele landet gir en lik gate langt unna; nærlisten skal vinne.
    if (q.get("sok")) return OrigResponse.json({ adresser: [rad("Hjelmåsvegen", 9, "BERGEN", "BERGEN")] });
    if (q.get("adressenavn") === "Hjellestadvegen") return OrigResponse.json({ adresser: [rad("Hjellestadvegen", 9, "BERGEN", "BLOMSTERDALEN")] });
    if (q.get("adressenavn") === "Hjelmåsvegen") return OrigResponse.json({ adresser: [rad("Hjelmåsvegen", 9, "BERGEN", "BERGEN")] });
    return OrigResponse.json({ adresser: [] });
  };
  try {
    const profil = { adresse: "Kokstadvegen 55, 5257 Kokstad", omraade: "Bergen og Sotra" };
    const naer = await naerGater(profil);
    assert.deepEqual(naer.map((g) => g.navn), ["Kokstadvegen", "Breiholten", "Hjellestadvegen"], "ett navn per gate, nærmeste først");
    const r = await finnAdresse("Hjellestadveien 9", "Bergen", naer);
    assert.equal(r.treff[0].adresse, "Hjellestadvegen 9, 5257 Blomsterdalen");
    // Lagres per sekretær, og hentes ikke på nytt før adressen endres.
    const lager = new Map();
    const env = { KUNDER: { get: async (k) => (lager.has(k) ? JSON.parse(lager.get(k)) : null), put: async (k, v) => lager.set(k, v) } };
    const for1 = punktKall;
    await hentNaerGater(env, "x", profil);
    await hentNaerGater(env, "x", profil);
    assert.equal(punktKall - for1, 1);
    const p = lytteOppsett({}, { oppsett: { gater: ["Kokstadvegen", "Breiholten"], steder: ["Bergen", "Sotra"] } }).audio.input.transcription.prompt;
    assert.match(p, /Gatenavn i nærheten: Kokstadvegen, Breiholten\./);
    assert.match(p, /Steder firmaet dekker: Bergen, Sotra\./);
    assert.doesNotMatch(lytteOppsett({}, {}).audio.input.transcription.prompt, /i nærheten/);
    // OpenAI avviser ledetekster over 1024 tegn, så listene kortes ned (spørsmålet beholdes).
    const mange = Array.from({ length: 80 }, (_, i) => `Langtgatenavnvegen ${i}`.replace(/\d+/, (d) => "abcdefghij"[d % 10].repeat(3)));
    const lang = lytteOppsett({}, { lytteord: mange.slice(0, 60), oppsett: { gater: mange, steder: ["Bergen"] } }, "x".repeat(300)).audio.input.transcription.prompt;
    assert.ok(lang.length <= 1024, `for lang: ${lang.length}`);
    assert.ok(lang.endsWith("x".repeat(50) + "»"), "spørsmålet kommer med");
  } finally { globalThis.fetch = gammel; }
});
await test("Nummer som ligner innringerens blir «[samme nummer som de ringer fra]» før Gemini får teksten", async () => {
  const { merkInnringerNr } = await import("../worker/ringeagent-worker.js");
  assert.equal(merkInnringerNr("Nei, det riktige er 20918234.", "+4746918234"), "Nei, det riktige er [samme nummer som de ringer fra].");
  assert.equal(merkInnringerNr("Det er 46 91 82 34", "+4746918234"), "Det er [samme nummer som de ringer fra]");
  assert.equal(merkInnringerNr("Ring meg på 99 88 77 66", "+4746918234"), "Ring meg på 99 88 77 66", "et annet nummer beholdes");
  assert.equal(merkInnringerNr("Kolltveitvegen 8", "+4746918234"), "Kolltveitvegen 8");
  assert.equal(merkInnringerNr("Det er 20918234", "ukjent"), "Det er 20918234", "uten innringernummer endres ingenting");
});
await test("Etter spørsmål om adresse venter lytteren lenger på pauser; merker som <no speech> leses ikke opp", async () => {
  const { lytteOppsett, lagMerkefilter } = await import("../worker/ringeagent-worker.js");
  const stille = (spm) => lytteOppsett({}, {}, spm).audio.input.turn_detection.silence_duration_ms;
  assert.equal(stille("Hvilken dag passer?"), 600);
  assert.equal(stille("God dag! Hva kan jeg hjelpe deg med?"), 900);
  assert.equal(stille("Hva er adressen?"), 800);
  const f = lagMerkefilter();
  assert.equal(f("Ha det! <no") + f(" speech>{pa") + f("use}"), "Ha det! ");
  assert.equal(f("Klokka 12."), "Klokka 12.");
});
await test("Brønnøysund-treff sorteres etter likhet («nord frakt» gir Nordfrakt, ikke Bang Frakt)", async () => {
  const { rangerFirmatreff } = await import("../worker/sekretar-worker.js");
  const e = (navn, o) => ({ organisasjonsnummer: o, navn });
  const ut = rangerFirmatreff("nord frakt", [e("FRAKT", "1"), e("BANG FRAKT", "2"), e("BRATSBERG FRAKT", "3"), e("NORDFRAKT AS", "4"), e("NORDFRAKT AS", "4"), e("NORD-FRAKT BERGEN", "6")]).map((x) => x.navn);
  assert.deepEqual(ut, ["NORDFRAKT AS", "NORD-FRAKT BERGEN"]);
});
await test("avbrytLyd og SPURT_OM_MER", async () => {
  const { avbrytLyd, SPURT_OM_MER } = await import("../worker/ringeagent-worker.js");
  assert.equal(avbrytLyd(Buffer.alloc(160, 0xff).toString("base64")).tale, false, "stillhet");
  assert.equal(avbrytLyd(Buffer.alloc(160, 0x10).toString("base64")).tale, true, "tydelig tale");
  assert.equal(avbrytLyd(Buffer.alloc(160, 0xff).toString("base64")).ms, 20);
  assert.ok(SPURT_OM_MER.test("Er det noe annet jeg kan hjelpe deg med?"));
  assert.ok(!SPURT_OM_MER.test("Da har jeg notert Storgata 5."));
  const { KUNDE_FERDIG } = await import("../worker/ringeagent-worker.js");
  assert.ok(KUNDE_FERDIG.test("Nei, det var alt. Ha det."));
  assert.ok(!KUNDE_FERDIG.test("Kirkegata 14 i Bergen."));
});
await test("Fikk ikke hentet sekretæren: kort beskjed og legg på", async () => {
  await KV.put("linje:+4755000000", "finnes-ikke");
  kall.length = 0;
  const h = { data: { event_type: "call.initiated", payload: { direction: "incoming", call_control_id: "v3:ghi", from: "+4741111111", to: "+4755000000" } } };
  await ring.fetch(new Request("https://ring.example/telnyx", { method: "POST", body: JSON.stringify(h) }), ringEnv);
  const u = JSON.parse(kall.find((k) => k.url.includes("/actions/answer")).body).stream_url;
  xaiWs = null;
  await ring.fetch(new Request(u.replace("wss:", "https:"), { headers: { Upgrade: "websocket" } }), ringEnv);
  await vent(30);
  const okt = xaiWs.ut.find((m) => m.type === "session.update").session;
  assert.equal(okt.tools.length, 0);
  assert.match(xaiWs.ut.find((m) => m.item?.type === "force_message").item.content[0].text, /teknisk problem/);
  serverWs.close();
});

await test("Bokstaven å: stavede bokstaver og firmanavn som begynner på «Ås»", async () => {
  const { samleStaving, slugg, firmaScore } = await import("../worker/ringeagent-worker.js");
  assert.equal(samleStaving("S K Å R"), "SKÅR");
  assert.equal(samleStaving("Å S B Y G G"), "ÅSBYGG");
  assert.equal(slugg("Ås Bygg AS"), "as-bygg");
  assert.ok(firmaScore(slugg("Ås Bygg"), "as-bygg-as") >= 0.88);
});

await test("ElevenLabs v4 (HTTP): Gemini-teksten leses opp setning for setning, Gemini-lyden brukes bare som reserve", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.ELEVENLABS_API_KEY = "e"; ringEnv.ELEVENLABS_MODELL = "eleven_v4_turbo";
  try {
    const r = await twilioInn({ CallSid: "CAel", From: "+4798765409", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; elWs.length = 0; kall.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAel", streamSid: "MZE", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    const gLyd = Buffer.alloc(9600).toString("base64");
    let slipp; elHold = new Promise((ok) => { slipp = ok; });
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: gLyd } }] } } });
    petter.emit({ serverContent: { outputTranscription: { text: "God dag! Det er " } } });
    petter.emit({ serverContent: { outputTranscription: { text: "Håsteinsgata 25" } } });
    await vent(10);
    assert.deepEqual(elWs, ["God dag!"], "første hele setning sendes med en gang");
    const k = kall.find((x) => x.url.includes("elevenlabs"));
    assert.ok(k.url.includes("JBFqnCBsd6RMkjVDRZzb") && k.url.includes("output_format=ulaw_8000"), "Petter = George, telefonformat");
    assert.equal(JSON.parse(k.body).language_code, "no");
    assert.equal(JSON.parse(k.body).model_id, "eleven_v4_turbo");
    assert.ok(!tlf.ut.some((m) => m.event === "media"), "Gemini-lyden spilles ikke mens vi venter på ElevenLabs");
    slipp(); elHold = null;
    await vent(10);
    assert.ok(tlf.ut.some((m) => m.event === "media" && m.media.payload === "AQID"), "ElevenLabs-lyden går til telefonen");
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: gLyd } }] } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(20);
    assert.deepEqual(elWs, ["God dag!", "Det er Håsteinsgata 25"], "resten sendes når replikken er ferdig");
    assert.equal(tlf.ut.filter((m) => m.event === "media").length, 2, "bare ElevenLabs-lyd, Gemini-lyden droppes");
    // Neste replikk: ElevenLabs svarer med feil, så Gemini-lyden spilles i stedet.
    elFeil = true;
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: gLyd } }] } } });
    petter.emit({ serverContent: { outputTranscription: { text: "Hva heter firmaet ditt? " } } });
    await vent(20);
    assert.ok(tlf.ut.filter((m) => m.event === "media").length > 2, "reserve: Gemini-lyden spilles når ElevenLabs svikter");
    tlf.close();
  } finally { elFeil = false; elHold = null; delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.ELEVENLABS_API_KEY; delete ringEnv.ELEVENLABS_MODELL; }
});

await test("ElevenLabs v4: innringeren avbryter, og resten av replikken spilles ikke", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.ELEVENLABS_API_KEY = "e"; ringEnv.ELEVENLABS_MODELL = "eleven_v4_turbo";
  try {
    const r = await twilioInn({ CallSid: "CAel2", From: "+4798765410", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; elWs.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAel2", streamSid: "MZF", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0], lytter = openaiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    let slipp; elHold = new Promise((ok) => { slipp = ok; });
    petter.emit({ serverContent: { outputTranscription: { text: "Vil du ha en mannlig sekretær? Eller kvinnelig? " } } });
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Nei, vent litt." });
    await vent(5);
    slipp(); elHold = null;
    await vent(20);
    assert.ok(!tlf.ut.some((m) => m.event === "media"), "ingen lyd etter at innringeren avbrøt");
    tlf.close();
  } finally { elHold = null; delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.ELEVENLABS_API_KEY; delete ringEnv.ELEVENLABS_MODELL; }
});

await test("ElevenLabs flash (standard, WebSocket): teksten strømmes, lyden spilles, reserve og avbryting virker", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.ELEVENLABS_API_KEY = "e";
  try {
    const r = await twilioInn({ CallSid: "CAel3", From: "+4798765411", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; elSok.length = 0; kall.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAel3", streamSid: "MZG", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0], lytter = openaiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    const gLyd = Buffer.alloc(9600).toString("base64");
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: gLyd } }] } } });
    petter.emit({ serverContent: { outputTranscription: { text: "God dag! Håsteinsgata " } } });
    await vent(10);
    assert.equal(elSok.length, 1, "én WebSocket per replikk");
    const u = kall.find((k) => k.url.includes("stream-input")).url;
    assert.ok(u.includes("JBFqnCBsd6RMkjVDRZzb") && u.includes("eleven_flash_v2_5") && u.includes("ulaw_8000") && u.includes("language_code=no"));
    const el = elSok[0];
    assert.ok(el.ut.some((m) => m.text === "God dag! " && m.flush), "hel setning sendes med en gang, med flush");
    assert.ok(!el.ut.some((m) => /Håsteinsgata/.test(m.text || "")), "halve setninger holdes tilbake (ellers hakker det)");
    assert.ok(!tlf.ut.some((m) => m.event === "media"), "Gemini-lyden holdes tilbake");
    el.emit({ audio: "AAAA" });
    await vent(5);
    assert.ok(tlf.ut.some((m) => m.event === "media" && m.media.payload === "AAAA"), "ElevenLabs-lyden går til telefonen");
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(10);
    assert.ok(el.ut.some((m) => m.text === "Håsteinsgata " && m.flush), "resten sendes når replikken er ferdig");
    assert.ok(el.ut.some((m) => m.text === ""), "replikken avsluttes hos ElevenLabs");
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Nei, vent litt." });
    await vent(5);
    const for_ = tlf.ut.filter((m) => m.event === "media").length;
    el.emit({ audio: "BBBB" });
    await vent(5);
    assert.equal(tlf.ut.filter((m) => m.event === "media").length, for_, "ingen lyd etter at innringeren avbrøt");
    assert.ok(el.lukket, "forbindelsen lukkes ved avbryting");
    elFeil = true;
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Snekker Johansen." });
    await vent(10);
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: gLyd } }] } } });
    petter.emit({ serverContent: { outputTranscription: { text: "Stemmer det?" } } });
    await vent(20);
    assert.ok(tlf.ut.filter((m) => m.event === "media").length > for_, "reserve: Gemini-lyden spilles når ElevenLabs svikter");
    tlf.close();
  } finally { elFeil = false; delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.ELEVENLABS_API_KEY; }
});

await test("ElevenLabs svarer aldri: Gemini-lyden spilles etter ventetiden, og grunnen havner i loggen", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.ELEVENLABS_API_KEY = "e"; ringEnv.ELEVENLABS_VENT_MS = "40"; ringEnv.ELEVENLABS_MAKS_MS = "40";
  try {
    const r = await twilioInn({ CallSid: "CAel4", From: "+4798765412", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; elSok.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAel4", streamSid: "MZH", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    const gLyd = Buffer.alloc(9600).toString("base64");
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: gLyd } }] } } });
    petter.emit({ serverContent: { outputTranscription: { text: "God dag!" } } });
    await vent(10);
    assert.equal(elSok.length, 1);
    assert.ok(!tlf.ut.some((m) => m.event === "media"), "venter først på ElevenLabs");
    await vent(80);
    const n = tlf.ut.filter((m) => m.event === "media").length;
    assert.ok(n > 0, "Gemini-lyden spilles når ElevenLabs er stille");
    elSok[0].emit({ audio: "SENT" });
    await vent(5);
    assert.ok(!tlf.ut.some((m) => m.event === "media" && m.media.payload === "SENT"), "sen ElevenLabs-lyd spilles ikke oppå");
    tlf.close();
    await vent(30);
    const epost = kall.filter((k) => /varsel|formsubmit|resend/.test(k.url)).map((k) => String(k.body)).join("\n");
    assert.ok(/ElevenLabs virket ikke/.test(epost), "grunnen står i samtaleloggen");
  } finally { delete ringEnv.ELEVENLABS_VENT_MS; delete ringEnv.ELEVENLABS_MAKS_MS; delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.ELEVENLABS_API_KEY; }
});

await test("Hilsenen kan ikke avbrytes: «hallo?» mens Petter hilser kutter ikke spørsmålet, og teksten kommer etterpå", async () => {
  ringEnv.GEMINI_API_KEY = "g"; ringEnv.OPENAI_API_KEY = "o"; ringEnv.ELEVENLABS_API_KEY = "e"; delete ringEnv.HILSEN_VERN;
  try {
    const r = await twilioInn({ CallSid: "CAel5", From: "+4798765413", To: "+4755608323" });
    geminiWs.length = 0; openaiWs.length = 0; elSok.length = 0;
    await ring.fetch(new Request("https://ring.example/media", { headers: { Upgrade: "websocket" } }), ringEnv);
    const tlf = serverWs;
    tlf.emit({ event: "start", start: { callSid: "CAel5", streamSid: "MZI", customParameters: tParam(r.xml) } });
    await vent(30);
    const petter = geminiWs[0], lytter = openaiWs[0];
    petter.emit({ setupComplete: {} });
    await vent(10);
    const gLyd = Buffer.alloc(9600).toString("base64");
    petter.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: gLyd } }] } } });
    petter.emit({ serverContent: { outputTranscription: { text: "God dag! Vil du ha en mannlig eller kvinnelig sekretær? " } } });
    await vent(10);
    const el = elSok[0];
    el.emit({ audio: "HILS" });
    await vent(5);
    const forTekst = petter.ut.length;
    lytter.emit({ type: "input_audio_buffer.speech_started" });
    lytter.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "Hallo?" });
    await vent(10);
    assert.ok(!tlf.ut.some((m) => m.event === "clear"), "hilsenen stoppes ikke");
    assert.ok(!el.lukket, "ElevenLabs leser videre");
    assert.equal(petter.ut.length, forTekst, "teksten holdes tilbake til hilsenen er laget");
    petter.emit({ serverContent: { turnComplete: true } });
    await vent(20);
    assert.ok(petter.ut.slice(forTekst).some((m) => JSON.stringify(m).includes("Hallo?")), "teksten sendes etter hilsenen");
    tlf.close();
  } finally { ringEnv.HILSEN_VERN = "av"; delete ringEnv.GEMINI_API_KEY; delete ringEnv.OPENAI_API_KEY; delete ringEnv.ELEVENLABS_API_KEY; }
});

await test("Firmasøk: org.nr. slås opp direkte, sted velger riktig treff", async () => {
  const { telefonFirmasok } = await import("../worker/sekretar-worker.js");
  const e = (nr, navn, sted, kommune) => ({ organisasjonsnummer: nr, navn, forretningsadresse: { poststed: sted, kommune } });
  const hent = async (sti) => sti.startsWith("enheter/") ? (sti === "enheter/990395969" ? e("990395969", "MURMESTER HILLEREN AS", "NESTTUN", "BERGEN") : null)
    : { _embedded: { enheter: [e("111111111", "SJEKKPUNKT NORGE AS", "SKIEN", "SKIEN"), e("222222222", "SJEKKPUNKT BERGEN AS", "BERGEN", "BERGEN"), e("333333333", "SJEKKPUNKTET AS", "OSLO", "OSLO")] } };
  const a = await telefonFirmasok("", { orgnr: "990 395 969" }, hent);
  assert.equal(a.length, 1); assert.equal(a[0].navn, "MURMESTER HILLEREN AS"); assert.equal(a[0].sted, "Nesttun");
  assert.deepEqual(await telefonFirmasok("", { orgnr: "123456789" }, hent), []);
  const b = await telefonFirmasok("Sjekkpunkt", { sted: "Bergen" }, hent);
  assert.equal(b[0].orgnr, "222222222"); assert.ok(b.every((x) => x.kommune === "BERGEN"));
  const c = await telefonFirmasok("Sjekkpunkt Norge", {}, hent);
  assert.equal(c[0].orgnr, "111111111");
});

console.log(`\n${feil ? feil + " feil" : "Alt OK"}`);
process.exit(feil ? 1 : 0);

