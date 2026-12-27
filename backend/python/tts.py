import os
import sys

import torch

text = sys.argv[1][:800]
out_path = sys.argv[2]
os.makedirs(os.path.dirname(out_path), exist_ok=True)
torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
cache_dir = os.environ.get("TORCH_HOME") or "/app/models/torch"
os.environ["TORCH_HOME"] = cache_dir
model = None
speaker = None
last_error = None
for speaker_name in ("v4_ru", "v3_1_ru"):
    try:
        model, _ = torch.hub.load(
            "snakers4/silero-models",
            "silero_tts",
            language="ru",
            speaker=speaker_name,
            trust_repo=True,
        )
        speaker = "aidar"
        break
    except Exception as exc:  # pragma: no cover
        last_error = exc
        model = None
if model is None:
    raise RuntimeError(f"silero_model_unavailable: {last_error}")
model.save_wav(text=text, speaker=speaker, sample_rate=48000, audio_path=out_path)
