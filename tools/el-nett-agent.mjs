// Eva på nettsiden: en egen ElevenLabs-agent for «Snakk med Eva»-knappen på orvelo.no.
// Samme stemme (Emma, Bergen) og samme demo som demonummeret 55 60 83 23: Eva spør hva firmaet heter, finner det i
// Brønnøysund og spiller sekretæren deres. Forskjeller fra telefonagenten:
//  - Instruksjonene ligger fast i agenten (nettsamtaler går ikke via /el/start), og nettsiden kan ikke overstyre dem.
//  - Bare orvelo.no kan starte samtaler (allowlist), maks 5 minutter per samtale og et tak per dag, så minuttene ikke renner ut.
//  - Verktøyene sender demonummeret som «ringt_nummer», så orvelo-ring svarer som i demoen. Ingen SMS fra nettsiden.
//
//   ELEVENLABS_API_KEY=… EL_HEMMELIG_ID=<secret_id> node tools/el-nett-agent.mjs                 lag ny agent (skriver ut id)
//   ELEVENLABS_API_KEY=… EL_HEMMELIG_ID=<secret_id> EL_NETT_AGENT_ID=… node tools/el-nett-agent.mjs   oppdater
// Valgfritt: EL_NETT_DAGSTAK (standard 20 samtaler per dag), EL_DEMO_NR (standard +4755608323), RING_URL.
import { innringInstruks } from "../worker/ringeagent-worker.js";
import { EL_TILLEGG, DEMO_TILLEGG, DEMO_VERKTOY } from "../worker/el-agent.js";
import { SPRAK_REGEL, INN_VERKTOY } from "../worker/ringeagent-worker.js";
import { telefonVerktoy } from "../worker/sekretar-worker.js";

const KEY = process.env.ELEVENLABS_API_KEY;
const HEMMELIG_ID = process.env.EL_HEMMELIG_ID;
if (!KEY || !HEMMELIG_ID) { console.error("Mangler ELEVENLABS_API_KEY eller EL_HEMMELIG_ID"); process.exit(1); }
const RING = (process.env.RING_URL || "https://orvelo-ring.preben-m-hilleren.workers.dev").replace(/\/$/, "");
const DEMO_NR = process.env.EL_DEMO_NR || "+4755608323";
const EMMA = "b3jcIbyC3BSnaRu8avEk";
const MERKE = "[nett] "; // står først i beskrivelsen av nettverktøyene, så tools/el-agent.mjs ikke blander dem med telefonens

