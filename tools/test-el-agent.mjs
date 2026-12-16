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
const SEKRETAR = { fetch: async (req) => {
  const sti = new URL(req.url).pathname, b = JSON.parse(await req.text());
  tilSek.push({ sti, b });
  if (sti === "/telefon/oppsett") return Response.json({ firma: "Test Rør", instruksjoner: "Du er sekretæren til Test Rør.", forste: "Test Rør, god dag!", verktoy: [] });
  if (sti === "/telefon/verktoy") return Response.json({ res: { ok: true, info: "Sendt." }, bookinger: b.navn === "send_timeforesporsel" ? [{ hva: "befaring" }] : [], beskjeder: [] });
  if (sti === "/telefon/slutt") return Response.json({ ok: true });
  if (sti === "/telefon/firmasok") return Response.json({ treff: [{ orgnr: "912345678", navn: "BERG RØR AS", sted: "Bergen", fag: "rørlegger" }] });
  if (sti === "/telefon/lagdemo") return Response.json({ profil: { id: "berg-ror-ab12", navn: "Berg Rør AS", kortnavn: "Berg Rør", bransje: "rørlegger", apentTekst: "07–16" } });
  if (sti === "/telefon/varsel") return Response.json({ via: "resend" });
  return Response.json({ feil: "?" }, { status: 404 });
} };
const env = { KUNDER: KV, SEKRETAR, TWILIO_AUTH_TOKEN: "t", TWILIO_ACCOUNT_SID: "AC", TWILIO_FROM: "+4755608323", OPENAI_API_KEY: "o", EL_HEMMELIG: "hemmelig" };
const venter = [];
const post = (sti, body, headers = { "X-Orvelo-El": "hemmelig" }) =>
  ring.fetch(new Request("https://ring.example" + sti, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), env, { waitUntil: (pr) => venter.push(pr) });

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

console.log(feil ? `\n${feil} feilet` : "\nAlt OK");
process.exit(feil ? 1 : 0);
