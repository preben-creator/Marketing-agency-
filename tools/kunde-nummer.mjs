// Eget telefonnummer til en ny kunde: kjøp (valgfritt) et norsk Twilio-nummer, legg det inn i ElevenLabs og koble det
// til telefonagenten Eva. Etterpå svarer Eva på nummeret for den kunden som har nummeret i /lag (del 4, telefon).
//
// Kjøres helst fra GitHub: Actions → «Nytt kundenummer» → Run workflow (nøklene ligger som GitHub-secrets).
// Lokalt:
//   TWILIO_ACCOUNT_SID=… TWILIO_AUTH_TOKEN=… ELEVENLABS_API_KEY=… node tools/kunde-nummer.mjs finn             ledige norske numre (koster ingenting)
//   … node tools/kunde-nummer.mjs kjop  --kunde <kunde-id>                kjøper det første ledige nummeret (ca. 3,90 $/mnd) og kobler det
//   … node tools/kunde-nummer.mjs koble --nummer +47XXXXXXXX --kunde <kunde-id>   nummer du alt har i Twilio
//   … node tools/kunde-nummer.mjs liste                                   numrene som er koblet til Eva
//
// Valgfritt: EL_AGENT_ID (standard telefonagenten), TWILIO_BUNDLE (norsk regulatorisk pakke), TWILIO_ADRESSE (AddressSid).
// Skriptet rører ikke KV: sett nummeret på kunden i /lag etterpå, ellers sier Eva «teknisk problem» på nummeret.

import { appendFileSync } from "node:fs";

const SID = process.env.TWILIO_ACCOUNT_SID, TOKEN = process.env.TWILIO_AUTH_TOKEN, EL = process.env.ELEVENLABS_API_KEY;
const AGENT = process.env.EL_AGENT_ID || "agent_3301m9z1jwtjfk7af240rzt5x0ed";
const BUNDLE = process.env.TWILIO_BUNDLE || "BUdd655327795f512f9af1153e2135a896"; // godkjent 27.11.2026

const arg = (navn) => { const i = process.argv.indexOf("--" + navn); return i > 0 ? process.argv[i + 1] || "" : ""; };
const [handling = "finn"] = process.argv.slice(2).filter((a, i, l) => !a.startsWith("--") && !(l[i - 1] || "").startsWith("--"));

export function rensNummer(v) {
  const d = String(v || "").replace(/[^\d+]/g, "").replace(/^00/, "+");
  if (/^\+47\d{8}$/.test(d)) return d;
  if (/^47\d{8}$/.test(d)) return "+" + d;
  if (/^\d{8}$/.test(d)) return "+47" + d;
  return "";
}
export const rensKunde = (v) => (/^[a-z0-9-]{1,80}$/.test(String(v || "")) ? String(v) : "");

async function twilio(sti, metode = "GET", form) {
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/${sti}`, {
    method: metode, headers: { Authorization: "Basic " + Buffer.from(`${SID}:${TOKEN}`).toString("base64"), ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Twilio ${metode} ${sti}: ${r.status} ${d.message || ""}`);
  return d;
}
async function el(sti, metode = "GET", body) {
  const r = await fetch("https://api.elevenlabs.io" + sti, { method: metode, headers: { "xi-api-key": EL, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`ElevenLabs ${metode} ${sti}: ${r.status} ${t.slice(0, 400)}`);
  return t ? JSON.parse(t) : {};
}

function oppsummer(md) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
}

async function koble(nummer, kunde) {
  const finnes = (await el("/v1/convai/phone-numbers")).find((p) => p.phone_number === nummer);
  const id = finnes ? finnes.phone_number_id
    : (await el("/v1/convai/phone-numbers", "POST", { provider: "twilio", phone_number: nummer, label: `Kunde ${kunde}`.slice(0, 60), sid: SID, token: TOKEN })).phone_number_id;
  await el(`/v1/convai/phone-numbers/${id}`, "PATCH", { agent_id: AGENT });
  console.log(`Koblet ${nummer} til Eva (${id}).`);
  console.log(`Neste steg: åpne /lag for «${kunde}», del 4 (telefon), skriv ${nummer} og lagre. Ring nummeret og hør at Eva svarer med firmanavnet.`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const fs = await import("node:fs");
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Nytt kundenummer\n\n- Nummer: **${nummer}**\n- Kunde: \`${kunde}\`\n- Koblet til Eva i ElevenLabs: ja\n\n**Neste steg:** skriv nummeret inn i /lag (del 4) for kunden, og ring det for å teste.\n`);
  }
}

