# Eva i ElevenLabs, som filer (ElevenLabs CLI)

Her ligger oppsettet til ElevenLabs-agentene som filer, hentet med den offisielle
[ElevenLabs CLI](https://github.com/elevenlabs/cli) («agents as code»). Da har vi historikk i GitHub,
kan se hva som er endret i dashbordet, og kan rulle tilbake en dårlig endring.

| Agent | Id | Brukes til |
|---|---|---|
| Eva (Orvelo) | `agent_3301m9z1jwtjfk7af240rzt5x0ed` | Telefonen (demonummeret 55 60 83 23 og kundenes numre) |
| Eva (orvelo.no) | `agent_6301ma2jrkt7ftfsbg7x5x7rkr88` | «Snakk med Eva» på orvelo.no (bare orvelo.no slipper inn, maks 5 min, 20 samtaler per dag) |

- `agent_configs/` = agentene, `tool_configs/` = webhook-verktøyene mot orvelo-ring.
- Ingen hemmeligheter her: verktøyene peker på hemmeligheten i ElevenLabs sitt hvelv med `secret_id`, ikke verdien.

## Bruk

```bash
npm install -g @elevenlabs/cli          # eller: npx @elevenlabs/cli …
cd elevenlabs
export ELEVENLABS_API_KEY=…             # aldri i en fil som sjekkes inn

elevenlabs agents pull --update --sparse   # hent det som er endret i dashbordet, se forskjellen med git diff
elevenlabs tools pull --update --yes
elevenlabs agents push --dry-run           # se hva som ville blitt sendt
elevenlabs agents push                     # send filene til ElevenLabs (overskriver dashbordet)
```

Instruksjonene til telefonagenten lages per samtale av orvelo-ring (`/el/start`), så teksten i filen er bare rammen.
Selve agentene lages og bygges om med `tools/el-agent.mjs` (telefonen) og `tools/el-nett-agent.mjs` (nettsiden);
kjør `agents pull` etterpå så filene her følger med.
