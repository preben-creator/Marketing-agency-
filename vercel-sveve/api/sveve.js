// Mellomledd: Sveve sender SMS-svar hit; vi sender dem uendret videre til orvelo-sekretar.
// Cloudflare blokkerer Sveve-serveren direkte på workers.dev, men ikke kall herfra.
// Deployet som Vercel-prosjektet «orvelo-sveve» (https://orvelo-sveve.vercel.app/api/sveve?k=<SVEVE_SVAR_KODE>).
const MAL = "https://orvelo-sekretar.preben-m-hilleren.workers.dev/sveve/svar";

async function videre(request) {
  const inn = new URL(request.url);
  const ut = new URL(MAL);
  ut.search = inn.search;
  const init = { method: request.method, headers: { "User-Agent": "orvelo-sveve-relay/1" } };
  if (request.method === "POST") {
    init.body = await request.text();
    init.headers["Content-Type"] = request.headers.get("content-type") || "application/x-www-form-urlencoded";
  }
  const r = await fetch(ut, init);
  const tekst = await r.text();
  console.log("videresendt", request.method, r.status);
  return new Response(tekst, { status: r.status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export function GET(request) { return videre(request); }
export function POST(request) { return videre(request); }