async function main() {
  if (!EL) throw new Error("Mangler ELEVENLABS_API_KEY.");
  if (handling === "liste") {
    const linjer = (await el("/v1/convai/phone-numbers")).map((p) => `${p.phone_number} ${p.label || ""} → ${(p.assigned_agent && p.assigned_agent.agent_name) || "(ingen agent)"}`);
    linjer.forEach((l) => console.log(l));
    oppsummer(`## Numre koblet i ElevenLabs\n\n${linjer.map((l) => "- " + l).join("\n")}\n`);
    return;
  }
  if (!SID || !TOKEN) throw new Error("Mangler TWILIO_ACCOUNT_SID eller TWILIO_AUTH_TOKEN.");
  if (handling === "finn" || handling === "kjop") {
    // Twilio har ofte ingen norske numre på lager (404 på typen). Prøv lokal, nasjonal og mobil.
    let ledige = [];
    for (const type of ["Local", "National", "Mobile"]) {
      try {
        const d = await twilio(`AvailablePhoneNumbers/NO/${type}.json?VoiceEnabled=true&PageSize=5`);
        ledige = (d.available_phone_numbers || []).map((n) => n.phone_number);
      } catch (e) { if (!/: 404 /.test(e.message)) throw e; }
      if (ledige.length) break;
    }
    if (!ledige.length) {
      const tekst = "Twilio har ingen ledige norske numre å kjøpe direkte nå (Twilio-nøklene virker). Bestill nummeret i Twilio Console → Phone Numbers → Buy a number → «Can't find a number?» (Norge, Local, samme bundle som demonummeret). Når det er levert: kjør workflowen igjen med handling «koble», nummeret og kunde-id.";
      oppsummer(`## Nytt kundenummer\n\n${tekst}\n`);
      throw new Error(tekst);
    }
    if (handling === "finn") { console.log("Ledige:", ledige.join(", ")); oppsummer(`## Ledige norske numre\n\n${ledige.join("\n\n")}\n`); return; }
    const kunde = rensKunde(arg("kunde"));
    if (!kunde) throw new Error("Skriv kunde-id med --kunde (små bokstaver, tall og bindestrek).");
    const adresse = process.env.TWILIO_ADRESSE || ((await twilio("Addresses.json")).addresses || [])[0]?.sid;
    if (!adresse) throw new Error("Fant ingen adresse i Twilio-kontoen. Sett TWILIO_ADRESSE.");
    const kjopt = await twilio("IncomingPhoneNumbers.json", "POST", { PhoneNumber: ledige[0], BundleSid: BUNDLE, AddressSid: adresse, FriendlyName: `Orvelo ${kunde}`.slice(0, 64) });
    console.log("Kjøpt:", kjopt.phone_number);
    return koble(kjopt.phone_number, kunde);
  }
  if (handling === "koble") {
    const nummer = rensNummer(arg("nummer")), kunde = rensKunde(arg("kunde"));
    if (!nummer || !kunde) throw new Error("Bruk: koble --nummer +47XXXXXXXX --kunde <kunde-id>");
    return koble(nummer, kunde);
  }
  throw new Error("Ukjent handling. Bruk finn, kjop, koble eller liste.");
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
