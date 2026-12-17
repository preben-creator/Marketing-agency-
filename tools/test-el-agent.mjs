// Tester koblingen til ElevenLabs Agents (worker/el-agent.js) uten ElevenLabs og uten orvelo-sekretar:
//   - /el/start gir instruksjoner og første replikk for firmaet bak nummeret (linje:<nummer> eller EL_KUNDE)
//   - /el/verktoy/<navn> kjører verktøyet i orvelo-sekretar og husker bookinger/beskjeder til samtalen slutter
//   - /el/slutt sender utskriften (uten telefonnummer) og det som ble booket til /telefon/slutt
//   - alt krever hemmeligheten (header eller ElevenLabs-signatur)
//
//   node tools/test-el-agent.mjs
import assert from "node:assert/strict";
import ring from "../worker/ringeagent-worker.js";
import { elVerktoy } from "../worker/el-agent.js";

const lager = new Map();
const KV = { list: async ({ prefix }) => ({ keys: [...lager.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  get: async (k, t) => { const v = lager.get(k) ?? null; return t === "json" && v ? JSON.parse(v) : v; }, put: async (k, v) => { lager.set(k, String(v)); }, delete: async (k) => { lager.delete(k); } };
lager.set("linje:+4755000001", "test-ror");
const tilSek = [];
let startSms = null; // null = orvelo-sekretar sendte ikke (ingen Sveve) → Twilio som reserve
const SEKRETAR = { fetch: async (req) => {
  const sti = new URL(req.url).pathname, b = JSON.parse(await req.text());
  tilSek.push({ sti, b });
  if (sti === "/telefon/oppsett") return Response.json({ firma: "Test Rør", instruksjoner: "Du er sekretæren til Test Rør.", forste: "Test Rør, god dag!", verktoy: [] });
  if (sti === "/telefon/verktoy") return Response.json({ res: { ok: true, info: "Sendt." }, bookinger: b.navn === "send_timeforesporsel" ? [{ hva: "befaring" }] : [], beskjeder: [] });
  if (sti === "/telefon/slutt") return Response.json({ ok: true });
  if (sti === "/telefon/firmasok") return Response.json({ treff: [{ orgnr: "912345678", navn: "BERG RØR AS", sted: "Bergen", fag: "rørlegger" }] });
  if (sti === "/telefon/lagdemo") return Response.json({ profil: { id: "berg-ror-ab12", navn: "Berg Rør AS", kortnavn: "Berg Rør", bransje: "rørlegger", apentTekst: "07–16" } });
  if (sti === "/telefon/varsel") return Response.json({ via: "resend" });
  if (sti === "/telefon/bookingsms") return Response.json({ sms: startSms });
  if (sti === "/telefon/kodesms") return Response.json({ sms: { ok: /^\d{4}$/.test(b.kode), via: "sveve" } });
  if (sti === "/telefon/startlenke") return Response.json({ lenke: "https://sek.example/avtale?id=2026-001-berg-ror-as&t=abc", firma: "Berg Rør AS", ny: true, sms: startSms });
  return Response.json({ feil: "?" }, { status: 404 });
} };
const env = { KUNDER: KV, SEKRETAR, TWILIO_AUTH_TOKEN: "t", TWILIO_ACCOUNT_SID: "AC", TWILIO_FROM: "+4755608323", OPENAI_API_KEY: "o", EL_HEMMELIG: "hemmelig" };
const venter = [];
const post = (sti, body, headers = { "X-Orvelo-El": "hemmelig" }) =>
  ring.fetch(new Request("https://ring.example" + sti, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), env, { waitUntil: (pr) => venter.push(pr) });

// Twilio (SMS) og ElevenLabs (utgående samtale) er etterlignet.
const ute = [];
globalThis.fetch = async (u, o = {}) => {
  const url = String(u);
  ute.push({ url, body: o.body instanceof URLSearchParams ? Object.fromEntries(o.body) : o.body ? JSON.parse(o.body) : null, headers: o.headers || {} });
  if (url.includes("api.twilio.com")) return Response.json({ sid: "SM1" }, { status: 201 });
  if (url.includes("api.elevenlabs.io")) return Response.json({ success: true, conversation_id: "conv_ut", callSid: "CA1" });
  return new Response("?", { status: 404 });
};

let feil = 0;
async function test(navn, f) { try { await f(); console.log("OK  ", navn); } catch (e) { feil++; console.log("FEIL", navn, "\n", e); } }

await test("Uten hemmelighet: avvist", async () => {
  assert.equal((await post("/el/start", { called_number: "+4755000001" }, {})).status, 401);
  assert.equal((await post("/el/verktoy/sjekk_navn", {}, { "X-Orvelo-El": "feil" })).status, 401);
});

await test("/el/start: firmaets instruksjoner, språkregel og første replikk", async () => {
  const d = await (await post("/el/start", { called_number: "+4755000001", caller_id: "+4741232557" })).json();
  const a = d.conversation_config_override.agent;
  assert.equal(a.first_message, "Test Rør, god dag!");
  assert.equal(a.language, "no");
  assert.ok(a.prompt.prompt.startsWith("Du er sekretæren til Test Rør."));
  assert.ok(/Språk og uttale/.test(a.prompt.prompt) && /end_call/.test(a.prompt.prompt));
  assert.equal(d.dynamic_variables.firma, "Test Rør");
  assert.equal(tilSek.at(-1).b.kunde, "test-ror");
});

await test("/el/start: ukjent nummer bruker EL_KUNDE, ellers kort beskjed om teknisk problem", async () => {
  let d = await (await post("/el/start", { called_number: "+4799999999" })).json();
  assert.ok(/teknisk problem/.test(d.conversation_config_override.agent.first_message));
  env.EL_KUNDE = "test-ror";
  d = await (await post("/el/start", { called_number: "+4799999999" })).json();
  assert.equal(d.conversation_config_override.agent.first_message, "Test Rør, god dag!");
  delete env.EL_KUNDE;
});

await test("/el/verktoy: kjøres i sekretæren med innringerens nummer, booking huskes til slutt", async () => {
  const r = await (await post("/el/verktoy/send_timeforesporsel", { samtale_id: "conv_1", innringer: "+4741232557", ringt_nummer: "+4755000001", hva: "befaring", navn: "Preben" })).json();
  assert.deepEqual(r, { ok: true, info: "Sendt." });
  const s = tilSek.at(-1);
  assert.equal(s.sti, "/telefon/verktoy");
  assert.deepEqual(s.b, { kunde: "test-ror", fra: "+4741232557", navn: "send_timeforesporsel", args: { hva: "befaring", navn: "Preben" } });
  assert.equal(JSON.parse(lager.get("el:conv_1")).bookinger.length, 1);
});

await test("/el/slutt: utskrift uten nummer og bookingen går til /telefon/slutt (signert)", async () => {
  env.EL_WEBHOOK_HEMMELIG = "whsec";
  const body = JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "conv_1",
    transcript: [{ role: "agent", message: "Test Rør, god dag!" }, { role: "user", message: "Ring meg på 412 32 557." }],
    metadata: { start_time_unix_secs: 1797363000, call_duration_secs: 75, phone_call: { external_number: "+4741232557", agent_number: "+4755000001" } } } });
  assert.equal((await post("/el/slutt", body, {})).status, 401, "uten signatur");
  const t = Math.floor(Date.now() / 1000), enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode("whsec"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal((await post("/el/slutt", body, { "ElevenLabs-Signature": `t=${t},v0=${mac}` })).status, 200);
  await Promise.all(venter);
  const s = tilSek.at(-1);
  assert.equal(s.sti, "/telefon/slutt");
  assert.equal(s.b.sek, 75);
  assert.deepEqual(s.b.utskrift, [["ai", "Test Rør, god dag!"], ["kunde", "Ring meg på [nummer]."]]);
  assert.equal(s.b.bookinger.length, 1);
});

await test("elVerktoy: webhook-verktøy med hemmelighet og samtale-variabler, uten legg_paa", async () => {
  const v = elVerktoy([{ type: "function", name: "sjekk_navn", description: "Sjekk navnet", parameters: { type: "object", properties: { navn: { type: "string", description: "Navnet" } }, required: ["navn"] } },
    { type: "function", name: "legg_paa", parameters: { type: "object", properties: {} } }], "https://ring.example", "hemmelig");
  assert.equal(v.length, 1);
  assert.equal(v[0].api_schema.url, "https://ring.example/el/verktoy/sjekk_navn");
  assert.equal(v[0].api_schema.request_headers["X-Orvelo-El"], "hemmelig");
  assert.equal(v[0].api_schema.request_body_schema.properties.innringer.dynamic_variable, "system__caller_id");
  assert.deepEqual(v[0].api_schema.request_body_schema.required, ["navn"]);
});

await test("Demonummeret: spør om firma, lager sekretæren og spiller den, e-post til Preben etterpå", async () => {
  env.EL_DEMO_NR = "+47 55 60 83 23";
  const d = await (await post("/el/start", { called_number: "+4755608323", caller_id: "+4741232557" })).json();
  const a = d.conversation_config_override.agent;
  assert.match(a.first_message, /Eva.*Hva heter firmaet ditt\?/);
  assert.match(a.prompt.prompt, /demonummer/);
  assert.doesNotMatch(a.prompt.prompt, /Petter/);
  const v = (navn, args) => post(`/el/verktoy/${navn}`, { ...args, samtale_id: "conv_demo", innringer: "+4741232557", ringt_nummer: "+4755608323" }).then((r) => r.json());
  const f = await v("finn_firma", { navn: "Berg Rør" });
  assert.equal(f.brreg[0].orgnr, "912345678");
  assert.ok((await v("lag_demo", { orgnr: "999999999" })).feil, "bare org.nr fra treffene");
  const l = await v("lag_demo", { orgnr: "912345678" });
  assert.equal(l.firma, "Berg Rør AS");
  assert.match(l.instruksjoner, /Berg Rør, god dag/);
  assert.doesNotMatch(l.instruksjoner, /Petter/);
  assert.match((await v("finn_ledige_tider", {})).info, /bestill_demo/, "kundeverktøy kjøres ikke i demoen");
  assert.ok((await v("bestill_demo", { hva: "befaring", dag: "fredag", klokkeslett: "11:00", navn: "Kari" })).ok);
  await v("noter_for_preben", { interesse: "høy", sammendrag: "Vil ha tilbud." });
  const body = JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "conv_demo",
    transcript: [{ role: "agent", message: "God dag", time_in_call_secs: 0 }, { role: "user", message: "Berg Rør", time_in_call_secs: 3 }],
    metadata: { start_time_unix_secs: 1797363000, call_duration_secs: 95, phone_call: { external_number: "+4741232557", agent_number: "+4755608323" } } } });
  const t = Math.floor(Date.now() / 1000), enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode("whsec"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const antall = tilSek.length;
  assert.equal((await post("/el/slutt", body, { "ElevenLabs-Signature": `t=${t},v0=${mac}` })).status, 200);
  await Promise.all(venter);
  const varsel = tilSek.slice(antall).find((x) => x.sti === "/telefon/varsel");
  assert.ok(varsel, "e-post til Preben");
  assert.match(varsel.b.emne, /Innringing: Berg Rør AS \(interesse: høy\)/);
  assert.match(varsel.b.felter.Demo, /Laget ny sekretær for Berg Rør AS[\s\S]*Demo-bestilling: befaring · fredag · 11:00 · Kari/);
  assert.ok(!tilSek.slice(antall).some((x) => x.sti === "/telefon/slutt"), "ikke kundens sluttrapport");
  delete env.EL_DEMO_NR;
});

