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
const KV = { get: async (k) => lager.get(k) ?? null, put: async (k, v) => { lager.set(k, String(v)); }, delete: async (k) => { lager.delete(k); } };
lager.set("linje:+4755000001", "test-ror");
const tilSek = [];
const SEKRETAR = { fetch: async (req) => {
  const sti = new URL(req.url).pathname, b = JSON.parse(await req.text());
  tilSek.push({ sti, b });
  if (sti === "/telefon/oppsett") return Response.json({ firma: "Test Rør", instruksjoner: "Du er sekretæren til Test Rør.", forste: "Test Rør, god dag!", verktoy: [] });
  if (sti === "/telefon/verktoy") return Response.json({ res: { ok: true, info: "Sendt." }, bookinger: b.navn === "send_timeforesporsel" ? [{ hva: "befaring" }] : [], beskjeder: [] });
  if (sti === "/telefon/slutt") return Response.json({ ok: true });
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

console.log(feil ? `\n${feil} feilet` : "\nAlt OK");
process.exit(feil ? 1 : 0);
