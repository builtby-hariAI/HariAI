# Built by Hari - MIT License
"""AI Voice Studio - local text-to-speech, voice cloning and speech-to-text.

Runs entirely on this PC at http://127.0.0.1:7861 (no sign-in, nothing uploaded).
  Text to Speech : Kokoro (ONNX)          models in AI\\Voice\\Kokoro
  Voice Clone    : F5-TTS (SWivid)        model in AI\\Cache\\huggingface
  Speech to Text : faster-whisper turbo   model in AI\\Voice\\Whisper
Outputs are saved to AI\\Outputs\\Audio.
"""
import os
import sys
import time
import datetime as dt
from pathlib import Path

VOICE_DIR = Path(__file__).resolve().parent
AI_DIR = VOICE_DIR.parent
os.environ.setdefault("HF_HOME", str(AI_DIR / "Cache" / "huggingface"))
os.environ.setdefault("TORCH_HOME", str(AI_DIR / "Cache" / "torch"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("GRADIO_ANALYTICS_ENABLED", "False")
os.environ.setdefault("WANDB_MODE", "disabled")
os.environ.setdefault("DO_NOT_TRACK", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
import warnings  # noqa: E402
warnings.filterwarnings("ignore", message=".*load_with_torchcodec.*")

import torch  # noqa: E402  (import first: puts CUDA/cuDNN DLLs on the search path for faster-whisper)
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

KOKORO_MODEL = VOICE_DIR / "Kokoro" / "kokoro-v1.0.onnx"
KOKORO_VOICES = VOICE_DIR / "Kokoro" / "voices-v1.0.bin"
WHISPER_DIR = VOICE_DIR / "Whisper" / "faster-whisper-large-v3-turbo"
OUT_DIR = AI_DIR / "Outputs" / "Audio"
OUT_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_VOICE = "af_heart"
LANG_BY_PREFIX = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi",
                  "i": "it", "j": "ja", "p": "pt-br", "z": "cmn"}
HAS_CUDA = torch.cuda.is_available()

_kokoro = None
_whisper = None
_f5 = None


def stamp(prefix, ext):
    return OUT_DIR / f"{prefix}_{dt.datetime.now():%Y%m%d_%H%M%S}.{ext}"


# ---------------- Kokoro ----------------
def get_kokoro():
    global _kokoro
    if _kokoro is None:
        from kokoro_onnx import Kokoro
        _kokoro = Kokoro(str(KOKORO_MODEL), str(KOKORO_VOICES))
    return _kokoro


def voice_list():
    try:
        voices = sorted(get_kokoro().get_voices())
    except Exception:
        return [DEFAULT_VOICE]
    if DEFAULT_VOICE in voices:
        voices.remove(DEFAULT_VOICE)
        voices.insert(0, DEFAULT_VOICE)
    return voices


def kokoro_tts(text, voice=DEFAULT_VOICE, speed=1.0, out_path=None):
    text = (text or "").strip()
    if not text:
        raise ValueError("Type some text first.")
    lang = LANG_BY_PREFIX.get(voice[:1], "en-us")
    samples, sr = get_kokoro().create(text, voice=voice, speed=float(speed), lang=lang)
    out = Path(out_path) if out_path else stamp(f"tts_{voice}", "wav")
    sf.write(str(out), samples, sr)
    return str(out)


# ---------------- Whisper ----------------
def get_whisper():
    global _whisper
    if _whisper is None:
        from faster_whisper import WhisperModel
        if HAS_CUDA:
            try:
                _whisper = WhisperModel(str(WHISPER_DIR), device="cuda", compute_type="float16")
            except Exception as e:  # fall back to CPU if CUDA libs are unhappy
                print(f"[whisper] CUDA failed ({e}); using CPU")
                _whisper = WhisperModel(str(WHISPER_DIR), device="cpu", compute_type="int8")
        else:
            _whisper = WhisperModel(str(WHISPER_DIR), device="cpu", compute_type="int8")
    return _whisper


def srt_time(t):
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


def transcribe(path, language=None):
    """Returns (text, segments). language=None -> auto-detect."""
    segments, info = get_whisper().transcribe(str(path), language=language or None,
                                              beam_size=5, vad_filter=True)
    segs = list(segments)
    text = " ".join(s.text.strip() for s in segs).strip()
    return text, segs


def write_srt(segs, out_path):
    lines = []
    for i, s in enumerate(segs, 1):
        lines += [str(i), f"{srt_time(s.start)} --> {srt_time(s.end)}", s.text.strip(), ""]
    Path(out_path).write_text("\n".join(lines), encoding="utf-8")
    return str(out_path)


# ---------------- F5-TTS ----------------
def get_f5():
    global _f5
    if _f5 is None:
        from f5_tts.api import F5TTS
        _f5 = F5TTS(model="F5TTS_v1_Base", device="cuda" if HAS_CUDA else "cpu")
    return _f5


def f5_clone(ref_audio, ref_text, gen_text, speed=1.0, out_path=None):
    if not ref_audio:
        raise ValueError("Upload or record a reference voice clip first.")
    gen_text = (gen_text or "").strip()
    if not gen_text:
        raise ValueError("Type the text you want spoken.")
    ref_text = (ref_text or "").strip()
    if not ref_text:
        ref_text, _ = transcribe(ref_audio)
    out = Path(out_path) if out_path else stamp("clone", "wav")
    get_f5().infer(ref_file=str(ref_audio), ref_text=ref_text, gen_text=gen_text,
                   speed=float(speed), file_wave=str(out), remove_silence=False)
    return str(out), ref_text


# ---------------- UI ----------------
def build_ui():
    import gradio as gr

    def ui_tts(text, voice, speed):
        try:
            t = time.time()
            out = kokoro_tts(text, voice, speed)
            return out, f"Saved to {out}  ({time.time() - t:.1f}s)"
        except Exception as e:
            raise gr.Error(str(e))

    def ui_ref_transcribe(ref_audio, current):
        if not ref_audio or (current or "").strip():
            return gr.update()
        try:
            text, _ = transcribe(ref_audio)
            return text
        except Exception as e:
            raise gr.Error(f"Could not transcribe the clip: {e}")

    def ui_ref_transcribe_force(ref_audio):
        if not ref_audio:
            raise gr.Error("Upload a reference clip first.")
        return transcribe(ref_audio)[0]

    def ui_clone(ref_audio, ref_text, gen_text, speed):
        try:
            t = time.time()
            out, used = f5_clone(ref_audio, ref_text, gen_text, speed)
            return out, used, f"Saved to {out}  ({time.time() - t:.1f}s)"
        except Exception as e:
            raise gr.Error(str(e))

    def ui_stt(file, lang):
        if not file:
            raise gr.Error("Upload an audio or video file first.")
        try:
            t = time.time()
            text, segs = transcribe(file, None if lang == "Auto-detect" else lang)
            base = stamp(Path(file).stem[:40], "txt")
            base.write_text(text, encoding="utf-8")
            srt = write_srt(segs, base.with_suffix(".srt"))
            return text, srt, f"Saved {base.name} and {Path(srt).name} to {OUT_DIR}  ({time.time() - t:.1f}s)"
        except Exception as e:
            raise gr.Error(str(e))

    with gr.Blocks(title="AI Voice Studio") as demo:
        gr.Markdown("# AI Voice Studio\nEverything runs on this PC. Files are saved in "
                    f"`{OUT_DIR}`.")
        with gr.Tab("Text to Speech"):
            gr.Markdown("Type text, pick a voice, press **Speak**. "
                        "`af_heart` is a natural US English voice. Voice names start with a language "
                        "letter (a = US English, b = UK English) and f/m (female/male).")
            tts_text = gr.Textbox(label="Text to read aloud", lines=5,
                                  value="Hello! This is my new AI voice studio.")
            with gr.Row():
                tts_voice = gr.Dropdown(voice_list(), value=DEFAULT_VOICE, label="Voice")
                tts_speed = gr.Slider(0.5, 2.0, value=1.0, step=0.05, label="Speed")
            tts_btn = gr.Button("Speak", variant="primary")
            tts_audio = gr.Audio(label="Result", type="filepath")
            tts_info = gr.Markdown()
            tts_btn.click(ui_tts, [tts_text, tts_voice, tts_speed], [tts_audio, tts_info])

        with gr.Tab("Voice Clone"):
            gr.Markdown("**Only clone voices you have permission to use.**\n\n"
                        "1. Upload or record 5-15 seconds of clear speech. "
                        "2. Its transcript fills in automatically (fix it if needed). "
                        "3. Type what the voice should say and press **Clone voice**. "
                        "The first run downloads the F5-TTS model (about 1.4 GB).")
            ref_audio = gr.Audio(label="Reference voice clip", type="filepath",
                                 sources=["upload", "microphone"])
            with gr.Row():
                ref_text = gr.Textbox(label="What is said in the clip (auto-filled)", lines=2, scale=4)
                ref_btn = gr.Button("Re-transcribe", scale=1)
            gen_text = gr.Textbox(label="Text to speak in that voice", lines=4)
            clone_speed = gr.Slider(0.5, 2.0, value=1.0, step=0.05, label="Speed")
            clone_btn = gr.Button("Clone voice", variant="primary")
            clone_audio = gr.Audio(label="Result", type="filepath")
            clone_info = gr.Markdown()
            ref_audio.change(ui_ref_transcribe, [ref_audio, ref_text], ref_text)
            ref_btn.click(ui_ref_transcribe_force, ref_audio, ref_text)
            clone_btn.click(ui_clone, [ref_audio, ref_text, gen_text, clone_speed],
                            [clone_audio, ref_text, clone_info])

        with gr.Tab("Speech to Text"):
            gr.Markdown("Upload an audio or video file and press **Transcribe**. "
                        "You get the text plus an .srt subtitle file.")
            stt_file = gr.File(label="Audio or video file", type="filepath",
                               file_types=["audio", "video"])
            stt_lang = gr.Dropdown(["Auto-detect", "en", "hi", "te", "ta", "es", "fr", "de", "ja", "zh"],
                                   value="Auto-detect", label="Language")
            stt_btn = gr.Button("Transcribe", variant="primary")
            stt_text = gr.Textbox(label="Transcript", lines=10)
            stt_srt = gr.File(label="Subtitles (.srt)")
            stt_info = gr.Markdown()
            stt_btn.click(ui_stt, [stt_file, stt_lang], [stt_text, stt_srt, stt_info])
    return demo


def self_test():
    """python voice_studio.py --test : Kokoro -> Whisper -> F5 clone, with timings."""
    text = "Hello, your new PC is ready."
    print(f"CUDA: {HAS_CUDA} {torch.cuda.get_device_name(0) if HAS_CUDA else ''} torch {torch.__version__}")
    t = time.time(); get_kokoro(); print(f"kokoro load {time.time() - t:.2f}s")
    t = time.time(); wav = kokoro_tts(text, DEFAULT_VOICE, 1.0, stamp("test_kokoro", "wav"))
    print(f"kokoro tts {time.time() - t:.2f}s -> {wav}")
    t = time.time(); get_whisper(); print(f"whisper load {time.time() - t:.2f}s device={_whisper.model.device}")
    t = time.time(); got, segs = transcribe(wav, "en")
    print(f"whisper stt {time.time() - t:.2f}s -> {got!r}")
    srt = write_srt(segs, stamp("test_whisper", "srt")); print(f"srt -> {srt}")
    t = time.time(); get_f5(); print(f"f5 load {time.time() - t:.2f}s")
    t = time.time()
    out, _ = f5_clone(wav, got, "This is a cloned voice test, made locally on the new computer.",
                      1.0, stamp("test_clone", "wav"))
    print(f"f5 clone {time.time() - t:.2f}s -> {out}")
    if HAS_CUDA:
        print(f"peak VRAM (torch) {torch.cuda.max_memory_allocated() / 2**30:.2f} GB")
    t = time.time(); got2, _ = transcribe(out, "en"); print(f"clone check {time.time() - t:.2f}s -> {got2!r}")


if __name__ == "__main__":
    if "--test" in sys.argv:
        self_test()
    else:
        build_ui().queue().launch(server_name="127.0.0.1", server_port=7861,
                                  inbrowser=False, share=False, show_error=True)
