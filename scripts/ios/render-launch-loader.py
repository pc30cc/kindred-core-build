#!/usr/bin/env python3
"""Draws the iOS launch image: the launch loader's first frame, as a picture.

iOS shows the launch image the instant the icon is tapped, before a single
line of the app has run; `LaunchView` only appears once the app has started.
With a flat colour there, the loader seemed to arrive late. With this, the
loader is on screen from the first instant, and `LaunchView` takes over in
the same place and starts it turning.

So this has to be `LaunchLoader` (ios/Webyar/Sources/App/WebyarApp.swift)
or `BubbleLoader` (Sources/DesignSystem/Components/BrandLoader.swift) at rest, to the pixel it can be: the same sizes, line widths, colours and
starting angles. It reads nothing from the Swift file — keep the numbers
below in step with it (the colours with `BrandPalette`, BrandFooter.swift)
and run this again after changing either:

    python3 scripts/ios/render-launch-loader.py                 # both brands
    python3 scripts/ios/render-launch-loader.py --brand respok  # one

One loader per brand, each into its own asset catalog: WebYar's — the kit's
speech bubble with its three dots, `BubbleLoader` at rest — into
Resources/Assets.xcassets, RESPOK's comet (`LaunchLoader`) into
Brands/Respok/Assets.xcassets (Signal, with Ink — white on a dark screen).
Each at 2x and 3x, light and dark (RESPOK's second colour, and so its track,
differs by appearance). Needs Pillow.

Angles follow SwiftUI's: 0 at three o'clock, increasing clockwise, because
the y axis points down.
"""
import argparse
import json
import math
import os
from PIL import Image, ImageDraw, ImageFilter

APP = os.path.join(os.path.dirname(__file__), '..', '..', 'ios', 'Webyar')

# LaunchLoader, in points.
CANVAS = 56          # room for the bead's glow beyond the ring
OUTER = 40           # outer ring diameter
INNER = 24           # inner arc diameter
OUTER_LINE = 2.5
INNER_LINE = 2.0
ARC = 0.32           # the comet's share of the circle
INNER_ARC = 0.22
COMET_ROTATION = -90 # `rotationEffect` of the comet at rest
INNER_ROTATION = 90  # `rotationEffect` of the inner arc at rest
BEAD = OUTER_LINE * 1.9
BEAD_GLOW = 3        # the bead's `shadow` radius

# BrandPalette, per brand: `deep` and `bright` run along the comet (`bright` is
# also its bead), `second` is the inner arc and `track` the faint ring, each
# per appearance.
INK = (0.086, 0.078, 0.169)     # RESPOK Ink #16142B
WHITE = (1.0, 1.0, 1.0)
BRANDS = {
    # WebYar brand kit: the symbol, in the icon's gradient #2EDFC0 → #0B8A78.
    'webyar': {
        'out': os.path.join(APP, 'Resources', 'Assets.xcassets', 'LaunchLoader.imageset'),
        'bubble': ((0.180, 0.875, 0.753), (0.043, 0.541, 0.471)),
    },
    # RESPOK brand kit, Thread / Signal: Signal Deep #D3361A → Signal #FF5A3C; Ink, or white on dark.
    'respok': {
        'out': os.path.join(APP, 'Brands', 'Respok', 'Assets.xcassets', 'LaunchLoader.imageset'),
        'deep': (0.827, 0.212, 0.102),
        'bright': (1.000, 0.353, 0.235),
        'second': {'light': INK, 'dark': WHITE},
        'track': {'light': INK, 'dark': WHITE},
    },
}

SUPERSAMPLE = 4

