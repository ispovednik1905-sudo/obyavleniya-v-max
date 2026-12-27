import json
import os
import sys

from faster_whisper import WhisperModel

audio_path = sys.argv[1]
model_name = sys.argv[2] if len(sys.argv) > 2 else "small"
cache_dir = os.environ.get("WHISPER_MODEL_DIR") or "/app/models/whisper"
os.makedirs(cache_dir, exist_ok=True)
model = WhisperModel(model_name, device="cpu", compute_type="int8", download_root=cache_dir)
segments, info = model.transcribe(audio_path, beam_size=1, vad_filter=True)
out_segments = []
for item in segments:
    text = (item.text or "").strip()
    if not text:
        continue
    out_segments.append({"start": float(item.start or 0), "end": float(item.end or 0), "text": text})
out = {
    "language": info.language,
    "language_probability": float(info.language_probability or 0),
    "segments": out_segments,
    "text": " ".join(s["text"] for s in out_segments).strip(),
}
sys.stdout.write(json.dumps(out, ensure_ascii=False))
