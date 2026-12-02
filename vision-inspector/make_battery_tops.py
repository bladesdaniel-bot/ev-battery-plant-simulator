r"""Makes a synthetic dataset of cylindrical battery cell tops (2170-style positive end) for the vision inspector.

Good tops vary the way real ones do on a line: position, rotation, lighting and the fine brushed texture of the
nickel-plated cap. Defect tops add scratches or dents on the cap, or a ding on the rolled rim, with real 3D shading,
plus a mask showing where the defect is.

Run from the vision-inspector folder:  .\.venv\Scripts\python.exe make_battery_tops.py
Writes datasets/BatteryTop in the folder layout anomalib expects:
  train/good (200)   test/good (30)   test/scratch (30)   test/dent (30)   test/rim_ding (30)
  ground_truth/<defect>/<n>_mask.png
"""
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = Path("datasets/BatteryTop")
S = 512          # drawn at 512 px, saved at 256 px so edges are smooth
SIZE = 256
COUNTS = {("train", "good"): 200, ("test", "good"): 30, ("test", "scratch"): 30, ("test", "dent"): 30,
          ("test", "rim_ding"): 30}
rng = np.random.default_rng(2170)

yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)


def smooth_noise(scale: float, amp: float) -> np.ndarray:
    """Soft random variation: low-res noise blown up to full size."""
    n = max(2, int(S / scale))
    small = Image.fromarray((rng.random((n, n)) * 255).astype(np.uint8))
    return (np.asarray(small.resize((S, S), Image.BICUBIC), np.float32) / 255 - 0.5) * 2 * amp


def cell_top(defect: str | None):
    cx, cy = S / 2 + rng.uniform(-8, 8), S / 2 + rng.uniform(-8, 8)
    rot = rng.uniform(0, 2 * math.pi)                    # where the vent holes sit
    light = rng.uniform(0, 2 * math.pi)                  # direction of the ring light's hot side
    lx, ly = math.cos(light), math.sin(light)
    gain = rng.uniform(0.92, 1.08)

    dx, dy = xx - cx, yy - cy
    r = np.hypot(dx, dy)
    ang = np.arctan2(dy, dx)
    ux, uy = dx / np.maximum(r, 1), dy / np.maximum(r, 1)  # outward direction at each pixel
    facing = ux * lx + uy * ly                               # +1 on the lit side, -1 opposite

    # Fixture / tray behind the cell.
    img = np.full((S, S), 38.0, np.float32) + smooth_noise(40, 4)

    # Can wall and rolled crimp: a bright metal ring that is lit on one side.
    rim = (r > 214) & (r < 236)
    img[rim] = 120 + 55 * facing[rim] + 18 * np.cos((r[rim] - 214) / 22 * math.pi)
    img[(r >= 236) & (r < 240)] = 60

    # Dark gap between the crimp and the cap.
    img[(r > 207) & (r <= 214)] = 28

    # Nickel-plated cap: brushed in circles, soft highlight toward the light.
    cap = r <= 207
    brushed = np.asarray(Image.fromarray(((rng.random((S, 64)) - 0.5) * 255 + 128).astype(np.uint8))
                         .resize((S, S), Image.BILINEAR), np.float32) - 128
    # sample the brushing along the circle (angle), so it reads as circular machining marks
    ai = ((ang + math.pi) / (2 * math.pi) * 63).astype(int) % 64
    ri = np.clip(r.astype(int), 0, S - 1)
    brush = brushed[ri, ai] * 0.10
    hx, hy = cx + lx * 60, cy + ly * 60
    highlight = np.exp(-((xx - hx) ** 2 + (yy - hy) ** 2) / (2 * 95 ** 2))
    capv = 150 + 45 * highlight - 22 * (r / 207) ** 2 + brush + smooth_noise(30, 3)
    img[cap] = capv[cap]

    # Raised centre terminal: a step at r=95, lit edge on the light side, shadow on the far side.
    edge = (r > 92) & (r < 100)
    img[edge] += 38 * facing[edge]
    top = r <= 92
    img[top] += 10

    # Vent holes: four small dark slots around the terminal.
    for k in range(4):
        a = rot + k * math.pi / 2
        vx, vy = cx + math.cos(a) * 128, cy + math.sin(a) * 128
        slot = ((xx - vx) * math.cos(a) + (yy - vy) * math.sin(a)) ** 2 / 9 ** 2 + \
               ((xx - vx) * -math.sin(a) + (yy - vy) * math.cos(a)) ** 2 / 20 ** 2 <= 1
        img[slot] = 45

    mask = np.zeros((S, S), np.uint8)
    if defect == "scratch":
        for _ in range(rng.integers(1, 4)):
            mask |= draw_scratch(img, cx, cy, lx, ly)
    elif defect == "dent":
        for _ in range(rng.integers(1, 3)):
            mask |= draw_dent(img, cx, cy, lx, ly)
    elif defect == "rim_ding":
        img, m = draw_rim_ding(img, cx, cy, r, ang, facing)
        mask |= m

    img = img * gain + rng.normal(0, 2.5, (S, S))           # camera gain and sensor noise
    out = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6))
    out = out.resize((SIZE, SIZE), Image.LANCZOS).convert("RGB")
    m = Image.fromarray(mask * 255).resize((SIZE, SIZE), Image.NEAREST)
    return out, m


