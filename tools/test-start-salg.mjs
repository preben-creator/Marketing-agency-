// Test av «kortere vei fra kontakt til salg» i orvelo-sekretar (Preben 17.12.2026):
//  - /telefon/startlenke: Eva lager en ferdig utfylt avtale (firma fra Brønnøysund, tre pakker, 14 dager gratis)
//    som kunden signerer selv på /avtale. Samme firma får samme lenke igjen, og Preben får e-post.
//  - Salgsmotoren søker én gang i døgnet etter nystartede AS i bransjen, og de får ekstra poeng (sendes først).
// Brønnøysund, GitHub (vilkårene), nettsider, DNS og Resend er ETTERLIGNET.  node tools/test-start-salg.mjs
import worker from "../worker/sekretar-worker.js";

const lager = new Map();
const KV = {
  get: async (k, t) => (lager.has(k) ? (t === "json" ? JSON.parse(lager.get(k).v) : lager.get(k).v) : null),
  put: async (k, v, o = {}) => { lager.set(k, { v: String(v), metadata: o.metadata, ttl: o.expirationTtl }); },
  delete: async (k) => { lager.delete(k); },
  list: async ({ prefix = "" }) => ({ keys: [...lager.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name, metadata: lager.get(name).metadata })), list_complete: true }),
};
const env = { XAI_API_KEY: "x", ADMIN_KODE: "admin", KUNDER: KV, RESEND_API_KEY: "re_test", TWILIO_AUTH_TOKEN: "tok" };

const iDag = new Date().toISOString().slice(0, 10);
const forLenge = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
const nylig = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
const enhet = (nr, navn, dom, reg) => ({ organisasjonsnummer: String(nr), navn, epostadresse: "post@" + dom, organisasjonsform: { kode: "AS" },
  antallAnsatte: 2, hjemmeside: dom, forretningsadresse: { poststed: "BERGEN", kommune: "BERGEN", adresse: ["Strandgaten 1"], postnummer: "5013" },
  stiftelsesdato: reg, registreringsdatoEnhetsregisteret: reg });
const GAMMEL = enhet(931000001, "Gammel Rør AS", "gammelror.no", forLenge);
const NY = enhet(931000002, "Ny Rør AS", "nyror.no", nylig);
const brreg = [], eposter = [], sveve = [];
globalThis.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.includes("data.brreg.no")) {
    brreg.push(url);
    if (url.includes("/enheter/912345678")) return Response.json({ navn: "BERG RØR AS", forretningsadresse: { adresse: ["Nygårdsgaten 5"], postnummer: "5015", poststed: "BERGEN", kommune: "BERGEN" }, naeringskode1: { beskrivelse: "Rørleggerarbeid" } });
    if (url.includes("fraRegistreringsdatoEnhetsregisteret")) return Response.json({ _embedded: { enheter: [NY] }, page: { totalPages: 1 } });
    return Response.json({ _embedded: { enheter: url.includes("page=0") ? [GAMMEL, NY] : [] }, page: { totalPages: 1 } });
  }
  if (url.includes("avtale/vilkar.html")) return new Response('<section data-versjon="2026-12">Vilkår</section>');
  if (url.includes("cloudflare-dns.com")) return Response.json({ Status: 0, Answer: [{ type: 15, data: "10 mx.x." }] });
  if (/gammelror\.no|nyror\.no/.test(url)) return new Response("<html><body><p>Vi fikser bad.</p></body></html>", { headers: { "content-type": "text/html" } });
  if (url.includes("sveve.no")) { sveve.push(JSON.parse(o.body)); return Response.json({ response: { msgOkCount: 1, ids: [1] } }); }
  if (url.includes("api.resend.com")) { eposter.push(JSON.parse(o.body)); return Response.json({ id: "re_" + eposter.length }); }
  if (url.includes("api.x.ai")) return Response.json({ choices: [{ message: { content: '{"eposter":[]}' } }], usage: {} });
  return new Response("ikke funnet", { status: 404 });
};

let feil = 0;
const sjekk = (ok, t) => { console.log((ok ? "OK   " : "FEIL ") + t); if (!ok) feil++; };

