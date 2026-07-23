#!/usr/bin/env python3
"""Generate PlanLoop click-only particle GIF variants.

The supplied GIF is used as the locked center source for the A variants. The
B variants are deterministic vector refinements inspired by the generated
logo explorations; all particle motion is rendered procedurally so the
transparent and black-background exports stay pixel-aligned.
"""

from __future__ import annotations

import json
import math
import random
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter


ROOT = Path(__file__).resolve().parents[3]
SOURCE_GIF = Path("/Users/md/Downloads/planloop_06_click_bounce_path_pulse.gif")
PLANLOOP_LOGO_PNG = ROOT / "apps/browser-extension/assets/PlanLoop-Option-2-GPT-Web-256.png"
OUT_DIR = Path(__file__).resolve().parent
SIZE = 320
SCALE = 4
HI = SIZE * SCALE
CENTER = (SIZE / 2, SIZE / 2)
FRAME_COUNT = 20
FRAME_DURATION_MS = 40
APPLE_IDLE_FRAME_COUNT = 30
APPLE_IDLE_FRAME_DURATION_MS = 40
APPLE_PRESS_FRAME_COUNT = 20
APPLE_PRESS_FRAME_DURATION_MS = 40
APPLE_EXTENSION_BUTTON_SIZE = 42
APPLE_EXTENSION_PARTICLE_SIZE = 96
APPLE_EXTENSION_PARTICLE_SAFE_GAP = 4

BLUE = (18, 124, 245)
ORANGE = (255, 119, 0)
WHITE = (255, 255, 255)
BLACK = (0, 0, 0)


def rgba(color: tuple[int, int, int], alpha: int) -> tuple[int, int, int, int]:
    return (*color, max(0, min(255, int(alpha))))


def point_on_ellipse(rx: float, ry: float, angle: float) -> tuple[float, float]:
    return CENTER[0] + math.cos(angle) * rx, CENTER[1] + math.sin(angle) * ry


def arc_points(radius: float, start_deg: float, end_deg: float, count: int = 90) -> list[tuple[float, float]]:
    return [
        point_on_ellipse(radius, radius, math.radians(start_deg + (end_deg - start_deg) * i / count))
        for i in range(count + 1)
    ]


def highres_layer() -> Image.Image:
    return Image.new("RGBA", (HI, HI), (0, 0, 0, 0))


def draw_round_path(
    layer: Image.Image,
    points: list[tuple[float, float]],
    color: tuple[int, int, int],
    width: float,
    alpha: int = 255,
    cap_radius: float | None = None,
) -> None:
    draw = ImageDraw.Draw(layer, "RGBA")
    scaled = [(round(x * SCALE), round(y * SCALE)) for x, y in points]
    scaled_width = max(1, round(width * SCALE))
    draw.line(scaled, fill=rgba(color, alpha), width=scaled_width, joint="curve")
    radius = cap_radius if cap_radius is not None else width / 2
    for x, y in (scaled[0], scaled[-1]):
        r = round(radius * SCALE)
        draw.ellipse((x - r, y - r, x + r, y + r), fill=rgba(color, alpha))


def draw_dot(layer: Image.Image, x: float, y: float, radius: float, color: tuple[int, int, int], alpha: int, glow: float = 0.0) -> None:
    if alpha <= 0:
        return
    if glow:
        glow_layer = Image.new("RGBA", (HI, HI), (0, 0, 0, 0))
        glow_draw = ImageDraw.Draw(glow_layer, "RGBA")
        r = (radius + glow) * SCALE
        cx, cy = x * SCALE, y * SCALE
        glow_draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=rgba(color, max(1, alpha // 3)))
        glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(max(1, glow * SCALE / 2)))
        layer.alpha_composite(glow_layer)
    draw = ImageDraw.Draw(layer, "RGBA")
    r = radius * SCALE
    cx, cy = x * SCALE, y * SCALE
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=rgba(color, alpha))


