// Tester retting på SMS med ekte tekst-KI (Gemini) og ekte Kartverket: realistiske svar fra kunder, uten å sende SMS eller e-post.
//   GEMINI_API_KEY=... NODE_USE_ENV_PROXY=1 node tools/test-sms-retting-ekte.mjs
import { readFileSync } from "node:fs";
const demo = JSON.parse(readFileSync(new URL("./demo-profiler.json", import.meta.url)));
const lager = new Map();
const KV = { get: async (k, t) => (lager.has(k) ? (t === "json" ? JSON.parse(lager.get(k)) : lager.get(k)) : null),
  put: async (k, v) => { lager.set(k, String(v)); }, delete: async (k) => { lager.delete(k); },
  list: async ({ prefix = "" } = {}) => ({ keys: [...lager.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) };
const ekte = globalThis.fetch, eposter = [];
globalThis.fetch = async (u, init) => {
  const url = String(u.url || u);
  if (/generativelanguage|geonorge/.test(url)) return ekte(u, init);
  eposter.push({ url, body: init && init.body }); // e-post/SMS sendes ikke
  return Response.json({});
};
const sek = (await import("../worker/sekretar-worker.js")).default;
const { twilioSignatur } = await import("../worker/sekretar-worker.js");
const env = { KUNDER: KV, GEMINI_API_KEY: process.env.GEMINI_API_KEY, TWILIO_AUTH_TOKEN: "t", SMS_PA: "ja", SMS_SVAR_NR: "+4740000000", SMS_TEST_NUMMER: "+4791234567", VARSEL_EPOST: "x@example.com" };
await KV.put("kunde:test-ror", JSON.stringify({ ...demo["demo-rorlegger"], id: "test-ror", adresse: "Kokstadvegen 23, 5257 Kokstad", kommune: "Bergen" }));
await KV.put("chat:test-ror", JSON.stringify({ varselEpost: "firma@example.com" }));
const ctx = { waitUntil: () => {} };
const CASES = [
  // [hørt navn, hørt adresse, sak, kundens svar, forventet navn, forventet adresse (del), forventet alt_ok]
  ["Kåre Bjørkvik", "Florvågvegen 12, Askøy", "Lekkasje under kjøkkenvasken", "Det er Bjørsvik, ikke Bjørkvik", "Kåre Bjørsvik", "Florvågvegen 12", false],
  ["Åse Gjellheim", "Solheimslien 47", "Befaring bad", "Mjeldheim med M", "Åse Mjeldheim", "Solheimslien 47", false],
  ["Ragnar Sæter", "Nesttunbrekka 62", "Nytt sluk", "Sæther med h. Ellers riktig", "Ragnar Sæther", "Nesttunbrekka 62", false],
  ["Jonas Bø", "Myrdalsvegen 33, Åsane", "Varmtvannsbereder", "Stemmer!", "Jonas Bø", "Myrdalsvegen 33", true],
  ["Marte Helleland", "Morvikli 31, Åsane", "Tett avløp", "Adressen er Morviklien 31", "Marte Helleland", "Morviklien 31", false],
  ["Liv Møller", "Krokstølsvegen 7", "Befaring", "jeg heter Siv. og det er krokstølsvegen 17 laksevåg", "Siv Møller", "Krokstølsvegen 17", false],
  ["Kristian Helgø", "Håsteinsgata 4", "Lekkasje", "Kristian Høgås. Hasteinsgata 4 er riktig", "Kristian Høgås", "Håsteinsgata 4", false],
  ["Ole Hansen", "Kalfarveien 10", "Bytte kran", "Navnet er riktig, men det er kalfarveien 12", "Ole Hansen", "Kalfarveien 12", false],
  ["Ole Hansen", "Kalfarveien 10", "Bytte kran", "Kan dere heller komme på fredag?", "Ole Hansen", "Kalfarveien 10", false],
  ["Tine Mørk", "Sandviksveien 2", "Dusjkabinett", "Stine, ikke Tine", "Stine Mørk", "Sandviksveien 2", false],
  ["Per Olsen", "Fjellveien 8", "Lekkasje", "ok takk", "Per Olsen", "Fjellveien 8", true],
];
let ok = 0, n = 0;
for (const [i, [navn, adr, sak, svar, fNavn, fAdr, fOk]] of CASES.entries()) {
  const k = "k" + i, mobil = "+4791234567";
  await KV.put("chatinnboks:test-ror", JSON.stringify([{ k, navn, adresse: adr, beskjed: sak, mobil, tid: new Date().toISOString() }]));
  const nk = "rsvar:" + Buffer.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("svar|" + mobil)))).toString("hex").slice(0, 24);
  await KV.put(nk, JSON.stringify({ id: "test-ror", k, n: 0 }));
  const adrUrl = "https://sek.example/twilio/sms", felt = { From: mobil, Body: svar };
  const t0 = Date.now();
  const r = await sek.fetch(new Request(adrUrl, { method: "POST", body: new URLSearchParams(felt), headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": await twilioSignatur("t", adrUrl, felt) } }), env, ctx);
  const xml = await r.text(), rad = JSON.parse(lager.get("chatinnboks:test-ror"))[0];
  const riktig = rad.navn === fNavn && String(rad.adresse).includes(fAdr) && (fOk ? /stemmer alt/.test(xml) : !/stemmer alt/.test(xml));
  n++; if (riktig) ok++;
  console.log(`${riktig ? "OK  " : "FEIL"} «${svar}» -> ${rad.navn} | ${rad.adresse} | ${(Date.now() - t0) / 1000}s\n      SMS tilbake: ${xml.replace(/<[^>]+>/g, "").trim()}`);
}
console.log(`\n${ok} av ${n} riktig`);
