# Oppsett av en ny kunde (Eva på telefonen)

Fra signert avtale til Eva svarer kundens telefon. Rundt 30 minutter for deg, 5 minutter for kunden.
Én telefonagent i ElevenLabs svarer for alle kunder. Hvilket firma hun er, bestemmes av nummeret som blir ringt
(`linje:<nummer>` i KV → kunde-id → instruksjonene fra /lag).

## 1. Kundens Eva (i /lag)

1. Åpne https://orvelo-sekretar.preben-m-hilleren.workers.dev/lag og lag sekretæren fra kundens nettside eller oppstartsskjemaet.
2. Gå gjennom med kunden: firmanavn, tjenester, priser, åpningstider, område, hva som haster og hva Eva **aldri** skal love.
   Eva lover ingenting som ikke står her (regel i `worker/el-agent.js`, «# Guardrails»).
3. Kontakt-e-post for beskjeder: kundens egen adresse.

## 2. Eget nummer

1. GitHub → Actions → **Nytt kundenummer** → Run workflow:
   - `finn` viser ledige norske numre (gratis). 17.12 hadde Twilio ingen norske numre på lager for direkte kjøp; da må nummeret bestilles i Twilio Console → Buy a number → «Can't find a number?» (Norge, Local, samme bundle), og så kjøres `koble`. Regn med 1–2 virkedager.
   - `kjop` + kunde-id kjøper det første ledige (ca. 3,90 $/mnd) og kobler det til Eva i ElevenLabs.
   - `koble` + nummer + kunde-id når nummeret alt finnes i Twilio (for eksempel bestilt via «Can't find a number?»).
   Kjøringen må godkjennes (miljøet `produksjon`). Trenger secrets `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `ELEVENLABS_API_KEY`.
2. I /lag, del 4 (Tilleggstjenester): skriv nummeret under telefonlinje og lagre.
3. Kontrollrommet → KI-sekretær → «Kunde/nummer»: sett status «Koblet».

## 3. Prøvesamtale (før kunden viderekobler)

1. Ring det nye nummeret. Eva skal si kundens firmanavn.
2. Legg igjen en beskjed med navn og adresse. Sjekk at e-posten kommer til kunden.
3. Be om en time (Normal): sjekk at den havner i kalenderen.
4. SMS: så lenge «Ekte utsending» er av i /lag, går SMS-ene til testnummeret ditt. Sjekk teksten, slå så på «Ekte utsending».

## 4. Kunden viderekobler

Send kunden lenken `https://orvelo.no/viderekobling/?nr=<nummeret>`. Siden har ferdige koder å trykke på
(anbefalt `**004*nummer#`: ikke svar, opptatt og avslått). Be kunden ringe sitt eget nummer fra en annen telefon og ikke svare.

## 5. Første uke

- Les de første samtalene i ElevenLabs (Conversations) eller e-postene, og rett instruksjonene i /lag.
- 14 dager gratis: lag faktura i Fiken dag 15 (første kunde: koble Fiken, se fiken.md i prosjektnotatene).
- ElevenLabs Creator har 275 min i måneden. Oppgrader planen når første kunde signerer.
