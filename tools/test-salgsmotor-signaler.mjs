// Test av adressesjekk og kjøpssignaler i salgsmotoren (15.12.2026, ideer fra Sellbird):
//  - domener som ikke finnes eller ikke tar imot e-post får aldri demo, e-poster eller sending
//  - DNS som ikke svarer stopper ikke firmaet (sjekkes igjen før første sending)
//  - forsiden leses for kjøpssignaler (døgnvakt, ingen nettbooking, ingen chat, telefon), og de med flest poeng skrives og sendes først
// Enhetsregisteret, DNS, nettsider, Grok og Resend er ETTERLIGNET.  node tools/test-salgsmotor-signaler.mjs
import worker from "../worker/sekretar-worker.js";

const lager = new Map();
const KV = {
  get: async (k, t) => (lager.has(k) ? (t === "json" ? JSON.parse(lager.get(k).v) : lager.get(k).v) : null),
  put: async (k, v, o = {}) => { lager.set(k, { v: String(v), metadata: o.metadata, ttl: o.expirationTtl }); },
  delete: async (k) => { lager.delete(k); },
  list: async ({ prefix = "" }) => ({ keys: [...lager.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name, metadata: lager.get(name).metadata })), list_complete: true }),
};
const env = { XAI_API_KEY: "x", ADMIN_KODE: "admin", KUNDER: KV, DEMO_KODE: "felles", RESEND_API_KEY: "re_test" };
lager.set("salgcfg", { v: JSON.stringify({ kampanje: "ror-2026-11", bransjer: ["ror"], perDag: 10, maksDag: 20, helg: true, pause: false, pauseTil: "", prover: "x" }) });

const enhet = (nr, navn, dom) => ({ organisasjonsnummer: String(nr), navn, epostadresse: "post@" + dom, organisasjonsform: { kode: "AS" },
  antallAnsatte: 5, hjemmeside: dom, forretningsadresse: { poststed: "BERGEN", kommune: "BERGEN" }, stiftelsesdato: "2015-01-01" });
// a = vanlig side, b = døgnvakt uten booking/chat (best), c = har chatbot og booking (dårligst), d = domenet finnes ikke,
// e = null MX, f = DNS svarer ikke, g = ingen MX men A-post
const FIRMA = { a: 930000001, b: 930000002, c: 930000003, d: 930000004, e: 930000005, f: 930000006, g: 930000007 };
const ENHETER = Object.entries(FIRMA).map(([k, nr]) => enhet(nr, `Rør ${k.toUpperCase()} AS`, `ror${k}.no`));
const SIDER = {
  "rora.no": "<html><body><h1>Rør A</h1><p>Vi fikser bad.</p><a href='/bestill-time'>Bestill time</a></body></html>",
  "rorb.no": "<html><body><h1>Rør B</h1><p>Døgnvakt for lekkasjer. Ring <a href='tel:+4755112233'>55 11 22 33</a></p></body></html>",
  "rorc.no": "<html><body><h1>Rør C</h1><p>Book time online. Vår chatbot svarer.</p><script src='https://embed.tawk.to/x'></script></body></html>",
  "rorg.no": "<html><body><h1>Rør G</h1><p>Vi fikser bad.</p></body></html>",
};
const eposter = [], dns = [];
globalThis.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.includes("data.brreg.no")) return Response.json({ _embedded: { enheter: url.includes("page=0") ? ENHETER : [] }, page: { totalPages: 1 } });
  if (url.includes("cloudflare-dns.com")) {
    const q = new URL(url).searchParams, navn = q.get("name"), type = q.get("type");
    dns.push(navn + " " + type);
    if (navn === "rord.no") return Response.json({ Status: 3 });
    if (navn === "rore.no") return Response.json({ Status: 0, Answer: [{ type: 15, data: "0 ." }] });
    if (navn === "rorf.no") return new Response("feil", { status: 503 });
    if (navn === "rorg.no") return Response.json({ Status: 0, Answer: type === "A" ? [{ type: 1, data: "1.2.3.4" }] : [] });
    return Response.json({ Status: 0, Answer: [{ type: 15, data: "10 mx." + navn + "." }] });
  }
  const side = Object.keys(SIDER).find((d) => url.includes(d));
  if (side) return new Response(SIDER[side], { headers: { "content-type": "text/html" } });
  if (/ror[a-g]\.no/.test(url)) return new Response("ikke funnet", { status: 404 });
  if (url.includes("api.x.ai")) {
    const sys = JSON.parse(o.body).messages[0].content;
    const svar = sys.includes("e-postserie")
      ? { eposter: [1, 2, 3, 4].map((n) => ({ emne: n === 1 ? "Kunder som ringer" : "Sv: Kunder som ringer", tekst: n === 1 ? "Hei,\n\nDemo:\n{DEMO}" : n === 3 ? "Prat: {BOOK}" : `Tekst ${n}.` })) }
      : { navn: "Rør AS", kortnavn: "Rør", bransje: "rørlegger", type: "oppdrag", tjenester: [], apent: {}, usikkert: [] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(svar) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } });
  }
  if (url.includes("api.resend.com")) { eposter.push(JSON.parse(o.body)); return Response.json({ id: "re_" + eposter.length }); }
  if (url.includes("formsubmit") || url.includes("vilkar")) return new Response("<p>ok</p>", { headers: { "content-type": "text/html" } });
  throw new Error("uventet kall: " + url);
};

