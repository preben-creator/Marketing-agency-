// Tester «Gi ledig nummer» i /lag (del 4): velger et Twilio-nummer som ikke er demo og ikke brukt av en annen kunde,
// importerer det i ElevenLabs bare én gang, kobler det til telefon-Eva, og gir samme nummer igjen til samme kunde.
//   node tools/test-ledig-nummer.mjs
import assert from "node:assert/strict";
import { ledigNummer } from "../worker/sekretar-worker.js";

const lager = new Map();
const KV = { get: async (k) => (lager.has(k) ? lager.get(k) : null), put: async (k, v) => lager.set(k, v), delete: async (k) => lager.delete(k) };
const env = { KUNDER: KV, TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", ELEVENLABS_API_KEY: "el" };

const elNumre = [{ phone_number: "+4755608323", phone_number_id: "phnum_demo" }];
const kall = [];
const svar = (d, status = 200) => ({ ok: status < 300, status, json: async () => d, text: async () => JSON.stringify(d) });
const f = async (url, o = {}) => {
  kall.push(`${o.method || "GET"} ${url}`);
  if (url.includes("api.twilio.com")) return svar({ incoming_phone_numbers: ["+4755608335", "+4755608323", "+4755608333", "+4755608334", "+15551234567"].map((phone_number) => ({ phone_number })) });
  if (url.endsWith("/v1/convai/phone-numbers") && (o.method || "GET") === "GET") return svar(elNumre);
  if (url.endsWith("/v1/convai/phone-numbers") && o.method === "POST") {
    const b = JSON.parse(o.body);
    assert.equal(b.provider, "twilio"); assert.equal(b.sid, "AC1");
    const ny = { phone_number: b.phone_number, phone_number_id: "phnum_" + b.phone_number.slice(-4) };
    elNumre.push(ny); return svar(ny);
  }
  if (/\/v1\/convai\/phone-numbers\/phnum_/.test(url) && o.method === "PATCH") { assert.equal(JSON.parse(o.body).agent_id, "agent_3301m9z1jwtjfk7af240rzt5x0ed"); return svar({}); }
  throw new Error("uventet kall " + url);
};

lager.set("linje:+4755608333", "annen-kunde");
let d = await ledigNummer(env, "test-ror", f);
assert.equal(d.nummer, "+4755608334", "hopper over demo, utenlandske og numre en annen kunde har");
assert.equal(d.ledigeIgjen, 1);
assert.ok(kall.some((k) => k.startsWith("POST") && k.endsWith("/v1/convai/phone-numbers")));
console.log("OK   første ledige nummer valgt og importert i ElevenLabs");

lager.set("linje:+4755608334", "test-ror");
kall.length = 0;
d = await ledigNummer(env, "test-ror", f);
assert.equal(d.nummer, "+4755608334", "samme kunde får samme nummer igjen");
assert.ok(!kall.some((k) => k.startsWith("POST")), "importeres ikke to ganger");
console.log("OK   samme kunde får samme nummer, ingen ny import");

lager.set("linje:+4755608335", "tredje");
await assert.rejects(ledigNummer(env, "fjerde", f), /Ingen ledige numre/);
console.log("OK   tydelig feil når alle numre er brukt");

await assert.rejects(ledigNummer({ ...env, ELEVENLABS_API_KEY: "" }, "x", f), /ELEVENLABS_API_KEY/);
console.log("OK   tydelig feil uten ElevenLabs-nøkkel");
