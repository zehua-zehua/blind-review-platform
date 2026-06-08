#!/usr/bin/env python3
"""Generate solid-color placeholder JPEG images for each case/option."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

IMAGE_DIR = Path(__file__).resolve().parent / "data" / "images"
IMAGE_DIR.mkdir(parents=True, exist_ok=True)

# Color palette for different cases - varied to look distinct
CASE_COLORS = [
    (232, 180, 184),  # case-01: soft pink (cherry blossom)
    (120, 140, 180),  # case-02: muted blue (moonlight)
    (180, 200, 220),  # case-03: light blue (seaside)
    (160, 170, 180),  # case-04: grey (city)
    (140, 120, 180),  # case-05: purple (sci-fi)
    (180, 210, 140),  # case-06: green (market)
    (80, 150, 180),   # case-07: teal (ocean)
    (200, 160, 100),  # case-08: amber (autumn)
    (140, 180, 140),  # case-09: sage green (zen)
    (180, 150, 120),  # case-10: brown (cafe)
]

# Slight variations for each option
OPTION_SHIFTS = [
    (0, 0, 0),
    (-15, -10, 10),
    (10, -15, -10),
    (-10, 10, -15),
    (15, 5, 5),
]

PROMPTS = [
    "春日樱花",
    "月下猫",
    "海边日出",
    "城市鸟瞰",
    "科幻天际线",
    "市场摊位",
    "深海珊瑚",
    "秋日小径",
    "禅意花园",
    "咖啡馆",
]

def clamp(v):
    return max(0, min(255, v))

for case_no in range(1, 11):
    base = CASE_COLORS[case_no - 1]
    for opt_no in range(1, 6):
        shift = OPTION_SHIFTS[opt_no - 1]
        r = clamp(base[0] + shift[0])
        g = clamp(base[1] + shift[1])
        b = clamp(base[2] + shift[2])

        img = Image.new("RGB", (640, 400), (r, g, b))
        draw = ImageDraw.Draw(img)

        # Add text label
        label = f"Case {case_no} / Option {opt_no}"
        sublabel = PROMPTS[case_no - 1]
        try:
            draw.text((20, 170), label, fill=(255, 255, 255, 200))
            draw.text((20, 200), sublabel, fill=(255, 255, 255, 160))
        except Exception:
            pass

        filename = f"case-{case_no:02d}-option-{opt_no:02d}.jpg"
        img.save(IMAGE_DIR / filename, "JPEG", quality=85)

print(f"Generated 50 placeholder images in {IMAGE_DIR}")
