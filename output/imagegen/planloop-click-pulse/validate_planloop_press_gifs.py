#!/usr/bin/env python3
"""Validate generated PlanLoop click-state GIF assets."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from PIL import Image, ImageChops


OUT_DIR = Path(__file__).resolve().parent
GIFS = sorted(OUT_DIR.glob("planloop-*.gif"))


def alpha_bounds(image: Image.Image) -> tuple[int, int] | None:
    alpha = image.getchannel("A")
    return alpha.getextrema()


def decode_playback_frames(path: Path) -> list[Image.Image]:
    result = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
        check=True,
        capture_output=True,
    )
    stride = 320 * 320 * 4
    assert len(result.stdout) % stride == 0, f"{path.name}: invalid decoded frame stream"
    return [
        Image.frombytes("RGBA", (320, 320), result.stdout[offset : offset + stride])
        for offset in range(0, len(result.stdout), stride)
    ]


def main() -> None:
    assert len(GIFS) == 12, f"expected 12 GIFs, found {len(GIFS)}"
    manifest = json.loads((OUT_DIR / "manifest.json").read_text())
    assert len(manifest) == 12, f"manifest expected 12 entries, found {len(manifest)}"
    for path in GIFS:
        transparent = "-transparent.gif" in path.name
        with Image.open(path) as gif:
            assert gif.size == (320, 320), f"{path.name}: size={gif.size}"
            assert gif.info.get("loop") is None, f"{path.name}: unexpected loop={gif.info.get('loop')}"
            durations: list[int] = []
            for frame_index in range(gif.n_frames):
                gif.seek(frame_index)
                durations.append(int(gif.info.get("duration") or 0))
            assert 720 <= sum(durations) <= 900, f"{path.name}: duration={sum(durations)}ms"
        decoded = decode_playback_frames(path)
        assert 12 <= len(decoded) <= 24, f"{path.name}: decoded frames={len(decoded)}"
        first = decoded[0]
        active = decoded[len(decoded) // 3]
        last = decoded[-1]
        assert ImageChops.difference(first.convert("RGB"), active.convert("RGB")).getbbox() is not None, f"{path.name}: no press-frame change"
        assert ImageChops.difference(first.convert("RGB"), last.convert("RGB")).getbbox() is None, f"{path.name}: final frame is not idle"
        minimum, maximum = alpha_bounds(first)
        if transparent:
            assert minimum == 0, f"{path.name}: transparent export has no transparent pixels"
            for image in decoded:
                assert not any(
                    alpha > 0 and red > 240 and green < 20 and blue > 240
                    for red, green, blue, alpha in image.get_flattened_data()
                ), f"{path.name}: opaque magenta matte pixel found"
        else:
            assert minimum == 255 and maximum == 255, f"{path.name}: black export is not opaque"
        print(f"PASS {path.name} size=320x320 frames={len(durations)} duration={sum(durations)}ms loop=none transparent={transparent}")


if __name__ == "__main__":
    main()
