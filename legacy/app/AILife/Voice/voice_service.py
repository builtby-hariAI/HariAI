# Built by Hari - MIT License
"""HariAI voice service ("Jarvis orb") - local speech-to-text and text-to-speech.

Listens on http://127.0.0.1:48779 only. Started hidden (pythonw.exe) on demand by the PC Manager helper
(add-on voice-server-snippet.ps1); exits by itself after 30 minutes without real use (--idle, default 1800 s)
(/health polling does not count, so a page polling status never keeps it alive).
Reuses the Voice Studio venv and models (nothing is downloaded, nothing leaves 127.0.0.1):
  speech-to-text : faster-whisper large-v3-turbo  (AI\\Voice\\Whisper)  CUDA int8_float16, CPU int8 fallback
  text-to-speech : Kokoro v1.0 ONNX               (AI\\Voice\\Kokoro)   CPU (onnxruntime), 24 kHz
Both models are preloaded in background threads right after start and kept warm.

Security (same rules as the helper on :48777):
  * Host header must be exactly 127.0.0.1:48779 (DNS-rebinding guard)
  * Origin must be http://127.0.0.1:48777 or absent; CORS is answered for that origin only
  * every request except the CORS preflight needs X-HG-Token = contents of Start Here\\app\\voice-token.dat
    (a voice-only token: the helper's master token.dat is never sent to this port)

Endpoints:
  GET  /health        -> {ok, stt:"ready"|"loading"|"error", tts:..., sttDevice, idleExitSec, ...}
  POST /stt           raw audio body (webm/opus, ogg, wav, mp3...; <= 5 MB, <= 60 s), optional ?lang=en
                      -> {ok, text, lang, seconds, ms}
  POST /tts           {text, voice?, speed?} -> audio/wav (16-bit mono 24 kHz)
  POST /tts/stream    {text, voice?, speed?} -> application/x-hg-wav-frames, chunked: one frame per sentence,
                      frame = 4-byte little-endian length + a complete WAV file. First frame arrives after
                      the first sentence is synthesized, so playback can start early.
  GET  /voices        -> {ok, voices:[...], default}
  POST /shutdown      -> {ok} and the service exits
Logs: AI\\Voice\\voice_service.log (no transcripts or spoken text are logged, only sizes and timings).
"""
import os
import sys
import io
import re
import json
import time
import hmac
import wave
import socket
import struct
import logging
import argparse
import threading
import subprocess
from logging.handlers import RotatingFileHandler
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

VOICE_DIR = Path(__file__).resolve().parent
AI_DIR = VOICE_DIR.parent
DEV_DIR = AI_DIR.parent
TOKEN_FILE = DEV_DIR / "Start Here" / "app" / "voice-token.dat"   # voice-only token (never the helper's master token.dat)
LOG_FILE = VOICE_DIR / "voice_service.log"
LOCK_FILE = VOICE_DIR / "voice_service.lock"
KOKORO_MODEL = VOICE_DIR / "Kokoro" / "kokoro-v1.0.onnx"
KOKORO_VOICES = VOICE_DIR / "Kokoro" / "voices-v1.0.bin"
WHISPER_DIR = VOICE_DIR / "Whisper" / "faster-whisper-large-v3-turbo"

HOST, PORT = "127.0.0.1", 48779
HOST_HDR = f"{HOST}:{PORT}"
ALLOWED_ORIGIN = "http://127.0.0.1:48777"
MAX_AUDIO_BYTES = 5 * 1024 * 1024   # refused from Content-Length before anything is read
MAX_AUDIO_SEC = 60.0                # checked from container metadata first, then enforced while decoding (sample cap)
SOCKET_TIMEOUT = 15                 # seconds; half-open / stalled connections do not pin threads
MAX_TTS_CHARS = 4000
MAX_JSON_BYTES = 64 * 1024
VOICE_PREFERENCE = ("bm_george", "bm_lewis", "bm_daniel", "bm_fable", "af_heart")   # calm British-ish male
DEFAULT_VOICE = "bm_george"      # replaced at load time by the first of VOICE_PREFERENCE that exists
NAME_HINT = "{{OWNER_PLAIN}}"           # whisper hotword so the name comes out right (names come out right with it)
LANG_BY_PREFIX = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi",
                  "i": "it", "j": "ja", "p": "pt-br", "z": "cmn"}
