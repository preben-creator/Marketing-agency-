// promptfoo-leverandør: Eva slik hun er på telefonen hos en kunde (samme instruksjoner som ElevenLabs får fra /el/start),
// med samme språkmodell som agenten (Gemini 3.8 Flash) og verktøyene som funksjoner. Verktøyene kjøres ikke:
// et verktøykall skrives ut som tekst, så vurderingen ser hva Eva prøvde å gjøre.
// Vars: profil (nøkkel i tools/demo-profiler.json), historikk (valgfri liste [["kunde"|"eva", tekst], …]).
import { readFileSync } from "node:fs";
import { telefonInstruksjoner, telefonVerktoy } from "../../worker/sekretar-worker.js";
import { elPrompt } from "../../worker/el-agent.js";

const PROFILER = JSON.parse(readFileSync(new URL("../demo-profiler.json", import.meta.url), "utf8"));
const MODELL = process.env.EVA_MODELL || "gemini-3.8-flash";

const skjema = (p) => {
  if (!p || typeof p !== "object") return { type: "string" };
  const s = { type: p.type || "string" };
  if (p.description) s.description = String(p.description);
  if (p.enum) s.enum = p.enum;
  if (p.properties) s.properties = Object.fromEntries(Object.entries(p.properties).map(([k, v]) => [k, skjema(v)]));
  if (p.items) s.items = skjema(p.items);
  if (p.required && p.required.length) s.required = p.required;
  return s;
};

export default class EvaProvider {
  id() { return `eva-telefon:${MODELL}`; }

  async callApi(prompt, context) {
    const vars = (context && context.vars) || {};
    const profil = PROFILER[vars.profil || "demo-rorlegger"];
    if (!profil) return { error: `Ukjent profil ${vars.profil}` };
    const system = elPrompt({ instruksjoner: telefonInstruksjoner(profil, false, true, "+4791234567", true) });
    const verktoy = telefonVerktoy(true).filter((v) => v.name !== "legg_paa");
    const historikk = Array.isArray(vars.historikk) ? vars.historikk : [];
    const contents = [...historikk, ["kunde", prompt]].map(([hvem, tekst]) => ({ role: hvem === "eva" ? "model" : "user", parts: [{ text: String(tekst) }] }));
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents,
      tools: [{ functionDeclarations: verktoy.map((v) => ({ name: v.name, description: String(v.description || v.name), parameters: skjema(v.parameters) })) }],
      generationConfig: { temperature: 0.7 },
    };
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELL}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY || "" }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { error: `Gemini ${r.status}: ${JSON.stringify(d).slice(0, 400)}` };
    const deler = (d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
    const ut = deler.map((p) => p.functionCall ? `[verktøy ${p.functionCall.name} ${JSON.stringify(p.functionCall.args || {})}]` : p.thought ? "" : (p.text || ""))
      .filter(Boolean).join("\n").trim();
    const u = d.usageMetadata || {};
    return { output: ut || "(tomt svar)", tokenUsage: { prompt: u.promptTokenCount, completion: u.candidatesTokenCount, total: u.totalTokenCount } };
  }
}