# BubbleLoader, in points, and the symbol's own numbers (`BrandBubble`).
BUBBLE_CANVAS = 72
BUBBLE_HEIGHT = 64
BUBBLE_BOX = (19.51, 9.9, 60.99, 80.18)
BUBBLE_START = (79.71, 44.57)
BUBBLE_CURVES = [
    ((81.46, 32.08), (75.22, 19.83), (64.09, 13.91)),
    ((52.95, 7.99), (39.30, 9.66), (29.93, 18.10)),
    ((20.56, 26.54), (17.47, 39.94), (22.20, 51.63)),
    ((26.92, 63.32), (38.45, 70.81), (51.05, 70.37)),
    ((41.17, 70.72), (33.25, 78.68), (32.97, 88.57)),
    ((32.95, 89.10), (32.53, 89.54), (32.00, 89.58)),
    ((56.47, 87.58), (76.29, 68.88), (79.71, 44.57)),
]
BUBBLE_DOTS = [(37.4, 40.39), (50.0, 40.39), (62.6, 40.39)]
BUBBLE_DOT = 5.1     # half a dot's diagonal


def lerp(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def comet_colour(brand, t):
    """The comet's AngularGradient: deep at 0% opacity → deep at 55% → bright."""
    deep, bright = brand['deep'], brand['bright']
    if t <= 0.55:
        rgb, alpha = deep, t / 0.55
    else:
        rgb, alpha = lerp(deep, bright, (t - 0.55) / 0.45), 1.0
    return rgb, alpha


def over(dst, rgb, alpha):
    """Source-over onto a premultiplied (r, g, b, a) pixel."""
    r, g, b, a = dst
    return (rgb[0] * alpha + r * (1 - alpha), rgb[1] * alpha + g * (1 - alpha),
            rgb[2] * alpha + b * (1 - alpha), alpha + a * (1 - alpha))


def render_bubble(brand, scale):
    """The symbol with its dots cut out, under its gradient (corner to corner)."""
    px = BUBBLE_CANVAS * scale * SUPERSAMPLE
    x0, y0, w, h = BUBBLE_BOX
    k = BUBBLE_HEIGHT * scale * SUPERSAMPLE / h

    def place(p):
        return (px / 2 + (p[0] - x0 - w / 2) * k, px / 2 + (p[1] - y0 - h / 2) * k)

    outline, p0 = [], BUBBLE_START
    for c1, c2, end in BUBBLE_CURVES:
        for n in range(64):
            t = n / 64
            a, b, c, d = (1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3
            outline.append(place(tuple(a * p0[i] + b * c1[i] + c * c2[i] + d * end[i] for i in (0, 1))))
        p0 = end
    mask = Image.new('L', (px, px), 0)
    draw = ImageDraw.Draw(mask)
    draw.polygon(outline, fill=255)
    for (x, y) in BUBBLE_DOTS:
        r = BUBBLE_DOT
        draw.polygon([place(q) for q in ((x, y - r), (x + r, y), (x, y + r), (x - r, y))], fill=0)

    start, stop = brand['bubble']
    (left, top), (right, bottom) = place((x0, y0)), place((x0 + w, y0 + h))
    dx, dy = right - left, bottom - top
    size = BUBBLE_CANVAS * scale
    image = Image.new('RGB', (size, size))
    image.putdata([
        tuple(round(v * 255) for v in lerp(start, stop, min(1, max(0, (
            ((i + 0.5) * SUPERSAMPLE - left) * dx + ((j + 0.5) * SUPERSAMPLE - top) * dy) / (dx * dx + dy * dy)))))
        for j in range(size) for i in range(size)
    ])
    image.putalpha(mask.resize((size, size), Image.LANCZOS))
    return image


def render(brand, scale, appearance):
    if 'bubble' in brand:
        return render_bubble(brand, scale)
    px = CANVAS * scale * SUPERSAMPLE
    unit = scale * SUPERSAMPLE          # pixels per point
    centre = px / 2
    track_rgb = brand['track'][appearance]
    second_rgb = brand['second'][appearance]

    def arc_hit(x, y, radius, line, start_deg, sweep_deg):
        """Where on the arc (0…1) the point falls, or None. Round caps."""
        dx, dy = x - centre, y - centre
        dist = math.hypot(dx, dy)
        half = line * unit / 2
        r = radius * unit
        angle = (math.degrees(math.atan2(dy, dx)) - start_deg) % 360
        if abs(dist - r) <= half and angle <= sweep_deg:
            return angle / sweep_deg
        for t, a in ((0.0, start_deg), (1.0, start_deg + sweep_deg)):
            ex, ey = centre + r * math.cos(math.radians(a)), centre + r * math.sin(math.radians(a))
            if math.hypot(x - ex, y - ey) <= half:
                return t
        return None

    pixels = []
    comet_sweep = ARC * 360
    for j in range(px):
        y = j + 0.5
        row = []
        for i in range(px):
            x = i + 0.5
            p = (0.0, 0.0, 0.0, 0.0)
            # The track: the whole outer circle, at 10%.
            if abs(math.hypot(x - centre, y - centre) - OUTER / 2 * unit) <= OUTER_LINE * unit / 2:
                p = over(p, track_rgb, 0.10)
            # The comet.
            t = arc_hit(x, y, OUTER / 2, OUTER_LINE, COMET_ROTATION, comet_sweep)
            if t is not None:
                rgb, alpha = comet_colour(brand, t)
                p = over(p, rgb, alpha)
            # The inner arc: the second colour at 55%.
            if arc_hit(x, y, INNER / 2, INNER_LINE, INNER_ROTATION, INNER_ARC * 360) is not None:
                p = over(p, second_rgb, 0.55)
            row.append(p)
        pixels.append(row)

    image = Image.new('RGBA', (px, px))
    image.putdata([
        (round(r / a * 255) if a else 0, round(g / a * 255) if a else 0,
         round(b / a * 255) if a else 0, round(a * 255))
        for row in pixels for (r, g, b, a) in row
    ])

    # The bead at the comet's head, over its own soft glow.
    head = math.radians(COMET_ROTATION + comet_sweep)
    bx = centre + OUTER / 2 * unit * math.cos(head)
    by = centre + OUTER / 2 * unit * math.sin(head)
    bead_r = BEAD / 2 * unit
    bright255 = tuple(round(c * 255) for c in brand['bright'])
    glow = Image.new('RGBA', (px, px), bright255 + (0,))
    glow_mask = Image.new('L', (px, px), 0)
    ImageDraw.Draw(glow_mask).ellipse((bx - bead_r, by - bead_r, bx + bead_r, by + bead_r), fill=round(0.9 * 255))
    glow_mask = glow_mask.filter(ImageFilter.GaussianBlur(BEAD_GLOW * unit / 2))
    glow.putalpha(glow_mask)
    image = Image.alpha_composite(image, glow)
    bead = Image.new('RGBA', (px, px), bright255 + (0,))
    bead_mask = Image.new('L', (px, px), 0)
    ImageDraw.Draw(bead_mask).ellipse((bx - bead_r, by - bead_r, bx + bead_r, by + bead_r), fill=255)
    bead.putalpha(bead_mask)
    image = Image.alpha_composite(image, bead)

    return image.resize((CANVAS * scale, CANVAS * scale), Image.LANCZOS)


def write(brand):
    out = brand['out']
    os.makedirs(out, exist_ok=True)
    images = []
    for appearance in ('light', 'dark'):
        for scale in (2, 3):
            name = f'LaunchLoader-{appearance}@{scale}x.png'
            render(brand, scale, appearance).save(os.path.join(out, name), optimize=True)
            entry = {'filename': name, 'idiom': 'universal', 'scale': f'{scale}x'}
            if appearance == 'dark':
                entry['appearances'] = [{'appearance': 'luminosity', 'value': 'dark'}]
            images.append(entry)
    with open(os.path.join(out, 'Contents.json'), 'w') as f:
        json.dump({'images': images, 'info': {'author': 'xcode', 'version': 1}}, f, indent=2)
        f.write('\n')
    print('wrote', os.path.normpath(out))


def main():
    parser = argparse.ArgumentParser(description='Draws the iOS launch image of each brand.')
    parser.add_argument('--brand', choices=sorted(BRANDS), help='only this brand (default: both)')
    args = parser.parse_args()
    for name in ([args.brand] if args.brand else list(BRANDS)):
        write(BRANDS[name])


if __name__ == '__main__':
    main()
