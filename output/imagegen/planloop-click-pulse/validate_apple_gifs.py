#!/usr/bin/env python3
"""Validate the Apple-style transparent idle and press GIF exports."""

from __future__ import annotations

from pathlib import Path

from PIL import Image


ROOT = Path(__file__).resolve().parent
SIZE = (320, 320)
IDLE = ROOT / "planloop-apple-idle-orbit-transparent.gif"
PRESS = ROOT / "planloop-apple-press-radial-transparent.gif"


def rgba_frames(path: Path) -> list[Image.Image]:
    with Image.open(path) as gif:
        frames: list[Image.Image] = []
        for index in range(gif.n_frames):
            gif.seek(index)
            frames.append(gif.convert("RGBA"))
        durations = []
        for index in range(gif.n_frames):
            gif.seek(index)
            durations.append(gif.info.get("duration", 0))
        loop = gif.info.get("loop")
        if path is IDLE:
            assert loop == 0, f"idle GIF must loop forever, got {loop!r}"
            assert sum(durations) == 1200, f"idle duration must be 1200ms, got {sum(durations)}"
        else:
            assert loop is None, f"press GIF must not loop, got {loop!r}"
            assert sum(durations) == 800, f"press duration must be 800ms, got {sum(durations)}"
        assert frames[0].size == SIZE, f"{path.name} must be 320x320"
        return frames


def opaque_black_pixels(frame: Image.Image) -> int:
    return sum(
        1
        for red, green, blue, alpha in frame.get_flattened_data()
        if alpha > 0 and max(red, green, blue) < 30
    )


def center_crop(frame: Image.Image) -> Image.Image:
    crop = frame.crop((82, 82, 238, 238))
    mask = Image.new("L", crop.size, 0)
    from PIL import ImageDraw
    ImageDraw.Draw(mask).ellipse((3, 3, 153, 153), fill=255)
    crop.putalpha(mask)
    return crop


def same_pixels(first: Image.Image, second: Image.Image) -> bool:
    # GIF palette optimization can shift a small number of visible edge
    # colors between frames even when the underlying center is static.
    deltas = [
        max(abs(a[channel] - b[channel]) for channel in range(3))
        for a, b in zip(first.get_flattened_data(), second.get_flattened_data())
        if a[3] > 0 or b[3] > 0
    ]
    if not deltas:
        return True
    changed = sum(delta > 8 for delta in deltas)
    return changed <= max(64, len(deltas) // 50) and sum(deltas) / len(deltas) <= 1.0


def changed_pixels(first: Image.Image, second: Image.Image) -> bool:
    return any(
        a != b
        for a, b in zip(first.get_flattened_data(), second.get_flattened_data())
        if a[3] > 0 or b[3] > 0
    )


def main() -> None:
    idle_frames = rgba_frames(IDLE)
    press_frames = rgba_frames(PRESS)

    for path, frames in ((IDLE, idle_frames), (PRESS, press_frames)):
        for index, frame in enumerate(frames):
            assert frame.getpixel((0, 0))[3] == 0, f"{path.name} frame {index} has an opaque corner"
            assert opaque_black_pixels(frame) < 1024, f"{path.name} frame {index} has a black background residue"

    idle_center = center_crop(idle_frames[0])
    for index, frame in enumerate(idle_frames[1:], start=1):
        assert same_pixels(idle_center, center_crop(frame)), (
            f"idle center changed in frame {index}"
        )
    assert same_pixels(idle_frames[0], idle_frames[-1]), "idle loop is not seamless"
    assert changed_pixels(idle_frames[0], idle_frames[len(idle_frames) // 2]), (
        "idle orbit has no visible particle motion"
    )
    assert changed_pixels(center_crop(press_frames[0]), center_crop(press_frames[5])), (
        "press center does not animate"
    )
    assert changed_pixels(press_frames[5], press_frames[-1]), (
        "press particle burst has no visible motion"
    )
    print("PASS Apple transparent GIF validation")


if __name__ == "__main__":
    main()
