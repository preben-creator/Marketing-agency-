// ElevenLabs Agents som telefonsekretær (test 15.12, Preben: «Test ElevenLabs Agents»).
// ElevenLabs styrer selve samtalen: hørsel (Scribe), turtaking, avbryting og stemme. Vi gir bare hjernen det samme
// som Petter har i dag: instruksjonene og verktøyene fra orvelo-sekretar (/telefon/oppsett, /telefon/verktoy, /telefon/slutt).
//
// Tre adresser på orvelo-ring:
//   POST /el/start              ElevenLabs spør før samtalen (Twilio-personalisering): hvilket firma, instruksjoner og første replikk.
//   POST /el/verktoy/<navn>     ElevenLabs kaller et verktøy (finn ledige tider, book, beskjed, sjekk navn/adresse …).
//   POST /el/slutt              Etter samtalen (post-call webhook): utskrift og sammendrag til firmaet, som etter vanlige samtaler.
// Sikkerhet: /el/start og /el/verktoy krever headeren X-Orvelo-El = EL_HEMMELIG. /el/slutt krever ElevenLabs-signaturen
// (EL_WEBHOOK_HEMMELIG, HMAC-SHA256), eller samme header når signaturhemmeligheten ikke er satt.
// Hvilket firma: linje:<nummeret som ble ringt> i KV (som vanlige telefonlinjer), ellers EL_KUNDE (kunde-id for testnummeret).

import { finnLinje, tilSekretar, SPRAK_REGEL } from "./ringeagent-worker.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});

// Regler som gjelder ElevenLabs (den gjør turtaking og avbryting selv, så våre egne regler om det tas ikke med).
export const EL_TILLEGG = `# Telefon
- Du snakker i telefon. Hold hvert svar til én eller to korte setninger, og still bare ett spørsmål om gangen.
- Når samtalen er ferdig og du har sagt ha det, avslutt samtalen med verktøyet end_call.
- Verktøyene heter det samme som i instruksjonene over. Feltet «mobil» kan du la stå tomt: da brukes nummeret de ringer fra.
- Klokkeslett skriver du med «klokken» og sifre, aldri med tallord: «klokken 7», «klokken 11», «klokken 15», «halv 8», «kvart over 10». Skriv aldri «elleve», «sju» eller «kl.» (stemmen uttaler tallordene feil, Preben 16.12: «elevende»).
- Etternavn: Når kunden staver, si bokstavene du hørte tilbake én gang («H, I, L, L, E, R, E, N, stemmer det?»), og kjør sjekk_navn på det de stavet. Gir sjekk_navn et forslag, spør om forslaget.
- Sier kunden «nei» til navnet, gå aldri videre med det samme navnet. Be dem stave etternavnet rolig, én bokstav om gangen. Etter to forsøk sier du: «Navnet står på SMS-en du får, så kan du rette det der», og skriver navnet med «(usikker)».`;

async function hvilkenKunde(env, til) {
  return (await finnLinje(env, til)) || (/^[a-z0-9-]{1,80}$/.test(env.EL_KUNDE || "") ? env.EL_KUNDE : "");
}

function sjekkHeader(request, env) {
  return !!env.EL_HEMMELIG && request.headers.get("X-Orvelo-El") === env.EL_HEMMELIG;
}

// Byggeklosser for agenten (tools/el-agent.mjs bruker dem når agenten lages eller oppdateres).
export function elPrompt(o) {
  return `${o.instruksjoner}\n\n${SPRAK_REGEL}\n\n${EL_TILLEGG}`;
}

// Verktøy i OpenAI-format (fra /telefon/oppsett) -> ElevenLabs webhook-verktøy mot /el/verktoy/<navn>.
export function elVerktoy(verktoy, base, hemmelig) {
  return verktoy.filter((v) => v.name !== "legg_paa").map((v) => {
    const props = {};
    for (const [k, p] of Object.entries((v.parameters && v.parameters.properties) || {})) {
      props[k] = { type: ["string", "number", "integer", "boolean"].includes(p.type) ? p.type : "string", description: String(p.description || k).slice(0, 500) };
    }
    props.samtale_id = { type: "string", dynamic_variable: "system__conversation_id" };
    props.innringer = { type: "string", dynamic_variable: "system__caller_id" };
    props.ringt_nummer = { type: "string", dynamic_variable: "system__called_number" };
    return {
      type: "webhook", name: v.name, description: String(v.description || v.name).slice(0, 1000),
      response_timeout_secs: 20,
      api_schema: {
        url: `${base}/el/verktoy/${v.name}`, method: "POST",
        request_headers: { "X-Orvelo-El": hemmelig },
        request_body_schema: { type: "object", description: `Argumenter til ${v.name}`, properties: props,
          required: (v.parameters && v.parameters.required || []).filter((r) => props[r]) },
      },
    };
  });
}