def draw_rim_ding(img, cx, cy, r, ang, facing):
    """A knock on the rolled crimp: the rim is pushed inward over a short arc, the crushed metal goes dull,
    and a bright crease shows where it folded."""
    a0 = rng.uniform(-math.pi, math.pi)
    half = rng.uniform(0.07, 0.16)                         # half-width of the ding, in radians (about 15-35 px)
    depth = rng.uniform(7, 14)                             # how far the rim is pushed in, in px
    da = np.angle(np.exp(1j * (ang - a0)))                 # angle from the ding's centre, wrapped to +-pi
    w = np.clip(1 - (da / half) ** 2, 0, None)             # 1 at the centre of the ding, 0 at its ends
    band = (r > 196) & (r < 248)
    push = np.where(band, depth * w * np.clip((248 - r) / 20, 0, 1), 0)
    # Move the rim inward: each pixel takes the value from a little further out along its radius.
    sr = r + push
    sx, sy = cx + sr * np.cos(ang), cy + sr * np.sin(ang)
    x0, y0 = np.clip(sx.astype(int), 0, S - 2), np.clip(sy.astype(int), 0, S - 2)
    fx, fy = np.clip(sx - x0, 0, 1), np.clip(sy - y0, 0, 1)
    moved = (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
             + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)
    out = np.where(push > 0.01, moved, img)
    hit = band & (w > 0) & (r > 200 - depth)
    out[hit] -= (22 * w * (1 - 0.5 * facing))[hit]          # crushed metal: dull, darker
    crease = hit & (np.abs(r - (222 - depth * w)) < 1.6)
    out[crease] += (60 * w)[crease]                       # bright fold line
    out = np.where(hit, blur(out, 1.0), out)
    mask = (band & (w > 0.05)).astype(np.uint8)
    return out, mask


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian blur for a float image (separable, edges padded)."""
    k = np.arange(-int(3 * sigma), int(3 * sigma) + 1)
    k = np.exp(-k ** 2 / (2 * sigma ** 2)); k /= k.sum()
    p = len(k) // 2
    a = np.pad(a, p, mode="edge")
    a = np.apply_along_axis(lambda m: np.convolve(m, k, "valid"), 0, a)
    return np.apply_along_axis(lambda m: np.convolve(m, k, "valid"), 1, a)


def point_on_cap(cx, cy, rmax):
    a, rr = rng.uniform(0, 2 * math.pi), rmax * math.sqrt(rng.uniform(0.05, 1))
    return cx + rr * math.cos(a), cy + rr * math.sin(a)


def draw_scratch(img, cx, cy, lx, ly) -> np.ndarray:
    """A thin gouge: dark groove with a bright lip beside it, slightly curved."""
    x, y = point_on_cap(cx, cy, 175)
    heading, length = rng.uniform(0, 2 * math.pi), rng.uniform(45, 170)
    bend = rng.uniform(-0.012, 0.012)
    pts = []
    for i in range(30):
        t = i / 29 * length
        h = heading + bend * t
        pts.append((x + math.cos(h) * t, y + math.sin(h) * t))
    pts = [(px, py) for px, py in pts if math.hypot(px - cx, py - cy) < 203]
    if len(pts) < 2:
        return draw_scratch(img, cx, cy, lx, ly)
    w = int(rng.integers(2, 5))
    groove, lip, m = (Image.new("L", (S, S), 0) for _ in range(3))
    ImageDraw.Draw(groove).line(pts, fill=255, width=w)
    ImageDraw.Draw(lip).line([(px + 2, py - 2) for px, py in pts], fill=255, width=max(1, w - 1))
    ImageDraw.Draw(m).line(pts, fill=1, width=w + 8)
    g, l = np.asarray(groove, np.float32) / 255, np.asarray(lip, np.float32) / 255
    depth = rng.uniform(45, 85)
    img -= g * depth
    img += l * (1 - g) * depth * 0.6
    return np.asarray(m, np.uint8)


def draw_dent(img, cx, cy, lx, ly) -> np.ndarray:
    """A shallow crater: the side facing the light is in shadow, the far side catches light."""
    x, y = point_on_cap(cx, cy, 165)
    a, b = rng.uniform(14, 38), rng.uniform(12, 34)
    tilt = rng.uniform(0, math.pi)
    ex = (xx - x) * math.cos(tilt) + (yy - y) * math.sin(tilt)
    ey = -(xx - x) * math.sin(tilt) + (yy - y) * math.cos(tilt)
    q = (ex / a) ** 2 + (ey / b) ** 2
    inside = q < 1
    # depth profile d = 1 - q; its slope toward the light decides the shading
    gx = -2 * ex / a ** 2 * math.cos(tilt) + 2 * ey / b ** 2 * math.sin(tilt)
    gy = -2 * ex / a ** 2 * math.sin(tilt) - 2 * ey / b ** 2 * math.cos(tilt)
    shade = (gx * lx + gy * ly) * min(a, b) * rng.uniform(22, 36)
    fade = np.clip((1 - q) / 0.35, 0, 1)                   # metal bends smoothly back to flat at the rim
    fade = fade * fade * (3 - 2 * fade)
    delta = np.where(inside, shade * fade - 10 * (1 - q), 0).astype(np.float32)
    delta = blur(delta, 2.5)
    img += delta
    return (q < 1.15).astype(np.uint8)


def main():
    n = 0
    for (split, kind), count in COUNTS.items():
        folder = OUT / split / kind
        folder.mkdir(parents=True, exist_ok=True)
        for i in range(count):
            img, mask = cell_top(None if kind == "good" else kind)
            img.save(folder / f"{i:03d}.png")
            if kind != "good":
                mfolder = OUT / "ground_truth" / kind
                mfolder.mkdir(parents=True, exist_ok=True)
                mask.save(mfolder / f"{i:03d}_mask.png")
            n += 1
    print(f"Wrote {n} images to {OUT}")


if __name__ == "__main__":
    main()