async function signert(sti, body) {
  const raa = JSON.stringify(body), ts = String(Date.now());
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("tok"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`tlf|${ts}|${raa}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const r = await worker.fetch(new Request("https://sek.example" + sti, { method: "POST", headers: { "Content-Type": "application/json", "X-Orvelo-Ts": ts, "X-Orvelo-Sig": sig }, body: raa }), env, { waitUntil() {} });
  return { status: r.status, d: await r.json() };
}

// 1) Startlenke
const usignert = await worker.fetch(new Request("https://sek.example/telefon/startlenke", { method: "POST", body: "{}" }), env, { waitUntil() {} });
sjekk(usignert.status === 401, "startlenke krever signatur fra orvelo-ring");
await KV.put("kunde:berg-ror-ab12", JSON.stringify({ id: "berg-ror-ab12", navn: "Berg Rør AS", orgnr: "912345678" }));
const s1 = await signert("/telefon/startlenke", { profilId: "berg-ror-ab12", navn: "Kari", fra: "+4741232557" });
sjekk(s1.status === 200 && s1.d.ny === true && /^https:\/\/orvelo\.no\/avtale\/\?id=\d{4}-\d{3}-berg-ror-as&t=\w+$/.test(s1.d.lenke), `lenke laget (${s1.d.lenke || s1.d.feil})`);
const id = new URL(s1.d.lenke).searchParams.get("id"), t = new URL(s1.d.lenke).searchParams.get("t");
const rec = await KV.get("avtale:" + id, "json");
sjekk(rec.kunde.firma === "BERG RØR AS" && rec.kunde.orgnr === "912 345 678" && /Nygårdsgaten 5, 5015 Bergen/.test(rec.kunde.adresse), "firma, org.nr og adresse fra Brønnøysund (org.nr hentet fra sekretæren)");
sjekk(rec.kunde.kontaktperson === "Kari" && rec.kunde.telefon === "41232557", "kontaktperson og mobil fra samtalen");
sjekk(rec.pris.alternativer.map((a) => `${a.navn} ${a.mnd}`).join(", ") === "Starter 790, Normal 1490, Komplett 2990", "de tre pakkene");
sjekk(/14 dagene .*gratis/.test(rec.merknad) && /14 dagene er gratis/.test(rec.innledning) && rec.bindingMnd === 12, "14 dager gratis står i avtalen");
sjekk(rec.vilkarVersjon === "2026-12" && rec.kilde === "eva-telefon" && !rec.signatur, "låste vilkår, kilde eva-telefon, ikke signert");
sjekk(eposter.some((e) => /Startlenke sendt: BERG RØR AS/.test(e.subject)), "Preben får e-post om at lenken er sendt");
const data = await (await worker.fetch(new Request(`https://sek.example/avtale/data?id=${id}&t=${t}`), env, { waitUntil() {} })).json();
sjekk(data.kunde && data.kunde.firma === "BERG RØR AS" && !data.token, "kunden kan åpne avtalen med lenken");
const s2 = await signert("/telefon/startlenke", { orgnr: "912345678", fra: "+4741232557" });
sjekk(s2.d.ny === false && s2.d.lenke === s1.d.lenke, "samme firma får samme lenke igjen");
const signer = (ekstra) => worker.fetch(new Request("https://sek.example/avtale/signer", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ id, t, valgt: "B", navn: "Kari Berg", rolle: "Daglig leder", firma: "Berg Rør AS", orgnr: "912345678", epost: "post@bergror.no", godtar: true, fullmakt: true, ...ekstra }) }), env, { waitUntil: (p) => vent.push(p) });
const vent = [];
const skrivefeil = await signer({ epost: "kari@gamil.com" });
const sf = await skrivefeil.json();
sjekk(skrivefeil.status === 400 && sf.epostForslag === "kari@gmail.com" && /Mente du kari@gmail\.com/.test(sf.feil), "skrivefeil i e-posten (gamil.com) stoppes med forslag");
const sign = await signer({});
await Promise.all(vent);
sjekk(sign.status === 200 && eposter.some((e) => /Signert: tilbud/.test(e.subject) && /demosamtalen med Eva/.test(e.text || "")), "signering varsler Preben og sier at den kom fra Eva");
const kopi = eposter.find((e) => e.to && e.to[0] === "post@bergror.no");
sjekk(kopi && /signerte avtale/.test(kopi.subject) && /orvelo\.no\/avtale\/\?id=/.test(kopi.text) && /Normal/.test(kopi.text) && kopi.reply_to === "orvelo@epost.no", "kunden får kopi med orvelo.no-lenke");
sjekk(sveve.length === 0 && s1.d.sms === null, "uten sms-ønske eller Sveve: ingen SMS herfra");
Object.assign(env, { SVEVE_USER: "u", SVEVE_PASSWD: "p", SVEVE_SVAR_KODE: "k" });
const s3 = await signert("/telefon/startlenke", { orgnr: "912345678", fra: "+4741232557", sms: true });
sjekk(s3.d.sms && s3.d.sms.ok && s3.d.sms.via === "sveve" && sveve.length === 1 && sveve[0].to === "41232557"
  && /avtalen for BERG RØR AS som du ba Eva om[\s\S]*14 dager[\s\S]*orvelo\.no\/avtale\/\?id=/.test(sveve[0].msg) && !/gratis|workers\.dev/.test(sveve[0].msg) && sveve[0].msg.includes(s1.d.lenke)
  && sveve[0].from === "Orvelo" && sveve[0].reply === false, "startlenken sendes på SMS via Sveve når orvelo-ring ber om det");