let feil = 0;
const sjekk = (ok, t) => { console.log((ok ? "OK   " : "FEIL ") + t); if (!ok) feil++; };
const oslo = (dato, kl) => Date.parse(`${dato}T${kl}:00+01:00`);
const cron = async (ms) => { const v = []; await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: ms }, env, { waitUntil: (p) => v.push(p) }); await Promise.all(v); };
const firma = (k) => KV.get("salg:" + FIRMA[k], "json");

// Natt: første runde finner og sjekker, skriver de tre beste
await cron(oslo("2026-12-16", "01:00"));
const etter1 = Object.fromEntries(await Promise.all(Object.keys(FIRMA).map(async (k) => [k, await firma(k)])));
sjekk(etter1.d.status === "feil" && /finnes ikke/.test(etter1.d.adresse.grunn), "domene som ikke finnes: stoppet");
sjekk(etter1.e.status === "feil" && /tar ikke imot/.test(etter1.e.adresse.grunn), "null MX: stoppet");
sjekk(etter1.f.status !== "feil" && etter1.f.adresse.ok === null, "DNS svarer ikke: ikke stoppet, merket ukjent");
sjekk(etter1.b.signal.poeng > etter1.a.signal.poeng && etter1.a.signal.poeng > etter1.c.signal.poeng, `poeng: B ${etter1.b.signal.poeng} > A ${etter1.a.signal.poeng} > C ${etter1.c.signal.poeng}`);
sjekk(etter1.b.signal.liste.some((x) => /døgnvakt/i.test(x)) && etter1.b.signal.liste.includes("Ingen nettbooking"), "B: døgnvakt og ingen nettbooking funnet");
sjekk(etter1.c.signal.liste.some((x) => /KI\/chatbot/.test(x)) && etter1.c.signal.liste.includes("Har allerede nettbooking"), "C: chatbot og nettbooking funnet");
sjekk(etter1.b.status === "klar" && etter1.c.status === "funnet", "de med flest poeng skrives først (B klar, C venter)");
sjekk(!etter1.d.eposter.length && !etter1.e.eposter.length, "stoppede firmaer får ingen demo eller e-poster");
sjekk(lager.get("salg:" + FIRMA.b).metadata.p === etter1.b.signal.poeng, "poengene ligger i listen (metadata p)");

// Resten av natten: alle gyldige blir skrevet
for (const kl of ["01:15", "01:30", "01:45", "02:00"]) await cron(oslo("2026-12-16", kl));
sjekk((await firma("c")).status === "klar", "C blir også skrevet etter hvert");
sjekk((await firma("g")).adresse.ok === true && (await firma("g")).status === "klar", "ingen MX men A-post: godtatt");
sjekk((await firma("d")).status === "feil" && (await firma("e")).status === "feil", "stoppede forblir stoppet");

// Dag: den med flest poeng (B) sendes først
await cron(oslo("2026-12-16", "08:00"));
sjekk(eposter.length >= 1 && eposter[0].to[0] === "post@rorb.no", `første e-post går til B (${eposter.map((e) => e.to[0]).join(", ")})`);
sjekk(!eposter.some((e) => /rord|rore/.test(e.to[0])), "ingen e-post til ugyldige domener");

// Firma skrevet før adressesjekken fantes: sjekkes før første sending
await KV.put("salg:930000099", JSON.stringify({ orgnr: "930000099", navn: "Gammel AS", epost: "post@rord.no", fag: "ror", status: "klar", steg: 0, eposter: [{ emne: "x", tekst: "y" }, {}, {}, {}], logg: [] }), { metadata: { s: "klar", b: "ror", p: 99 } });
await cron(oslo("2026-12-17", "08:00"));
const gammel = await KV.get("salg:930000099", "json");
sjekk(gammel.status === "feil" && !eposter.some((e) => e.to[0] === "post@rord.no"), "gammelt firma med ugyldig domene sjekkes og sendes ikke");

console.log(feil ? `\n${feil} FEIL` : "\nAlle tester OK");
process.exit(feil ? 1 : 0);
