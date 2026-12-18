"""Qwen-ASR 官方 Python 接口。仅高质量模式运行，输入为单声道 16 kHz float32。"""
import contextlib
import json
from pathlib import Path
import sys


def serve():
    import numpy as np
    import torch
    from qwen_asr import Qwen3ASRModel

    if sys.argv[1] == "--version":
        print("Qwen3-ASR + ForcedAligner", file=sys.__stdout__)
        return

    folder = Path(sys.argv[1])
    torch.set_num_threads(min(6, torch.get_num_threads()))
    settings = dict(dtype=torch.float32, device_map="cpu", local_files_only=True)
    model = Qwen3ASRModel.from_pretrained(
        str(folder / "qwenAsr"), **settings,
        forced_aligner=str(folder / "qwenAlign"), forced_aligner_kwargs=settings,
        max_inference_batch_size=4, max_new_tokens=128,
    )
    for line in sys.stdin.buffer:
        size, ranges = json.loads(line)
        if not 0 < size <= 600 * 16000 * 4 or size % 4:
            raise ValueError("Invalid PCM length")
        pcm = sys.stdin.buffer.read(size)
        if len(pcm) != size:
            raise EOFError("Incomplete PCM")
        samples = np.frombuffer(pcm, dtype="<f4")
        clips = [(samples[start:end].copy(), 16000) for start, end, *_ in ranges]
        with torch.inference_mode():
            results = model.transcribe(audio=clips, language="Chinese", return_time_stamps=True)
        result = [
            {"text": r.text, "words": [
                {"text": token.text, "start": token.start_time, "end": token.end_time}
                for token in (r.time_stamps or [])
            ]} for r in results
        ]
        print(json.dumps(result, ensure_ascii=True, allow_nan=False), file=sys.__stdout__, flush=True)


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        serve()