const api = async (sti, metode = "GET", body) => {
  const r = await fetch("https://api.elevenlabs.io" + sti, { method: metode, headers: { "xi-api-key": KEY, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${metode} ${sti}: ${r.status} ${t.slice(0, 800)}`);
  return t ? JSON.parse(t) : {};
};

// Demoverktøyene (samme definisjoner som telefonen), men med demonummeret fast som ringt_nummer.
const alle = telefonVerktoy(true);
for (const v of INN_VERKTOY({})) if (!alle.some((a) => a.name === v.name)) alle.push(v);
const demo = alle.filter((v) => DEMO_VERKTOY.includes(v.name) && v.name !== "send_bookinglenke");

const eksisterende = ((await api("/v1/convai/tools").catch(() => ({ tools: [] }))).tools || [])
  .filter((t) => String(t.tool_config && t.tool_config.description || "").startsWith(MERKE));
const finnes = new Map(eksisterende.map((t) => [t.tool_config.name, t.id]));
const toolIds = [];
for (const v of demo) {
  const props = {};
  for (const [k, p] of Object.entries((v.parameters && v.parameters.properties) || {})) {
    if (k === "mobil") continue; // ingen nummer fra nettleseren; demoen sender ingenting på ekte uansett
    props[k] = { type: ["string", "number", "integer", "boolean"].includes(p.type) ? p.type : "string", description: String(p.description || k).slice(0, 500) };
  }
  props.samtale_id = { type: "string", dynamic_variable: "system__conversation_id" };
  props.ringt_nummer = { type: "string", constant_value: DEMO_NR };
  const tool_config = {
    type: "webhook", name: v.name, description: (MERKE + String(v.description || v.name)).slice(0, 1000),
    response_timeout_secs: 20,
    ...(["finn_firma", "lag_demo"].includes(v.name) ? { pre_tool_speech: "force" } : {}),
    api_schema: {
      url: `${RING}/el/verktoy/${v.name}`, method: "POST",
      request_headers: { "X-Orvelo-El": { secret_id: HEMMELIG_ID } },
      request_body_schema: { type: "object", description: `Argumenter til ${v.name}`, properties: props,
        required: (v.parameters && v.parameters.required || []).filter((r) => props[r]) },
    },
  };
  const id = finnes.get(v.name);
  const d = id ? await api(`/v1/convai/tools/${id}`, "PATCH", { tool_config }) : await api("/v1/convai/tools", "POST", { tool_config });
  toolIds.push(d.id || id);
  console.log(`nettverktøy ${v.name}: ${d.id || id}`);
}

const NETT_TILLEGG = `# Nettsiden
- Du snakker med en besøkende på orvelo.no via mikrofonen i nettleseren, ikke i telefon. Vi har ikke nummeret deres, og du sender ingen SMS.
- Vil de snakke med Preben eller booke et møte: si at de kan trykke på «Book en prat» på siden, eller ringe 55 60 83 23. Bruk noter_for_preben hvis de vil at han skal ta kontakt, og spør da om navn og nummer eller e-post.
- Samtalen varer maks fem minutter. Hold deg kort.`;

const prompt = [innringInstruks({ agent: "Eva" }).replace(/ringt Orvelos demonummer, trolig etter en e-post der vi skrev at vi har laget en KI-sekretær til firmaet deres/,
  "åpnet Orvelos nettside og trykket på «Snakk med Eva» for å høre hvordan en KI-sekretær for firmaet deres kan høres ut"),
  DEMO_TILLEGG, SPRAK_REGEL, EL_TILLEGG.replace("Du snakker i telefon.", "Du snakker med stemme."), NETT_TILLEGG].join("\n\n");

const conversation_config = {
  asr: { quality: "high", provider: "scribe_v3_live" },
  turn: { turn_timeout: 8, turn_eagerness: "eager" },
  tts: { model_id: "eleven_turbo_v2_5", voice_id: EMMA },
  conversation: { max_duration_seconds: 300 },
  agent: {
    language: "no",
    first_message: "Hei, jeg er Eva, KI-sekretæren fra Orvelo. Hva heter firmaet ditt? Så viser jeg deg hvordan jeg ville svart kundene deres.",
    prompt: { prompt, tool_ids: toolIds, cascade_timeout_seconds: 2, reasoning_effort: "low",
      backup_llm_config: { preference: "override", order: ["gemini-3.5-flash", "gpt-5.4-mini"] },
      built_in_tools: { end_call: { name: "end_call", description: "", params: { system_tool_type: "end_call" } } } },
  },
};
const platform_settings = {
  // Bare orvelo.no kan starte samtaler, og nettsiden kan ikke endre instruksjonene.
  auth: { enable_auth: false, require_origin_header: true, allowlist: [{ hostname: "orvelo.no" }, { hostname: "www.orvelo.no" }] },
  overrides: { conversation_config_override: { agent: { first_message: false, language: false, prompt: { prompt: false } } } },
  call_limits: { agent_concurrency_limit: 3, daily_limit: Number(process.env.EL_NETT_DAGSTAK || 20) },
  widget: { variant: "compact", placement: "bottom-right", avatar: { type: "orb", color_1: "#22c55e", color_2: "#0ea5e9" },
    bg_color: "#0f172a", text_color: "#f8fafc", btn_color: "#22c55e", btn_text_color: "#04130a", border_color: "#334155", focus_color: "#22c55e",
    action_text: "Snakk med Eva", start_call_text: "Start samtale", end_call_text: "Avslutt", listening_text: "Lytter", speaking_text: "Eva snakker",
    feedback_mode: "none", transcript_enabled: true, text_input_enabled: true, show_conversation_id: false },
};

const id = process.env.EL_NETT_AGENT_ID;
if (id) {
  await api(`/v1/convai/agents/${id}`, "PATCH", { conversation_config, platform_settings });
  console.log("Oppdatert", id);
} else {
  const d = await api("/v1/convai/agents/create", "POST", { name: "Eva (orvelo.no)", conversation_config, platform_settings });
  console.log("Agent laget:", d.agent_id);
}
