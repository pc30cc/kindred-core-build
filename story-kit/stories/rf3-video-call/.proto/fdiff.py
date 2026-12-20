# Frame-difference scan: mean abs diff between consecutive frames (downscaled), flags spikes
# (a jump or a flicker = a frame unlike both neighbours).
import sys, glob, os
from PIL import Image, ImageChops, ImageStat
d = sys.argv[1]; fps = 30
files = sorted(glob.glob(os.path.join(d, 'f*.png')))
def small(f): return Image.open(f).convert('L').resize((270, 480), Image.BILINEAR)
prev = None; diffs = []; ims = []
for f in files:
    im = small(f); ims.append(im)
    if prev is not None: diffs.append(ImageStat.Stat(ImageChops.difference(im, prev)).mean[0])
    prev = im
# flicker: frame i differs from i-1 and i+1 much more than i-1 differs from i+1
flick = []
for i in range(1, len(ims) - 1):
    a = ImageStat.Stat(ImageChops.difference(ims[i], ims[i-1])).mean[0]
    c = ImageStat.Stat(ImageChops.difference(ims[i+1], ims[i-1])).mean[0]
    b = ImageStat.Stat(ImageChops.difference(ims[i], ims[i+1])).mean[0]
    if min(a, b) > 1.0 and min(a, b) > 2.5 * c: flick.append((i, round(i / fps, 2), round(a, 2), round(b, 2), round(c, 2)))
print('frames', len(files))
top = sorted(range(len(diffs)), key=lambda i: -diffs[i])[:25]
print('largest consecutive diffs (frame, t, diff):')
for i in sorted(top): print(' ', i + 1, round((i + 1) / fps, 2), round(diffs[i], 2))
print('flicker candidates (frame, t, d_prev, d_next, d_prev_next):', flick if flick else 'none')
# jumps: a diff far above its neighbours' local median
import statistics
jumps = []
for i in range(len(diffs)):
    win = diffs[max(0, i - 4):i] + diffs[i + 1:i + 5]
    med = statistics.median(win) if win else 0
    if diffs[i] > 3.0 and diffs[i] > 4 * max(med, 0.3): jumps.append((i + 1, round((i + 1) / fps, 2), round(diffs[i], 2), round(med, 2)))
print('jump candidates (frame, t, diff, local median):', jumps if jumps else 'none')