def load_locked_center() -> Image.Image:
    with Image.open(SOURCE_GIF) as source:
        source.seek(20)
        frame = source.convert("RGBA")
    # Frame 20 has the cleanest central plate. The circular mask removes all
    # outer particles while keeping the white rim and blue/orange center.
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).ellipse((77, 77, 243, 243), fill=255)
    frame.putalpha(mask)
    return frame


def load_locked_center_apple() -> Image.Image:
    """Use the original PlanLoop P mark inside the Apple-style button."""
    with Image.open(SOURCE_GIF) as source:
        source.seek(20)
        frame = source.convert("RGBA")
    mask = Image.new("L", (SIZE, SIZE), 0)
    # The source frame contains a larger dark particle halo outside the
    # button. Keep only the white plate, blue ring, and thin dark edge.
    ImageDraw.Draw(mask).ellipse((87, 87, 233, 233), fill=255)
    frame.putalpha(ImageChops.multiply(frame.getchannel("A"), mask))

    # Remove the old blue/orange arc mark while preserving the source's clean
    # white plate and blue inner ring.
    ImageDraw.Draw(frame, "RGBA").ellipse((102, 102, 218, 218), fill=(255, 255, 255, 255))

    # Replace the source's noisy dark halo with one controlled, subtle rim.
    ImageDraw.Draw(frame, "RGBA").ellipse((86, 86, 234, 234), outline=(31, 41, 55, 105), width=2)

    # Use the extension's original transparent PlanLoop logo, rather than
    # redrawing or regenerating the brand mark.
    with Image.open(PLANLOOP_LOGO_PNG) as logo_source:
        logo = logo_source.convert("RGBA")
    logo_bbox = logo.getchannel("A").getbbox()
    if logo_bbox is None:
        raise ValueError(f"PlanLoop logo has no visible pixels: {PLANLOOP_LOGO_PNG}")
    # Keep the original mark recognizable after the 320px GIF is displayed
    # inside the extension's 68px floating button.
    logo = logo.crop(logo_bbox).resize((88, 106), Image.Resampling.LANCZOS)
    logo_position = ((SIZE - logo.width) // 2, (SIZE - logo.height) // 2)
    frame.alpha_composite(logo, logo_position)
    return frame


def vector_center(kind: str) -> Image.Image:
    layer = highres_layer()
    if kind == "refined_arc":
        draw_round_path(layer, arc_points(84, 204, 336), BLUE, 15, cap_radius=7.5)
        draw_round_path(layer, arc_points(84, 24, 156), ORANGE, 15, cap_radius=7.5)
    elif kind == "side_orbit":
        draw_round_path(layer, arc_points(84, 112, 248), BLUE, 15, cap_radius=7.5)
        draw_round_path(layer, arc_points(84, 292, 428), ORANGE, 15, cap_radius=7.5)
        draw_dot(layer, 160, 126, 7, BLUE, 245)
        draw_dot(layer, 160, 194, 7, ORANGE, 245)
    elif kind == "inner_accent":
        draw_round_path(layer, arc_points(84, 204, 336), BLUE, 15, cap_radius=7.5)
        draw_round_path(layer, arc_points(84, 24, 156), ORANGE, 15, cap_radius=7.5)
        draw_round_path(layer, arc_points(61, 210, 300), BLUE, 3.5, cap_radius=1.75)
        draw_round_path(layer, arc_points(61, 60, 150), ORANGE, 3.5, cap_radius=1.75)
    else:
        raise ValueError(f"unknown vector center: {kind}")
    return layer.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def press_scale(frame_index: int) -> float:
    # Press begins only after the initial idle frame, then rebounds and settles.
    values = (1.0, 1.0, 0.96, 0.94, 0.97, 1.03, 1.06, 1.03, 1.01, 1.0)
    if frame_index < len(values):
        return values[frame_index]
    return 1.0


def paste_scaled(base: Image.Image, source: Image.Image, scale: float) -> None:
    size = max(1, round(SIZE * scale))
    scaled = source.resize((size, size), Image.Resampling.LANCZOS)
    offset = (round((SIZE - size) / 2), round((SIZE - size) / 2))
    base.alpha_composite(scaled, offset)


def particle_canvas() -> Image.Image:
    return highres_layer()


def orbit_particles(layer: Image.Image, frame_index: int) -> None:
    if frame_index in (0, 1, FRAME_COUNT - 1):
        return
    progress = min(1.0, max(0.0, (frame_index - 1) / 15))
    rng = random.Random(2401)
    for band in range(2):
        for index in range(18):
            base = rng.random() * math.tau + index * math.tau / 18
            angle = base + progress * (0.72 if band == 0 else -0.6)
            rx = 101 + band * 8
            ry = 92 + band * 9
            x, y = point_on_ellipse(rx, ry, angle)
            alpha = round(24 + 140 * (0.5 + 0.5 * math.cos(index * 1.7 - progress * 5)))
            alpha = round(alpha * (1 - abs(progress - 0.53) * 0.45))
            color = BLUE if y < CENTER[1] else ORANGE
            radius = 0.55 + (index % 3) * 0.25
            draw_dot(layer, x, y, radius, color, alpha, glow=1.6 if index % 5 == 0 else 0.5)
    for y, color in ((62, BLUE), (258, ORANGE)):
        pulse = 0.5 + 0.5 * math.sin(progress * math.pi)
        draw_dot(layer, CENTER[0], y, 1.5 + pulse * 1.1, color, round(90 + 140 * pulse), glow=3.5)


def radial_particles(layer: Image.Image, frame_index: int) -> None:
    if frame_index in (0, 1, FRAME_COUNT - 1):
        return
    progress = min(1.0, max(0.0, (frame_index - 2) / 14))
    rng = random.Random(7321)
    for index in range(78):
        angle = rng.random() * math.tau + rng.uniform(-0.18, 0.18)
        start_radius = 74 + rng.random() * 11
        end_radius = 108 + rng.random() * 36
        radius = start_radius + (end_radius - start_radius) * progress
        radius += math.sin(index * 3.1 + progress * (4.0 + rng.random() * 2.0)) * (1.5 + rng.random() * 2.5)
        ellipse_x = 0.82 + rng.random() * 0.36
        ellipse_y = 0.78 + rng.random() * 0.44
        x, y = point_on_ellipse(radius * ellipse_x, radius * ellipse_y, angle)
        alpha = round(max(0, 205 * (1 - progress) ** 1.18) * (0.48 + rng.random() * 0.52))
        color = BLUE if y < CENTER[1] else ORANGE
        dot_radius = 0.4 + rng.random() * 1.05
        draw_dot(layer, x, y, dot_radius, color, alpha, glow=1.0 if index % 7 == 0 else 0.35)


def path_pulse(layer: Image.Image, frame_index: int) -> None:
    if frame_index in (0, 1, FRAME_COUNT - 1):
        return
    progress = min(1.0, max(0.0, (frame_index - 2) / 14))
    for arc_start, arc_end, color, offset in ((200, 340, BLUE, 0.0), (20, 160, ORANGE, 0.45)):
        for index in range(24):
            t = index / 23
            angle = math.radians(arc_start + (arc_end - arc_start) * t)
            x, y = point_on_ellipse(101, 101, angle)
            distance = abs(((t - ((progress + offset) % 1.0) + 0.5) % 1.0) - 0.5)
            highlight = max(0.0, 1.0 - distance / 0.22)
            alpha = round(22 + 195 * highlight)
            draw_dot(layer, x, y, 0.55 + highlight * 0.8, color, alpha, glow=1.8 * highlight)
    for angle, color in ((math.pi * 1.5, BLUE), (math.pi / 2, ORANGE)):
        x, y = point_on_ellipse(101, 101, angle)
        pulse = max(0.0, math.sin(progress * math.pi))
        draw_dot(layer, x, y, 1.1 + pulse * 1.6, color, round(60 + pulse * 180), glow=3.8)


PARTICLE_RENDERERS = {
    "orbit": orbit_particles,
    "radial": radial_particles,
    "path-pulse": path_pulse,
}


def render_frames(center: Image.Image, particle_style: str, background: tuple[int, int, int, int]) -> list[Image.Image]:
    frames: list[Image.Image] = []
    for frame_index in range(FRAME_COUNT):
        frame = Image.new("RGBA", (SIZE, SIZE), background)
        paste_scaled(frame, center, press_scale(frame_index))
        particles = particle_canvas()
        PARTICLE_RENDERERS[particle_style](particles, frame_index)
        particles = particles.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
        frame.alpha_composite(particles)
        frames.append(frame)
    return frames


def save_gif(
    frames: list[Image.Image],
    path: Path,
    transparent: bool,
    *,
    duration_ms: int = FRAME_DURATION_MS,
    loop: int | None = None,
) -> None:
    prepared: list[Image.Image] = []
    for frame in frames:
        if not transparent:
            prepared.append(frame.convert("RGB").quantize(colors=256, dither=Image.Dither.NONE))
            continue

        alpha = frame.getchannel("A")
        # Reserve palette index 0 for transparency. Quantizing the full RGBA
        # frame and hard-coding index 0 can hide real logo colors, so build a
        # palette with a dedicated key color and remap only transparent pixels.
        key_color = (255, 0, 255)
        # Keep the frame's own RGB values while quantizing. The transparent
        # pixels are remapped to index 0 afterwards, so the key color never
        # participates in edge blending and cannot leak as a purple fringe.
        rgb = frame.convert("RGB")
        quantized = rgb.quantize(colors=255, dither=Image.Dither.NONE)
        quantized_pixels = list(quantized.get_flattened_data())
        alpha_pixels = list(alpha.get_flattened_data())
        remapped = [0 if a < 96 else pixel + 1 for pixel, a in zip(quantized_pixels, alpha_pixels)]
        quantized.putdata(remapped)
        source_palette = quantized.getpalette()[: 255 * 3]
        palette = [*key_color, *source_palette]
        palette.extend([0] * (768 - len(palette)))
        quantized.putpalette(palette)
        prepared.append(quantized)

    save_options = {
        "save_all": True,
        "append_images": prepared[1:],
        "duration": duration_ms,
        "disposal": 2,
        "optimize": False,
    }
    if transparent:
        save_options["transparency"] = 0
    if loop is not None:
        save_options["loop"] = loop
    prepared[0].save(path, **save_options)


def apple_orbit_particles(layer: Image.Image, frame_index: int) -> None:
    progress = frame_index / (APPLE_IDLE_FRAME_COUNT - 1)
    rng = random.Random(9347)
    draw = ImageDraw.Draw(layer, "RGBA")
    for band in range(2):
        for index in range(35):
            base_angle = rng.random() * math.tau
            direction = 1 if band == 0 else -1
            angle = base_angle + direction * progress * math.tau
            radius_jitter = math.sin(index * 2.7 + progress * math.tau * 2) * (1.2 + rng.random() * 2.1)
            rx = 101 + band * 10 + radius_jitter
            ry = 93 + band * 11 + radius_jitter * 0.7
            x, y = point_on_ellipse(rx, ry, angle)
            shimmer = 0.5 + 0.5 * math.cos(index * 1.73 + progress * math.tau * 3)
            alpha = round(50 + 160 * shimmer)
            color = BLUE if y < CENTER[1] else ORANGE
            radius = 0.75 + rng.random() * 1.05
            draw_dot(layer, x, y, radius, color, alpha)

    for y, color in ((62, BLUE), (258, ORANGE)):
        pulse = 0.5 + 0.5 * math.sin(progress * math.tau)
        draw_dot(layer, CENTER[0], y, 0.8 + pulse * 0.65, color, round(46 + pulse * 54), glow=1.2)


def apple_radial_particles(layer: Image.Image, frame_index: int) -> None:
    if frame_index in (0, APPLE_PRESS_FRAME_COUNT - 1):
        return
    progress = min(1.0, max(0.0, (frame_index - 1) / (APPLE_PRESS_FRAME_COUNT - 2)))
    rng = random.Random(18731)
    for index in range(112):
        angle = rng.random() * math.tau + rng.uniform(-0.22, 0.22)
        start_radius = 78 + rng.random() * 12
        end_radius = 118 + rng.random() * 38
        radius = start_radius + (end_radius - start_radius) * progress
        radius += math.sin(index * 2.9 + progress * math.tau * 2) * (1.4 + rng.random() * 2.8)
        ellipse_x = 0.8 + rng.random() * 0.42
        ellipse_y = 0.78 + rng.random() * 0.48
        x, y = point_on_ellipse(radius * ellipse_x, radius * ellipse_y, angle)
        alpha = round(max(0, 220 * (1 - progress) ** 1.12) * (0.5 + rng.random() * 0.5))
        color = BLUE if y < CENTER[1] else ORANGE
        dot_radius = 0.65 + rng.random() * 1.25
        draw_dot(layer, x, y, dot_radius, color, alpha)


def apple_press_scale(frame_index: int) -> float:
    values = (1.0, 0.98, 0.95, 0.94, 0.98, 1.03, 1.06, 1.03, 1.01, 1.0)
    return values[frame_index] if frame_index < len(values) else 1.0


def render_apple_idle_frames(center: Image.Image) -> list[Image.Image]:
    frames: list[Image.Image] = []
    for frame_index in range(APPLE_IDLE_FRAME_COUNT):
        frame = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
        paste_scaled(frame, center, 1.0)
        particles = particle_canvas()
        apple_orbit_particles(particles, frame_index)
        frame.alpha_composite(particles.resize((SIZE, SIZE), Image.Resampling.LANCZOS))
        frames.append(frame)
    return frames


def render_apple_press_frames(center: Image.Image) -> list[Image.Image]:
    frames: list[Image.Image] = []
    for frame_index in range(APPLE_PRESS_FRAME_COUNT):
        frame = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
        paste_scaled(frame, center, apple_press_scale(frame_index))
        particles = particle_canvas()
        apple_radial_particles(particles, frame_index)
        frame.alpha_composite(particles.resize((SIZE, SIZE), Image.Resampling.LANCZOS))
        frames.append(frame)
    return frames


def strip_apple_center(frame: Image.Image) -> Image.Image:
    """Leave only particles outside the separate extension button layer."""
    outside_mask = Image.new("L", (SIZE, SIZE), 255)
    cutout_radius = SIZE * (APPLE_EXTENSION_BUTTON_SIZE / 2 + APPLE_EXTENSION_PARTICLE_SAFE_GAP) / APPLE_EXTENSION_PARTICLE_SIZE
    ImageDraw.Draw(outside_mask).ellipse(
        (
            round(CENTER[0] - cutout_radius),
            round(CENTER[1] - cutout_radius),
            round(CENTER[0] + cutout_radius),
            round(CENTER[1] + cutout_radius),
        ),
        fill=0,
    )
    particle_frame = frame.copy()
    particle_frame.putalpha(ImageChops.multiply(frame.getchannel("A"), outside_mask))
    return particle_frame


def write_apple_extension_assets(
    center: Image.Image,
    idle_frames: list[Image.Image],
    press_frames: list[Image.Image],
) -> dict[str, Path]:
    """Export a transparent logo plus particle-only animation layers.

    The glass button is rendered by the extension CSS. Keeping the source
    logo separate prevents an opaque white plate from hiding the page behind
    the button and lets the CSS glass parameters match the quick actions.
    """
    center_path = OUT_DIR / "planloop-apple-logo-transparent.png"
    with Image.open(PLANLOOP_LOGO_PNG) as logo_source:
        logo = logo_source.convert("RGBA")
    logo_bbox = logo.getchannel("A").getbbox()
    if logo_bbox is None:
        raise ValueError(f"PlanLoop logo has no visible pixels: {PLANLOOP_LOGO_PNG}")
    logo = logo.crop(logo_bbox).resize((23, 28), Image.Resampling.LANCZOS)
    logo_canvas = Image.new("RGBA", (APPLE_EXTENSION_BUTTON_SIZE, APPLE_EXTENSION_BUTTON_SIZE), (0, 0, 0, 0))
    logo_canvas.alpha_composite(
        logo,
        ((APPLE_EXTENSION_BUTTON_SIZE - logo.width) // 2, (APPLE_EXTENSION_BUTTON_SIZE - logo.height) // 2),
    )
    logo_canvas.save(center_path)

    idle_particles_path = OUT_DIR / "planloop-apple-idle-particles-transparent.gif"
    press_particles_path = OUT_DIR / "planloop-apple-press-particles-transparent.gif"
    save_gif(
        [strip_apple_center(frame) for frame in idle_frames],
        idle_particles_path,
        True,
        duration_ms=APPLE_IDLE_FRAME_DURATION_MS,
        loop=0,
    )
    save_gif(
        [strip_apple_center(frame) for frame in press_frames],
        press_particles_path,
        True,
        duration_ms=APPLE_PRESS_FRAME_DURATION_MS,
    )
    return {
        "center": center_path,
        "idle_particles": idle_particles_path,
        "press_particles": press_particles_path,
    }


def write_apple_previews(idle: Image.Image, press: Image.Image) -> None:
    preview = Image.new("RGB", (SIZE * 2, SIZE), (255, 255, 255))
    preview.paste(idle.convert("RGBA"), (0, 0), idle.getchannel("A"))
    preview.paste(press.convert("RGBA"), (SIZE, 0), press.getchannel("A"))
    preview.save(OUT_DIR / "planloop-apple-transparent-previews.png")


def generate_apple_assets() -> None:
    if not SOURCE_GIF.exists():
        raise FileNotFoundError(SOURCE_GIF)
    center = load_locked_center_apple()
    idle_frames = render_apple_idle_frames(center)
    press_frames = render_apple_press_frames(center)
    idle_path = OUT_DIR / "planloop-apple-idle-orbit-transparent.gif"
    press_path = OUT_DIR / "planloop-apple-press-radial-transparent.gif"
    save_gif(idle_frames, idle_path, True, duration_ms=APPLE_IDLE_FRAME_DURATION_MS, loop=0)
    save_gif(press_frames, press_path, True, duration_ms=APPLE_PRESS_FRAME_DURATION_MS)
    extension_assets = write_apple_extension_assets(center, idle_frames, press_frames)
    write_apple_previews(idle_frames[0], press_frames[5])
    manifest = [
        {
            "file": idle_path.name,
            "size": [SIZE, SIZE],
            "frames_requested": APPLE_IDLE_FRAME_COUNT,
            "duration_ms": APPLE_IDLE_FRAME_DURATION_MS,
            "loop": True,
            "center_motion": "locked",
            "particle_count": 70,
        },
        {
            "file": press_path.name,
            "size": [SIZE, SIZE],
            "frames_requested": APPLE_PRESS_FRAME_COUNT,
            "duration_ms": APPLE_PRESS_FRAME_DURATION_MS,
            "loop": False,
            "center_motion": "press-rebound",
            "particle_count": 112,
        },
        {
            "file": extension_assets["center"].name,
            "role": "static-transparent-logo",
        },
        {
            "file": extension_assets["idle_particles"].name,
            "role": "idle-particles-only",
            "loop": True,
            "particle_count": 70,
        },
        {
            "file": extension_assets["press_particles"].name,
            "role": "press-particles-only",
            "loop": False,
            "particle_count": 112,
        },
    ]
    (OUT_DIR / "apple-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({
        "files": [str(idle_path), str(press_path), *[str(path) for path in extension_assets.values()]],
        "preview": str(OUT_DIR / "planloop-apple-transparent-previews.png"),
    }, ensure_ascii=False))