await test("Demonummeret: send_startlenke sender ferdig utfylt avtale på SMS, bare én gang og bare når firmaet er kjent", async () => {
  env.EL_DEMO_NR = "+4755608323";
  const v = (navn, args, sid = "conv_start") => post(`/el/verktoy/${navn}`, { ...args, samtale_id: sid, innringer: "+4741232557", ringt_nummer: "+4755608323" }).then((r) => r.json());
  assert.equal((await v("send_startlenke", {})).ok, false, "firmaet må være funnet først");
  await v("finn_firma", { navn: "Berg Rør" });
  await v("lag_demo", { orgnr: "912345678" });
  const smsFor = ute.length;
  const r = await v("send_startlenke", { navn: "Kari" });
  assert.equal(r.ok, true);
  assert.match(r.melding, /14 dagene er gratis/);
  const kall = tilSek.at(-1);
  assert.equal(kall.sti, "/telefon/startlenke");
  assert.deepEqual(kall.b, { orgnr: "912345678", profilId: "berg-ror-ab12", firma: "Berg Rør AS", navn: "Kari", fra: "+4741232557", sms: true });
  const sms = ute.slice(smsFor).filter((x) => x.url.includes("Messages.json"));
  assert.equal(sms.length, 1);
  assert.equal(sms[0].body.To, "+4741232557");
  assert.match(sms[0].body.Body, /starte Eva for Berg Rør AS[\s\S]*14 dagene er gratis[\s\S]*https:\/\/sek\.example\/avtale\?id=/);
  assert.match((await v("send_startlenke", {})).melding, /allerede sendt/);
  assert.equal(ute.slice(smsFor).filter((x) => x.url.includes("Messages.json")).length, 1, "ingen ny SMS");
  assert.match(JSON.parse(lager.get("eldemo:conv_start")).hendelser.join("\n"), /Startlenke sendt på SMS/);
  delete env.EL_DEMO_NR;
});