async function verifiserSignatur(env, request, body) {
  const sig = request.headers.get("ElevenLabs-Signature") || "";
  const t = (sig.match(/t=(\d+)/) || [])[1], v0 = (sig.match(/v0=([0-9a-f]+)/) || [])[1];
  if (!t || !v0 || Math.abs(Date.now() / 1000 - Number(t)) > 1800) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(env.EL_WEBHOOK_HEMMELIG), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("") === v0;
}

export async function elRute(request, env, url, ctx) {
  const p = url.pathname;
  if (request.method !== "POST") return json({ feil: "Bruk POST." }, 405);

  if (p === "/el/start") {
    if (!sjekkHeader(request, env)) return json({ feil: "Ikke tillatt" }, 401);
    const b = await request.json().catch(() => ({}));
    const kunde = await hvilkenKunde(env, b.called_number);
    if (!kunde) return json({ dynamic_variables: { firma: "" }, conversation_config_override: { agent: {
      first_message: "God dag! Beklager, vi har et teknisk problem akkurat nå. Prøv å ringe igjen om litt.",
      prompt: { prompt: "Si bare at det er et teknisk problem, og avslutt samtalen med end_call." } } } });
    const o = await tilSekretar(env, "/telefon/oppsett", { kunde, fra: b.caller_id }).catch(() => null);
    if (!o || !o.instruksjoner) return json({ feil: "Fant ikke sekretæren" }, 502);
    return json({
      type: "conversation_initiation_client_data",
      dynamic_variables: { firma: o.firma || "" },
      conversation_config_override: { agent: { first_message: o.forste, language: "no", prompt: { prompt: elPrompt(o) } } },
    });
  }

  const m = p.match(/^\/el\/verktoy\/([a-z_]{2,40})$/);
  if (m) {
    if (!sjekkHeader(request, env)) return json({ feil: "Ikke tillatt" }, 401);
    const b = await request.json().catch(() => ({}));
    const { samtale_id: sid, innringer: fra, ringt_nummer: til, ...args } = b;
    const kunde = await hvilkenKunde(env, til);
    if (!kunde) return json({ feil: "Ukjent linje" });
    try {
      const d = await tilSekretar(env, "/telefon/verktoy", { kunde, fra, navn: m[1], args });
      // Husk det som ble booket og sendt til samtalen er ferdig (sikkerhetsnettet i /telefon/slutt trenger det).
      if (env.KUNDER && sid && /^[\w-]{4,80}$/.test(sid) && ((d.bookinger || []).length || (d.beskjeder || []).length)) {
        const n = `el:${sid}`;
        const gml = JSON.parse((await env.KUNDER.get(n)) || '{"bookinger":[],"beskjeder":[]}');
        gml.bookinger.push(...(d.bookinger || [])); gml.beskjeder.push(...(d.beskjeder || []));
        await env.KUNDER.put(n, JSON.stringify(gml), { expirationTtl: 86400 });
      }
      return json(d.res || { feil: "Ingen svar." });
    } catch (e) {
      return json({ feil: "Det gikk ikke akkurat nå. Si at du noterer det, og at firmaet ringer tilbake." });
    }
  }

  if (p === "/el/slutt") {
    const body = await request.text();
    const ok = env.EL_WEBHOOK_HEMMELIG ? await verifiserSignatur(env, request, body) : sjekkHeader(request, env);
    if (!ok) return json({ feil: "Ikke tillatt" }, 401);
    const h = JSON.parse(body || "{}");
    if (h.type !== "post_call_transcription") return json({ ok: true });
    const d = h.data || {}, meta = d.metadata || {}, tlf = meta.phone_call || {};
    const kunde = await hvilkenKunde(env, tlf.agent_number);
    if (!kunde) return json({ ok: true });
    const utskrift = (d.transcript || []).filter((x) => x && x.message)
      .map((x) => [x.role === "user" ? "kunde" : "ai", String(x.message).replace(/\+?\d[\d ]{7,}/g, "[nummer]")]);
    const lagret = env.KUNDER && d.conversation_id ? JSON.parse((await env.KUNDER.get(`el:${d.conversation_id}`)) || "{}") : {};
    const jobb = tilSekretar(env, "/telefon/slutt", { kunde, fra: tlf.external_number,
      start: new Date((meta.start_time_unix_secs || Date.now() / 1000) * 1000).toISOString(), sek: meta.call_duration_secs || 0,
      utskrift, bookinger: lagret.bookinger || [], beskjeder: lagret.beskjeder || [], verktoy: [] }).catch((e) => console.log("el-slutt feilet", e && e.message));
    if (ctx && ctx.waitUntil) ctx.waitUntil(jobb); else await jobb;
    return json({ ok: true });
  }
  return json({ feil: "Ukjent adresse." }, 404);
}