def load_gif_frames(path: Path) -> list[Image.Image]:
    frames: list[Image.Image] = []
    with Image.open(path) as gif:
        for index in range(gif.n_frames):
            gif.seek(index)
            frames.append(gif.convert("RGBA"))
    return frames


def write_contact_sheet(images: list[Image.Image]) -> None:
    tile = 180
    columns = 4
    rows = math.ceil(len(images) / columns)
    sheet = Image.new("RGB", (columns * tile, rows * tile), (25, 25, 32))
    for index, source_frame in enumerate(images):
        frame = source_frame.copy()
        if frame.mode == "RGBA":
            matte = Image.new("RGBA", frame.size, (12, 12, 18, 255))
            matte.alpha_composite(frame)
            frame = matte.convert("RGB")
        frame.thumbnail((tile - 18, tile - 18), Image.Resampling.LANCZOS)
        x = (index % columns) * tile + (tile - frame.width) // 2
        y = (index // columns) * tile + (tile - frame.height) // 2
        sheet.paste(frame, (x, y))
    sheet.save(OUT_DIR / "planloop-click-pulse-contact-sheet.png")


def main() -> None:
    if not SOURCE_GIF.exists():
        raise FileNotFoundError(SOURCE_GIF)
    for stale in OUT_DIR.glob("planloop-*.gif"):
        stale.unlink()
    locked = load_locked_center()
    centers = {
        "a-locked": locked,
        "b-refined-arc": vector_center("refined_arc"),
        "c-side-orbit": vector_center("side_orbit"),
        "d-inner-accent": vector_center("inner_accent"),
    }
    jobs = [
        ("a-locked", "orbit"),
        ("a-locked", "radial"),
        ("a-locked", "path-pulse"),
        ("b-refined-arc", "orbit"),
        ("c-side-orbit", "radial"),
        ("d-inner-accent", "path-pulse"),
    ]
    output_paths: list[Path] = []
    preview_images: list[Image.Image] = []
    manifest: list[dict[str, object]] = []
    for center_name, particle_style in jobs:
        transparent_frames = render_frames(centers[center_name], particle_style, (0, 0, 0, 0))
        for background_name, transparent in (("transparent", True), ("black", False)):
            frames = transparent_frames
            if not transparent:
                frames = []
                for transparent_frame in transparent_frames:
                    matte = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 255))
                    matte.alpha_composite(transparent_frame)
                    frames.append(matte)
            name = f"planloop-{center_name}-{particle_style}-{background_name}.gif"
            path = OUT_DIR / name
            save_gif(frames, path, transparent)
            output_paths.append(path)
            preview_images.append(frames[min(6, len(frames) - 1)].copy())
            manifest.append({
                "file": name,
                "center": center_name,
                "particle_style": particle_style,
                "background": background_name,
                "size": [SIZE, SIZE],
                "frames": FRAME_COUNT,
                "duration_ms": FRAME_DURATION_MS,
                "loop": False,
            })
    write_contact_sheet(preview_images)
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"count": len(output_paths), "output_dir": str(OUT_DIR), "contact_sheet": str(OUT_DIR / "planloop-click-pulse-contact-sheet.png")}, ensure_ascii=False))


if __name__ == "__main__":
    if "--apple" in sys.argv:
        generate_apple_assets()
    else:
        main()