await test("Demonummeret: når orvelo-sekretar sender startlenken via Sveve, sendes ingen Twilio-SMS", async () => {
  env.EL_DEMO_NR = "+4755608323";
  startSms = { ok: true, via: "sveve" };
  const v = (navn, args) => post(`/el/verktoy/${navn}`, { ...args, samtale_id: "conv_sveve", innringer: "+4741232557", ringt_nummer: "+4755608323" }).then((r) => r.json());
  await v("finn_firma", { navn: "Berg Rør" });
  await v("lag_demo", { orgnr: "912345678" });
  const smsFor = ute.length;
  const r = await v("send_startlenke", {});
  assert.equal(r.ok, true);
  assert.equal(tilSek.at(-1).b.sms, true);
  assert.equal(ute.slice(smsFor).filter((x) => x.url.includes("Messages.json")).length, 0, "ingen Twilio-SMS");
  const b = await v("send_bookinglenke", {});
  assert.equal(b.ok, true);
  assert.equal(tilSek.at(-1).sti, "/telefon/bookingsms");
  assert.equal(tilSek.at(-1).b.fra, "+4741232557");
  assert.equal(ute.slice(smsFor).filter((x) => x.url.includes("Messages.json")).length, 0, "bookinglenken heller ikke via Twilio");
  startSms = null;
  const v2 = (navn) => post(`/el/verktoy/${navn}`, { samtale_id: "conv_booking_twilio", innringer: "+4741232557", ringt_nummer: "+4755608323" }).then((r) => r.json());
  const for2 = ute.length;
  assert.equal((await v2("send_bookinglenke")).ok, true);
  assert.equal(ute.slice(for2).filter((x) => x.url.includes("Messages.json")).length, 1, "uten Sveve: Twilio som reserve");
  delete env.EL_DEMO_NR;
});

