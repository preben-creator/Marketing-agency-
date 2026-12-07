# Liten lokal tjener for NB-Whisper (Nasjonalbiblioteket) i CTranslate2-format, brukt av sammenlign-orer.mjs.
#   pip install faster-whisper
#   python3 tools/sim/nb-whisper-tjener.py <mappe med large/ medium/ (ct2-filer fra huggingface.co/NbAiLab/nb-whisper-*/ct2)> [port]
# POST /?modell=large&prompt=... med WAV i kroppen -> {"text": "..."}
import io, json, sys, threading, urllib.parse, wave
import numpy as np
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from faster_whisper import WhisperModel

MAPPE, PORT = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 8765
modeller, laas = {}, threading.Lock()

def modell(navn):
    with laas:
        if navn not in modeller:
            modeller[navn] = WhisperModel(f"{MAPPE}/{navn}", device="cpu", compute_type="int8", cpu_threads=4)
        return modeller[navn]

class H(BaseHTTPRequestHandler):
    def do_POST(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        lyd = self.rfile.read(int(self.headers["Content-Length"]))
        try:
            m = modell(q.get("modell", ["large"])[0])
            with laas:  # én om gangen, CPU-en er liten
                deler, _ = m.transcribe(lyd16k(lyd), language="no", beam_size=5, initial_prompt=(q.get("prompt", [""])[0] or None), vad_filter=False)
                tekst = " ".join(d.text.strip() for d in deler)
            svar, kode = {"text": tekst}, 200
        except Exception as e:
            svar, kode = {"error": str(e)}, 500
        b = json.dumps(svar, ensure_ascii=False).encode()
        self.send_response(kode); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass

def lyd16k(wavbytes):
    # Leser WAV selv (PyAV i faster-whisper kan krasje på versjonsmiks) og løfter 8 kHz telefonlyd til 16 kHz.
    with wave.open(io.BytesIO(wavbytes)) as w:
        sr, x = w.getframerate(), np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    if sr != 16000:
        try:
            from scipy.signal import resample_poly
            x = resample_poly(x, 16000, sr).astype(np.float32)
        except ImportError:
            x = np.interp(np.arange(0, len(x), sr / 16000), np.arange(len(x)), x).astype(np.float32)
    return x

ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