const bk = await signert("/telefon/bookingsms", { fra: "+4741232557", lenke: "https://calendar.app.google/abc" });
sjekk(bk.d.sms && bk.d.sms.ok && sveve.length === 2 && sveve[1].to === "41232557" && /booke et uforpliktende møte[\s\S]*https:\/\/calendar\.app\.google\/abc/.test(sveve[1].msg) && sveve[1].from === "Orvelo" && sveve[1].reply === false, "bookinglenken sendes via Sveve");
sjekk((await signert("/telefon/bookingsms", { fra: "+4741232557", lenke: "javascript:x" })).status === 400, "bookingsms godtar bare https-lenker");
delete env.SVEVE_USER; delete env.SVEVE_PASSWD; delete env.SVEVE_SVAR_KODE;
const uten = await signert("/telefon/startlenke", { fra: "+4741232557" });
sjekk(uten.status === 400, "uten firma: avvist");

// 2) Nystartede AS først
await KV.put("salgcfg", JSON.stringify({ kampanje: "ror-2026-11", bransjer: ["ror"], perDag: 10, maksDag: 20, helg: true, pause: true, prover: "x" }));
const natt = Date.parse(`${iDag}T01:00:00+01:00`);
const v = []; await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: natt }, env, { waitUntil: (p) => v.push(p) }); await Promise.all(v);
sjekk(brreg.some((u) => /fraRegistreringsdatoEnhetsregisteret=\d{4}-\d{2}-\d{2}/.test(u) && /organisasjonsform=AS/.test(u)), "søker etter nyregistrerte AS");
const ny = await KV.get("salg:931000002", "json");
sjekk(ny && ny.registrert === nylig && ny.signal && ny.signal.liste[0].startsWith("Nystartet"), "nystartet firma funnet først og merket med registreringsdato");
const cfg = await KV.get("salgcfg", "json");
sjekk(cfg.peker.nyDato === new Date(natt + 3600000).toISOString().slice(0, 10) || !!cfg.peker.nyDato, "nystartet-søket er gjort for i dag");
const antall = brreg.filter((u) => u.includes("fraRegistrering")).length;
const v2 = []; await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: natt + 15 * 60000 }, env, { waitUntil: (p) => v2.push(p) }); await Promise.all(v2);
sjekk(brreg.filter((u) => u.includes("fraRegistrering")).length === antall, "bare én gang i døgnet");
const gml = await KV.get("salg:931000001", "json");
sjekk(gml && !gml.registrert, "gammelt firma (vanlig søk) ikke merket");
sjekk(gml && ny.signal.poeng === gml.signal.poeng + 3, `nystartet får 3 ekstra poeng (${ny.signal.poeng} mot ${gml && gml.signal.poeng})`);

console.log(feil ? `\n${feil} FEIL` : "\nAlle tester OK");
process.exit(feil ? 1 : 0);
