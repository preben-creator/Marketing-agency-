// Lager (eller oppdaterer) Petter som ElevenLabs-agent, med verktøyene fra orvelo-sekretar som webhooks mot orvelo-ring.
// Instruksjonene og første replikk hentes per samtale fra /el/start (firmaet bak nummeret), så agenten her er bare rammen:
// stemme, språk, hørsel, turtaking og verktøy.
//
//   ELEVENLABS_API_KEY=… EL_HEMMELIG=… node tools/el-agent.mjs lag            ny agent (skriver ut agent-id)
//   ELEVENLABS_API_KEY=… EL_HEMMELIG_ID=<secret_id> EL_AGENT_ID=… node tools/el-agent.mjs oppdater   (secret «orvelo_el_hemmelig»)
//   ELEVENLABS_API_KEY=… node tools/el-agent.mjs llm                        list språkmodellene som kan velges
// Valgfritt: EL_STEMME (standard Emma, Bergen), EL_LLM, EL_TTS (standard eleven_turbo_v2_5), RING_URL.
import { telefonVerktoy } from "../worker/sekretar-worker.js";
import { elVerktoy, EL_TILLEGG } from "../worker/el-agent.js";
import { INN_VERKTOY, START_VERKTOY } from "../worker/ringeagent-worker.js";

const KEY = process.env.ELEVENLABS_API_KEY;
const RING = (process.env.RING_URL || "https://orvelo-ring.preben-m-hilleren.workers.dev").replace(/\/$/, "");
const EMMA = "b3jcIbyC3BSnaRu8avEk"; // norsk biblioteksstemme (Bergen, kvinne), valgt av Preben 16.12; må være lagt til i kontoen (voices/add)
const api = async (sti, metode = "GET", body) => {
  const r = await fetch("https://api.elevenlabs.io" + sti, { method: metode, headers: { "xi-api-key": KEY, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${metode} ${sti}: ${r.status} ${t.slice(0, 800)}`);
  return t ? JSON.parse(t) : {};
};

const [handling = "lag"] = process.argv.slice(2);
if (!KEY) { console.error("Mangler ELEVENLABS_API_KEY"); process.exit(1); }

if (handling === "llm") {
  const d = await api("/v1/convai/llm/list").catch((e) => ({ feil: e.message }));
  console.log(JSON.stringify(d, null, 1).slice(0, 6000));
  process.exit(0);
}
// Hemmeligheten ligger helst i ElevenLabs sitt hvelv (Workspace Secrets): EL_HEMMELIG_ID=<secret_id>. Ellers EL_HEMMELIG=<verdi>.
const HEMMELIG = process.env.EL_HEMMELIG_ID ? { secret_id: process.env.EL_HEMMELIG_ID } : process.env.EL_HEMMELIG;
if (!HEMMELIG) { console.error("Mangler EL_HEMMELIG_ID (secret_id i ElevenLabs) eller EL_HEMMELIG (samme verdi som på orvelo-ring)"); process.exit(1); }

// Verktøyene: ett webhook-verktøy per sekretærverktøy. Finnes det fra før (samme navn), oppdateres det.
const finnes = new Map(((await api("/v1/convai/tools").catch(() => ({ tools: [] }))).tools || [])
  .filter((t) => !String(t.tool_config && t.tool_config.description || "").startsWith("[nett] ")) // nettsidens egne (tools/el-nett-agent.mjs)
  .map((t) => [t.tool_config && t.tool_config.name, t.id]));
const toolIds = [];
// Kundens verktøy + demoverktøyene (demonummeret, EL_DEMO_NR). legg_igjen_beskjed finnes i begge: kundens versjon brukes.
const alle = telefonVerktoy(true);
for (const v of [...INN_VERKTOY({}), ...START_VERKTOY]) if (!alle.some((a) => a.name === v.name) && v.name !== "legg_paa") alle.push(v);
for (const tool_config of elVerktoy(alle, RING, HEMMELIG)) {
  const id = finnes.get(tool_config.name);
  const d = id ? await api(`/v1/convai/tools/${id}`, "PATCH", { tool_config }) : await api("/v1/convai/tools", "POST", { tool_config });
  toolIds.push(d.id || id);
  console.log(`verktøy ${tool_config.name}: ${d.id || id}`);
}

const conversation_config = {
  asr: { quality: "high", provider: "scribe_v3_live", user_input_audio_format: "ulaw_8000" },
  turn: { turn_timeout: 8, turn_eagerness: "eager" },
  tts: { model_id: process.env.EL_TTS || "eleven_turbo_v2_5", voice_id: process.env.EL_STEMME || EMMA, agent_output_audio_format: "ulaw_8000" },
  agent: {
    language: "no",
    first_message: "God dag! Du snakker med den digitale assistenten. Hva kan jeg hjelpe deg med?",
    prompt: { prompt: `Du er en hyggelig norsk sekretær på telefon.\n\n${EL_TILLEGG}`, tool_ids: toolIds, cascade_timeout_seconds: 2, reasoning_effort: "low", backup_llm_config: { preference: "override", order: ["gemini-3.5-flash", "gpt-5.4-mini"] },
      ...(process.env.EL_LLM ? { llm: process.env.EL_LLM } : {}), built_in_tools: { end_call: { name: "end_call", description: "", params: { system_tool_type: "end_call" } } } },
  },
};
const platform_settings = {
  // Låst 17.12: bare innlogget tilgang (telefonsamtaler via Twilio og utgående samtaler med API-nøkkel virker som før).
  auth: { enable_auth: true },
  // Guardrails (Focus, manipulasjonsvern og egen regel «Ingen løfter utenfor reglene») settes i ElevenLabs og røres ikke her,
  // så de ikke skrives over. Se elevenlabs/README.md.
  overrides: { conversation_config_override: { agent: { first_message: true, language: true, prompt: { prompt: true } } } },
  workspace_overrides: { conversation_initiation_client_data_webhook: { url: `${RING}/el/start`, request_headers: { "X-Orvelo-El": HEMMELIG } } },
};

if (handling === "oppdater") {
  const id = process.env.EL_AGENT_ID;
  if (!id) { console.error("Mangler EL_AGENT_ID"); process.exit(1); }
  await api(`/v1/convai/agents/${id}`, "PATCH", { conversation_config, platform_settings });
  console.log("Oppdatert", id);
} else {
  const d = await api("/v1/convai/agents/create", "POST", { name: "Petter (Orvelo test)", conversation_config, platform_settings });
  console.log("Agent laget:", d.agent_id);
}