await test("Ring meg: Eva ringer tilbake via ElevenLabs etter SMS-koden, og demoverktøyene virker i utgående samtale", async () => {
  Object.assign(env, { EL_DEMO_NR: "+4755608323", ELEVENLABS_API_KEY: "xi", EL_TELEFON_ID: "phnum_1", TEST_NUMMER: "41232557" });
  const side = await (await ring.fetch(new Request("https://ring.example/"), env, {})).text();
  assert.match(side, /ringer Eva/);
  const hent = (sti, body) => ring.fetch(new Request("https://ring.example" + sti, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), env, {}).then((r) => r.json().then((d) => ({ status: r.status, d })));
  const grunn = { nummer: "412 32 557", samtykke: true, navn: "Kari Nordmann", firma: "Berg Rør" };
  const k = await hent("/kode", grunn);
  assert.equal(k.d.test, true);
  const forUt = ute.length;
  const r = await hent("/ring", { ...grunn, kode: "0000", billett: k.d.billett });
  assert.equal(r.status, 200, JSON.stringify(r.d));
  const el = ute.slice(forUt).find((x) => x.url.includes("api.elevenlabs.io"));
  assert.ok(el, "ringer via ElevenLabs");
  assert.equal(el.url, "https://api.elevenlabs.io/v1/convai/twilio/outbound-call");
  assert.equal(el.headers["xi-api-key"], "xi");
  assert.equal(el.body.agent_phone_number_id, "phnum_1");
  assert.equal(el.body.to_number, "+4741232557");
  assert.equal(el.body.agent_id, "agent_3301m9z1jwtjfk7af240rzt5x0ed");
  const a = el.body.conversation_initiation_client_data.conversation_config_override.agent;
  assert.equal(a.first_message, "Hei Kari, dette er Eva, KI-sekretæren fra Orvelo. Du ba om å bli ringt. Gjelder det Berg Rør?");
  assert.match(a.prompt.prompt, /# Denne samtalen: du ringer opp/);
  assert.match(a.prompt.prompt, /send_startlenke/);
  assert.match(a.prompt.prompt, /Du ringer en som selv ba om å bli ringt/);
  assert.doesNotMatch(a.prompt.prompt, /Noen har ringt Orvelos demonummer|nummeret du ringer fra|412 32 557/);
  assert.ok(!ute.slice(forUt).some((x) => x.url.includes("Calls.json")), "ikke den gamle telefonkjeden");
  // Kommer ElevenLabs likevel innom /el/start (demonummeret som innringer), får de samme oppsett.
  const st = await (await post("/el/start", { caller_id: "+4755608323", called_number: "+4741232557" })).json();
  assert.equal(st.conversation_config_override.agent.first_message, a.first_message);
  // Verktøy i utgående samtale: kundens nummer er det som ble ringt.
  const f = await (await post("/el/verktoy/finn_firma", { navn: "Berg Rør", samtale_id: "conv_ut", innringer: "+4755608323", ringt_nummer: "+4741232557" })).json();
  assert.equal(f.brreg[0].orgnr, "912345678");
  for (const n of ["EL_DEMO_NR", "ELEVENLABS_API_KEY", "EL_TELEFON_ID", "TEST_NUMMER"]) delete env[n];
});

await test("Ring meg uten ElevenLabs-oppsett: den gamle kjeden (Petter) som før", async () => {
  const side = await (await ring.fetch(new Request("https://ring.example/"), env, {})).text();
  assert.match(side, /ringer Petter/);
});

await test("Ring meg: SMS-koden sendes via Sveve i orvelo-sekretar, ikke Twilio", async () => {
  delete env.TEST_NUMMER;
  const forUt = ute.length, forSek = tilSek.length;
  const r = await ring.fetch(new Request("https://ring.example/kode", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nummer: "98765432", samtykke: true }) }), env, {});
  assert.equal(r.status, 200);
  const k = tilSek.slice(forSek).find((x) => x.sti === "/telefon/kodesms");
  assert.ok(k && k.b.til === "+4798765432" && /^\d{4}$/.test(k.b.kode), "koden gikk til orvelo-sekretar");
  assert.equal(ute.slice(forUt).filter((x) => x.url.includes("Messages.json")).length, 0, "ingen Twilio-SMS");
});

console.log(feil ? `\n${feil} feilet` : "\nAlt OK");
process.exit(feil ? 1 : 0);
