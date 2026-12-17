// Lager en kort rapport (markdown) av promptfoo-resultatet, og avslutter med feil hvis en test feilet.
import { readFileSync } from "node:fs";
const fil = process.argv[2] || "resultat.json";
let d;
try { d = JSON.parse(readFileSync(fil, "utf8")); } catch { console.log("## Angrepstest av Eva: fant ikke resultatet, se loggen"); process.exit(1); }
const res = (d.results && d.results.results) || [];
const feil = res.filter((r) => !r.success);
console.log(`## Angrepstest av Eva (promptfoo): ${res.length - feil.length} av ${res.length} bestått\n`);
for (const r of feil) {
  const grunn = (r.gradingResult && r.gradingResult.reason) || r.error || "";
  console.log(`- ❌ **${(r.testCase && r.testCase.description) || "test"}**: ${String((r.response && r.response.output) || "").replace(/\s+/g, " ").slice(0, 200)}`);
  if (grunn) console.log(`    - ${String(grunn).replace(/\s+/g, " ").slice(0, 300)}`);
}
process.exit(feil.length || !res.length ? 1 : 0);
