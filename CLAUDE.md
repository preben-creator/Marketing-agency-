# Instruks for Claude i Orvelo-repoet

Orvelo selger en KI-sekretær til små norske bedrifter (håndverkere, frisører m.fl.): telefonsekretær «Eva»,
booking i kalender, SMS til kunden, chat på nettsiden. Eier: Preben (ENK, ikke utvikler). Skriv til ham på
enkel norsk, uten fagord, og si alltid hva han må gjøre selv.

**Repoet er offentlig.** Ingen nøkler, passord, kundedata, telefonnumre til privatpersoner eller interne
lenker med koder (`k=`, `ADMIN_KODE`) i kode, tester, PR-tekster eller kommentarer.

## Slik henger det sammen

| Del | Hvor | Merk |
|---|---|---|
| Nettsiden orvelo.no | `index.html` m.fl., GitHub Pages fra `main` | Live straks PR er merget |
| orvelo-sekretar (chat, /lag, /avtale, /drift, SMS, e-post) | `worker/sekretar-worker.js` | Cloudflare Worker |
| orvelo-ring (telefon, «Ring meg opp») | `worker/ringeagent-worker.js`, `worker/el-agent.js` | Cloudflare Worker |
| orvelo-innboks | `worker/innboks-worker.js` | Cloudflare Worker |
| Telefonagenten Eva | ElevenLabs Agents, oppsett i `elevenlabs/` | Ikke den gamle Gemini/OpenAI-kjeden |
| Chat-KI | Gemini (OpenAI-kompatibelt API) | Grok er ute (4.12) |
| SMS | Sveve (avsender «Orvelo») | Twilio bare reserve + telefonnumre |
| Status | Upptime, repo `orvelo-status` | Varsler ved nedetid |

Workerne henter sider og `chat.js` fra GitHub på commiten `GH_REF`, som deployen setter. Variabler og
hemmeligheter ligger i Cloudflare og GitHub; Claude kan ikke lese dem og kan ikke nå workers.dev fra skyen.

## Deploy

- Merge til `main` starter workflowen «Worker». Deployen venter på at Preben godkjenner (miljøet `produksjon`).
- Si alltid nøyaktig hvilken kjøring han skal godkjenne, og legg til: **«Godkjenn bare den nyeste kjøringen,
  ikke kjør gamle på nytt.»** (En gammel kjøring rullet produksjonen tilbake 20.11.)
- Etter deploy: sjekk at `/helse` på orvelo-sekretar viser `versjon` = nyeste commit på `main`.

## Ferdig-sjekkliste (før du sier at noe er ferdig, eller ber Preben teste)

1. Kjør testene lokalt: `for f in worker/*.js; do node --check "$f"; done` og de relevante `node tools/test-*.mjs`
   (listen står i `.github/workflows/worker.yml`). Legg til en test når du fikser en feil.
2. List **alle** variabler/hemmeligheter funksjonen trenger (Cloudflare-worker og GitHub), og be Preben sjekke
   at de finnes **før** han tester. («Du glemmer helheten», 17.12.)
3. Sjekk hele kjeden kunden går gjennom (nettside → worker → SMS/e-post/telefon), ikke bare filen du endret.
4. Si tydelig hva som er testet ekte og hva som bare er testet med etterlignede tjenester.
5. Ingenting sendes til ekte kunder (e-post, SMS, samtaler) uten Prebens uttrykkelige ja.
   Kald e-post bare til AS-rolleadresser med avmelding; ingen KI-oppringing eller e-post til ENK uten samtykke.
6. Hold betalte tester små (Gemini, OpenAI, ElevenLabs koster penger).

## Tester som kjører automatisk

- Hver PR: `Worker` / test (etterlignet, gratis) og CodeQL (sikkerhetsskanning).
- Hver natt: `Nattlig agenttest` (nett + nettleser).
- Mandag: kvalitet (ekte Gemini), CodeQL, Dependabot. Stemmetestene for gamle motorer bare for hånd.
- Hvert 5. minutt: Upptime.