MIN_FREE_VRAM_MB = 1800          # whisper turbo int8_float16 needs ~1 GB; below this go straight to CPU

# fully offline: never touch the network for models
for k, v in {"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1",
             "DO_NOT_TRACK": "1", "HF_HOME": str(AI_DIR / "Cache" / "huggingface")}.items():
    os.environ.setdefault(k, v)

# pythonw.exe has no console: give stray prints/warnings somewhere harmless to go
if sys.stdout is None or sys.stderr is None:
    _sink = open(VOICE_DIR / "voice_service.stdio.log", "a", encoding="utf-8", buffering=1)
    if sys.stdout is None:
        sys.stdout = _sink
    if sys.stderr is None:
        sys.stderr = _sink

log = logging.getLogger("voice")


class TooLong(Exception):
    pass


def setup_log():
    h = RotatingFileHandler(LOG_FILE, maxBytes=1_000_000, backupCount=1, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s  %(levelname)s  %(message)s", "%Y-%m-%d %H:%M:%S"))
    log.addHandler(h)
    log.setLevel(logging.INFO)


def add_cuda_dll_dirs():
    """ctranslate2 needs cuBLAS/cuDNN; the venv's torch wheel ships them in torch\\lib.
    Put that folder on the DLL search path without importing torch (saves seconds and RAM)."""
    lib = VOICE_DIR / ".venv" / "Lib" / "site-packages" / "torch" / "lib"
    if lib.is_dir():
        try:
            os.add_dll_directory(str(lib))
        except Exception:
            pass
        os.environ["PATH"] = str(lib) + os.pathsep + os.environ.get("PATH", "")


def gpu_free_mb():
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.free,memory.used", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout.strip().splitlines()[0]
        free, used = [int(x) for x in out.split(",")]
        return free, used
    except Exception:
        return None, None


# ---------------------------------------------------------------- models
class Models:
    def __init__(self, allow_cuda=True):
        self.allow_cuda = allow_cuda
        self.stt_state = "loading"
        self.tts_state = "loading"
        self.stt_device = None
        self.stt_error = None
        self.tts_error = None
        self._whisper = None
        self._kokoro = None
        self._voices = []
        self._stt_ready = threading.Event()
        self._tts_ready = threading.Event()
        self._stt_lock = threading.Lock()     # one transcription at a time (GPU)
        self._tts_lock = threading.Lock()
        self._load_lock = threading.Lock()

    # ---- whisper
    def _make_whisper(self, device):
        from faster_whisper import WhisperModel
        if device == "cuda":
            return WhisperModel(str(WHISPER_DIR), device="cuda", compute_type="int8_float16")
        return WhisperModel(str(WHISPER_DIR), device="cpu", compute_type="int8",
                            cpu_threads=max(2, min(8, (os.cpu_count() or 4) - 2)))

    def load_stt(self):
        t = time.time()
        try:
            device = "cpu"
            if self.allow_cuda:
                try:
                    import ctranslate2
                    if ctranslate2.get_cuda_device_count() > 0:
                        free, _ = gpu_free_mb()
                        if free is None or free >= MIN_FREE_VRAM_MB:
                            device = "cuda"
                        else:
                            log.info("stt: only %s MB VRAM free, using CPU", free)
                except Exception as e:
                    log.info("stt: CUDA check failed (%s), using CPU", e)
            try:
                self._whisper = self._make_whisper(device)
                self._warm_whisper()
            except Exception as e:
                if device != "cuda":
                    raise
                log.warning("stt: CUDA load failed (%s); falling back to CPU", e)
                self._whisper = None
                device = "cpu"
                self._whisper = self._make_whisper("cpu")
                self._warm_whisper()
            self.stt_device = device
            self.stt_state = "ready"
            log.info("stt ready: large-v3-turbo on %s in %.2fs", device, time.time() - t)
        except Exception as e:
            self.stt_state = "error"
            self.stt_error = str(e)
            log.exception("stt load failed")
        finally:
            self._stt_ready.set()

    def _warm_whisper(self):
        import numpy as np
        rng = np.random.default_rng(0)
        audio = (rng.standard_normal(16000) * 0.01).astype("float32")   # 1 s of faint noise: initializes CUDA kernels
        segs, _ = self._whisper.transcribe(audio, language="en", beam_size=1, vad_filter=False,
                                           without_timestamps=True, condition_on_previous_text=False)
        list(segs)

    def _cpu_fallback(self):
        log.warning("stt: switching to CPU after a CUDA error")
        self._whisper = None
        try:
            import gc
            gc.collect()
        except Exception:
            pass
        self._whisper = self._make_whisper("cpu")
        self.stt_device = "cpu"

    def transcribe(self, data, lang=None):
        if not self._stt_ready.wait(180) or self.stt_state != "ready":
            raise RuntimeError("speech-to-text is not available: %s" % (self.stt_error or "still loading"))
        audio = decode_capped(data)      # PyAV (bundled FFmpeg): webm/opus, ogg, wav, mp3; never decodes past 60 s
        seconds = len(audio) / 16000.0
        if seconds < 0.1:
            return "", lang or "", seconds
        with self._stt_lock:
            for attempt in (1, 2):
                try:
                    beam = 5 if self.stt_device == "cuda" else 1
                    segs, info = self._whisper.transcribe(audio, language=lang or None, beam_size=beam,
                                                          vad_filter=True, condition_on_previous_text=False,
                                                          hotwords=NAME_HINT)
                    text = " ".join(s.text.strip() for s in segs).strip()
                    return text, info.language, seconds
                except RuntimeError as e:
                    if attempt == 1 and self.stt_device == "cuda" and ("out of memory" in str(e).lower() or "cuda" in str(e).lower()):
                        self._cpu_fallback()
                        continue
                    raise

    # ---- kokoro
    def load_tts(self):
        t = time.time()
        try:
            from kokoro_onnx import Kokoro
            self._kokoro = Kokoro(str(KOKORO_MODEL), str(KOKORO_VOICES))
            self._voices = sorted(self._kokoro.get_voices())
            global DEFAULT_VOICE
            DEFAULT_VOICE = next((v for v in VOICE_PREFERENCE if v in self._voices), self._voices[0])
            self._kokoro.create("Ready.", voice=DEFAULT_VOICE, speed=1.0, lang="en-us")   # warm the ONNX session
            self.tts_state = "ready"
            log.info("tts ready: kokoro v1.0 (cpu onnxruntime), %d voices, in %.2fs", len(self._voices), time.time() - t)
        except Exception as e:
            self.tts_state = "error"
            self.tts_error = str(e)
            log.exception("tts load failed")
        finally:
            self._tts_ready.set()

    def voices(self):
        self._tts_ready.wait(120)
        return list(self._voices)

    def synth(self, text, voice=DEFAULT_VOICE, speed=1.0):
        if not self._tts_ready.wait(120) or self.tts_state != "ready":
            raise RuntimeError("text-to-speech is not available: %s" % (self.tts_error or "still loading"))
        if voice not in self._voices:
            voice = DEFAULT_VOICE
        lang = LANG_BY_PREFIX.get(voice[:1], "en-us")
        with self._tts_lock:
            samples, sr = self._kokoro.create(text, voice=voice, speed=float(speed), lang=lang)
        return samples, sr

    def preload(self):
        threading.Thread(target=self.load_tts, name="load-tts", daemon=True).start()
        threading.Thread(target=self.load_stt, name="load-stt", daemon=True).start()


def decode_capped(data, rate=16000):
    """Decode to 16 kHz mono float32 without ever holding more than MAX_AUDIO_SEC of samples
    (guards against decompression bombs: a small upload that expands to hours of audio)."""
    import av
    import numpy as np
    cap = int((MAX_AUDIO_SEC + 0.5) * rate)
    with av.open(io.BytesIO(data), mode="r", metadata_errors="ignore") as c:
        if not c.streams.audio:
            raise ValueError("no audio stream")
        st = c.streams.audio[0]
        dur = None
        if c.duration:                                      # container metadata (microseconds)
            dur = c.duration / 1_000_000.0
        elif st.duration and st.time_base:
            dur = float(st.duration * st.time_base)
        if dur is not None and dur > MAX_AUDIO_SEC + 0.5:   # refuse before decoding anything
            raise TooLong()
        rs = av.AudioResampler(format="s16", layout="mono", rate=rate)
        chunks, n = [], 0

        def take(frames):
            nonlocal n
            for f in frames:
                a = f.to_ndarray().reshape(-1)
                n += a.size
                if n > cap:                                 # MediaRecorder webm has no duration: enforce while decoding
                    raise TooLong()
                chunks.append(a)
        for frame in c.decode(st):
            take(rs.resample(frame))
        take(rs.resample(None))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def ensure_voice_token():
    """Read app\\voice-token.dat; create it (32 hex, ACL user + SYSTEM like token.dat) if missing."""
    import secrets
    try:
        t = TOKEN_FILE.read_text(encoding="ascii").strip()
        if re.fullmatch(r"[0-9a-f]{32}", t):
            return t
    except FileNotFoundError:
        pass
    t = secrets.token_hex(16)
    tmp = TOKEN_FILE.with_name(TOKEN_FILE.name + ".tmp-%d" % os.getpid())
    tmp.write_text(t, encoding="ascii")
    user = "%s\\%s" % (os.environ.get("USERDOMAIN", ""), os.environ.get("USERNAME", ""))
    subprocess.run(["icacls", str(tmp), "/inheritance:r", "/grant:r", user + ":F", "*S-1-5-18:F"],
                   capture_output=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        os.link(tmp, TOKEN_FILE)        # fails if the helper created it meanwhile: then use theirs
    except FileExistsError:
        pass
    finally:
        try:
            tmp.unlink()
        except Exception:
            pass
    return TOKEN_FILE.read_text(encoding="ascii").strip()


def to_wav(samples, sr):
    import numpy as np
    pcm = (np.clip(np.asarray(samples, dtype="float32"), -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm)
    return buf.getvalue()


_SENT = re.compile(r"(?<=[.!?…])[\"')\]]*\s+|\n+")


def split_sentences(text, max_len=280):
    out = []
    for s in _SENT.split(text):
        s = (s or "").strip()
        if not s:
            continue
        while len(s) > max_len:        # very long sentence: cut at a comma/semicolon/space near the limit
            cut = max(s.rfind(", ", 0, max_len), s.rfind("; ", 0, max_len))
            if cut < max_len // 3:
                cut = s.rfind(" ", 0, max_len)
            if cut <= 0:
                cut = max_len
            out.append(s[:cut + 1].strip())
            s = s[cut + 1:].strip()
        if s:
            out.append(s)
    # glue very short fragments ("Hi.") to the next one so each frame is worth a round of synthesis
    merged = []
    for s in out:
        if merged and len(merged[-1]) < 12:
            merged[-1] = merged[-1] + " " + s
        else:
            merged.append(s)
    return merged


# ---------------------------------------------------------------- HTTP
class Service:
    def __init__(self, token, models, idle_sec):
        self.token = token
        self.models = models
        self.idle_sec = idle_sec
        self.last_used = time.time()
        self.active = 0
        self.lock = threading.Lock()
        self.started = time.time()
        self.httpd = None

    def touch(self, delta=0, use=True):
        with self.lock:
            if use:                      # /health (status polling) does not count as use, so polling never keeps it alive
                self.last_used = time.time()
            self.active += delta

    def reload_token(self):
        try:
            t = TOKEN_FILE.read_text(encoding="ascii").strip()
            if re.fullmatch(r"[0-9a-f]{32}", t):
                self.token = t
        except Exception:
            pass


class Handler(BaseHTTPRequestHandler):
    server_version = "HGVoice/1.0"
    sys_version = ""
    protocol_version = "HTTP/1.1"
    timeout = SOCKET_TIMEOUT            # applied to every connection socket by StreamRequestHandler.setup()
    svc: Service = None

    def log_message(self, fmt, *args):      # default access log goes to stderr; keep it quiet
        pass

    # ---- helpers
    def _cors(self):
        if self.headers.get("Origin") == ALLOWED_ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ALLOWED_ORIGIN)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Expose-Headers", "X-HG-Audio-Seconds, X-HG-Ms")

    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self._cors()
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _err(self, code, msg):
        self._send(code, {"ok": False, "message": msg})

    def _host_origin_ok(self):
        if self.headers.get("Host") != HOST_HDR:
            return False
        o = self.headers.get("Origin")
        return o is None or o == ALLOWED_ORIGIN

    def _authed(self):
        if not self._host_origin_ok():
            return False
        tok = self.headers.get("X-HG-Token") or ""
        if hmac.compare_digest(tok.encode(), self.svc.token.encode()):
            return True
        self.svc.reload_token()          # token.dat is stable, but pick up a regenerated one without a restart
        return hmac.compare_digest(tok.encode(), self.svc.token.encode())

    def _read_body(self, cap):
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            raise ValueError("chunked bodies are not accepted")
        try:
            n = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            raise ValueError("bad length")
        if n < 0 or n > cap:
            raise OverflowError
        data = b""
        while len(data) < n:
            chunk = self.rfile.read(n - len(data))
            if not chunk:
                break
            data += chunk
        return data

    def _drain(self):
        try:
            n = int(self.headers.get("Content-Length") or "0")
            if 0 < n <= MAX_AUDIO_BYTES:
                self.rfile.read(n)
        except Exception:
            pass

    # ---- verbs
    def do_OPTIONS(self):
        # CORS preflight carries no token; only the PC Manager page origin gets an answer
        if not self._host_origin_ok() or self.headers.get("Origin") != ALLOWED_ORIGIN:
            self.close_connection = True
            return self._send(403, {"ok": False, "message": "Forbidden"})
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", ALLOWED_ORIGIN)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "X-HG-Token, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        if self.headers.get("Access-Control-Request-Private-Network") == "true":
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_HEAD(self):
        self.close_connection = True
        self._send(405, {"ok": False})

    def _dispatch(self, method):
        if not self._authed():
            self.close_connection = True
            if method == "POST":
                self._drain()
            return self._err(403, "Forbidden")
        u = urlsplit(self.path)
        path, q = u.path.rstrip("/") or "/", parse_qs(u.query)
        use = path != "/health"
        self.svc.touch(+1, use)
        try:
            if method == "GET" and path == "/health":
                return self._health()
            if method == "GET" and path == "/voices":
                return self._send(200, {"ok": True, "voices": self.svc.models.voices(), "default": DEFAULT_VOICE})
            if method == "POST" and path == "/stt":
                return self._stt(q)
            if method == "POST" and path in ("/tts", "/tts/stream"):
                return self._tts(stream=path.endswith("/stream"))
            if method == "POST" and path == "/shutdown":
                self._send(200, {"ok": True})
                log.info("shutdown requested")
                threading.Thread(target=self.svc.httpd.shutdown, daemon=True).start()
                return
            self.close_connection = True
            if method == "POST":
                self._drain()
            return self._err(404, "Not found")
        except Exception:
            log.exception("request %s %s failed", method, path)
            try:
                self._err(500, "Something went wrong. Details are in voice_service.log.")
            except Exception:
                pass
        finally:
            self.svc.touch(-1, use)

    def _health(self):
        m = self.svc.models
        self._send(200, {
            "ok": True, "stt": m.stt_state,
            "tts": m.tts_state, "sttDevice": m.stt_device, "sttModel": "large-v3-turbo",
            "ttsModel": "kokoro-v1.0", "voice": DEFAULT_VOICE, "name": "{{AI_NAME}}", "pid": os.getpid(), "port": PORT,
            "uptimeSec": int(time.time() - self.svc.started), "idleExitSec": self.svc.idle_sec,
        })

    def _stt(self, q):
        t0 = time.time()
        try:
            data = self._read_body(MAX_AUDIO_BYTES)
        except OverflowError:
            self.close_connection = True
            return self._err(413, "Audio is too big (5 MB max).")
        except ValueError as e:
            self.close_connection = True
            return self._err(400, str(e))
        if not data:
            return self._err(400, "No audio was sent.")
        lang = (q.get("lang") or [None])[0]
        if lang and not re.fullmatch(r"[a-z]{2,3}", lang):
            lang = None
        try:
            text, det, secs = self.svc.models.transcribe(data, lang)
        except TooLong:
            return self._err(413, "Audio is too long (%d s max)." % MAX_AUDIO_SEC)
        except RuntimeError as e:
            if "not available" in str(e):
                return self._err(503, str(e))
            raise
        except Exception as e:       # undecodable audio
            log.info("stt: could not decode %d bytes (%s)", len(data), type(e).__name__)
            return self._err(415, "Couldn't read that audio. Send webm/opus or wav.")
        ms = int((time.time() - t0) * 1000)
        log.info("stt: %d bytes, %.1fs audio, lang=%s, %d chars, %d ms (%s)", len(data), secs, det, len(text), ms,
                 self.svc.models.stt_device)
        self._send(200, {"ok": True, "text": text, "lang": det, "seconds": round(secs, 2), "ms": ms})

    def _tts(self, stream):
        t0 = time.time()
        try:
            raw = self._read_body(MAX_JSON_BYTES)
            body = json.loads(raw.decode("utf-8") or "{}")
        except OverflowError:
            self.close_connection = True
            return self._err(413, "Too much text.")
        except Exception:
            return self._err(400, "Send JSON {text, voice?}.")
        if not isinstance(body, dict):
            return self._err(400, "Send JSON {text, voice?}.")
        text = body.get("text")
        if not isinstance(text, str) or not text.strip():
            return self._err(400, "No text.")
        text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", text)
        # chat replies may carry markdown and emoji: speak the words, not the symbols
        text = re.sub(r"https?://\S+", "", text)
        text = re.sub(r"[*_#`~>|]+", " ", text)
        text = re.sub(r"[\U00010000-\U0010FFFF☀-➿️]", "", text)
        text = re.sub(r"[ \t]+", " ", text).strip()
        if not text:
            return self._err(400, "Nothing to say.")
        if len(text) > MAX_TTS_CHARS:
            return self._err(413, "Too much text (%d characters max)." % MAX_TTS_CHARS)
        voice = body.get("voice") if isinstance(body.get("voice"), str) else DEFAULT_VOICE
        try:
            speed = float(body.get("speed", 1.0))
        except (TypeError, ValueError):
            speed = 1.0
        speed = min(2.0, max(0.5, speed))
        m = self.svc.models
        if not stream:
            try:
                samples, sr = m.synth(text, voice, speed)
            except RuntimeError as e:
                return self._err(503, str(e))
            wav = to_wav(samples, sr)
            ms = int((time.time() - t0) * 1000)
            secs = len(samples) / float(sr)
            log.info("tts: %d chars -> %.1fs audio, %d ms", len(text), secs, ms)
            return self._send(200, wav, "audio/wav", {"X-HG-Audio-Seconds": "%.2f" % secs, "X-HG-Ms": str(ms)})
        # streaming: chunked, one length-prefixed WAV per sentence
        if m.tts_state != "ready" and not m._tts_ready.wait(120):
            return self._err(503, "text-to-speech is still loading")
        if m.tts_state != "ready":
            return self._err(503, "text-to-speech is not available")
        parts = split_sentences(text)
        self.send_response(200)
        self.send_header("Content-Type", "application/x-hg-wav-frames")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self._cors()
        self.end_headers()
        first_ms, total = None, 0.0
        try:
            for p in parts:
                samples, sr = m.synth(p, voice, speed)
                wav = to_wav(samples, sr)
                frame = struct.pack("<I", len(wav)) + wav
                self.wfile.write(b"%X\r\n" % len(frame) + frame + b"\r\n")
                self.wfile.flush()
                total += len(samples) / float(sr)
                if first_ms is None:
                    first_ms = int((time.time() - t0) * 1000)
                self.svc.touch()
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (ConnectionError, OSError):
            log.info("tts stream: client went away")
            self.close_connection = True
            return
        log.info("tts stream: %d chars, %d frames, %.1fs audio, first frame %s ms, total %d ms", len(text), len(parts),
                 total, first_ms, int((time.time() - t0) * 1000))


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False         # on Windows SO_REUSEADDR would let a 2nd copy bind the same port

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def port_in_use():
    s = socket.socket()
    s.settimeout(0.3)
    try:
        return s.connect_ex((HOST, PORT)) == 0
    finally:
        s.close()


def take_lock():
    """Single instance: an exclusive byte-range lock on voice_service.lock (released by Windows if we die)."""
    import msvcrt
    f = open(LOCK_FILE, "a+")
    try:
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        f.close()
        return None
    f.seek(0)
    f.truncate()
    f.write(str(os.getpid()))
    f.flush()
    return f


def idle_watch(svc):
    while True:
        time.sleep(10)
        try:
            with svc.lock:
                idle = time.time() - svc.last_used
                busy = svc.active > 0
            if not busy and idle >= svc.idle_sec:
                log.info("idle for %d s, exiting", int(idle))
                svc.httpd.shutdown()
                return
        except Exception:
            log.exception("idle watch")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--idle", type=int, default=1800, help="exit after this many seconds without requests")
    ap.add_argument("--cpu", action="store_true", help="never use CUDA")
    ap.add_argument("--no-preload", action="store_true", help="load models on first use instead of at start")
    a = ap.parse_args()
    setup_log()
    if port_in_use():
        log.info("port %d already in use, another copy is running (pid %d exits)", PORT, os.getpid())
        return 0
    lock = take_lock()
    if lock is None:
        log.info("another copy holds the lock (pid %d exits)", os.getpid())
        return 0
    try:
        token = ensure_voice_token()
    except Exception as e:
        log.error("cannot read/create voice-token.dat (%s); exiting", e)
        return 1
    if not re.fullmatch(r"[0-9a-f]{32}", token):
        log.error("voice-token.dat is not a valid token; exiting")
        return 1
    if not a.cpu:
        add_cuda_dll_dirs()
    models = Models(allow_cuda=not a.cpu)
    svc = Service(token, models, max(60, a.idle))
    Handler.svc = svc
    try:
        httpd = Server((HOST, PORT), Handler)
    except OSError as e:
        log.info("cannot bind %s:%d (%s), exiting", HOST, PORT, e)
        return 0
    svc.httpd = httpd
    log.info("listening on http://%s:%d (pid %d, idle exit %d s, preload %s)", HOST, PORT, os.getpid(), svc.idle_sec,
             not a.no_preload)
    if a.no_preload:
        # lazy: the first /stt or /tts loads (both start together so the second is warm by then)
        orig = models.transcribe, models.synth
        started = threading.Event()

        def kick():
            if not started.is_set():
                started.set()
                models.preload()
        models.transcribe = lambda *x, **k: (kick(), orig[0](*x, **k))[1]
        models.synth = lambda *x, **k: (kick(), orig[1](*x, **k))[1]
    else:
        models.preload()
    threading.Thread(target=idle_watch, args=(svc,), name="idle", daemon=True).start()
    log.info("idle watch started (stderr=%s)", type(sys.stderr).__name__)
    try:
        httpd.serve_forever(poll_interval=0.5)
    finally:
        httpd.server_close()
        log.info("stopped")
        try:
            lock.close()
            LOCK_FILE.unlink()
        except Exception:
            pass
    os._exit(0)     # don't wait on loader threads / CUDA teardown


if __name__ == "__main__":
    sys.exit(main())
