"""Makes the effects of the media package: light on black, to put on top of a video as "Lighter".

Usage: python effects.py <directory>, with numpy and scipy installed and ffmpeg in the path.
"""
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy import ndimage

WIDTH, HEIGHT, FPS = 1280, 720, 30
Y, X = np.mgrid[0:HEIGHT, 0:WIDTH].astype(np.float32)
SHAPE = WIDTH / HEIGHT
# Around zero in the middle, one is half the height
U, V = (X / WIDTH - 0.5) * 2 * SHAPE, (Y / HEIGHT - 0.5) * 2
FAR, ANGLE = np.hypot(U, V), np.arctan2(V, U)
GREEN = np.array([0.18, 0.96, 0.62], np.float32)


def black():
    return np.zeros((HEIGHT, WIDTH, 3), np.float32)


def clouds(random, size, width=WIDTH, height=HEIGHT):
    """Soft noise, from 0 to 1, that repeats when it is moved"""
    result = np.zeros((height, width), np.float32)
    for octave in range(5):
        cells = max(2, int(size * 2 ** octave))
        grid = random.random((cells, max(2, int(cells * width / height))))
        big = ndimage.zoom(grid, (height / grid.shape[0], width / grid.shape[1]), order=1, mode='grid-wrap', grid_mode=True)
        result += big[:height, :width] * 0.55 ** octave
    result -= result.min()
    return result / result.max()


def dots(frame, x, y, size, color):
    """Round lights at many places at once"""
    for i in range(len(x)):
        r = int(size[i] * 3) + 2
        left, top = int(x[i]) - r, int(y[i]) - r
        x1, x2, y1, y2 = max(0, left), min(WIDTH, left + 2 * r), max(0, top), min(HEIGHT, top + 2 * r)
        if x1 >= x2 or y1 >= y2:
            continue
        far = ((X[y1:y2, x1:x2] - x[i]) ** 2 + (Y[y1:y2, x1:x2] - y[i]) ** 2) / (2 * size[i] ** 2)
        frame[y1:y2, x1:x2] += np.exp(-far)[..., None] * color[i]


def confetti(count):
    random = np.random.default_rng(1)
    n = 220
    colors = np.array([[1, .25, .35], [1, .8, .2], [.2, .9, .6], [.25, .6, 1], [.85, .4, 1], [1, 1, 1]], np.float32)
    x0, y0 = random.uniform(-60, WIDTH + 60, n), random.uniform(-HEIGHT * 1.1, -20, n)
    speed, sway = random.uniform(230, 420, n), random.uniform(15, 60, n)
    turn, spin, color = random.uniform(0, 7, n), random.uniform(3, 9, n), colors[random.integers(0, 6, n)]
    size = random.uniform(7, 15, n)
    for f in range(count):
        t, frame = f / FPS, black()
        for i in range(n):
            x, y = x0[i] + np.sin(t * 2.2 + turn[i]) * sway[i], y0[i] + speed[i] * t
            if not -30 < y < HEIGHT + 30:
                continue
            a, flat = turn[i] + spin[i] * t * 0.5, abs(np.cos(spin[i] * t + turn[i])) * 0.85 + 0.15
            r = 26
            x1, x2, y1, y2 = max(0, int(x) - r), min(WIDTH, int(x) + r), max(0, int(y) - r), min(HEIGHT, int(y) + r)
            if x1 >= x2 or y1 >= y2:
                continue
            dx, dy = X[y1:y2, x1:x2] - x, Y[y1:y2, x1:x2] - y
            p, q = dx * np.cos(a) + dy * np.sin(a), (dy * np.cos(a) - dx * np.sin(a)) / flat
            inside = np.clip(size[i] - np.abs(p) + .5, 0, 1) * np.clip(size[i] * .55 - np.abs(q) * 1 + .5, 0, 1)
            part = frame[y1:y2, x1:x2]
            part[:] = part * (1 - inside[..., None]) + inside[..., None] * color[i] * (0.65 + 0.35 * flat)
        yield frame


def sparks(count):
    random = np.random.default_rng(2)
    n = 420
    born, life = random.uniform(0, count / FPS - 0.4, n), random.uniform(0.4, 1.3, n)
    vx, vy = random.normal(0, 210, n), random.uniform(-900, -330, n)
    x0 = WIDTH / 2 + random.normal(0, 40, n)
    for f in range(count):
        frame = black()
        for back in range(4):
            age = f / FPS - born - back * 0.011
            on = (age > 0) & (age < life)
            a = age[on]
            heat = (1 - a / life[on])[:, None]
            color = np.hstack([np.ones_like(heat), heat * .85, heat ** 3 * .6]) * heat * (1.3 - back * .28)
            dots(frame, x0[on] + vx[on] * a, HEIGHT + 10 + vy[on] * a + 480 * a * a, np.full(on.sum(), 2.1 - back * .3), color)
        yield frame


def fire(count):
    random = np.random.default_rng(3)
    big, small = clouds(random, 4), clouds(random, 9)
    up = 1 - Y / HEIGHT
    for f in range(count):
        # Whole rounds, so the end fits to the beginning
        a = np.roll(big, -int(HEIGHT * 2 * f / count), 0)
        b = np.roll(np.roll(small, -int(HEIGHT * 4 * f / count), 0), int(WIDTH * f / count), 1)
        heat = np.clip((a * 0.7 + b * 0.75) * 1.25 - up * 1.55 + 0.05, 0, 1)
        yield np.dstack([np.clip(heat * 2.6, 0, 1), np.clip(heat * 2.1 - .35, 0, 1), np.clip(heat * 2 - 1.1, 0, 1)])


def smoke(count):
    random = np.random.default_rng(4)
    big, small = clouds(random, 2.5), clouds(random, 5)
    edge = np.clip(Y / HEIGHT * 1.5 - 0.25, 0, 1)
    for f in range(count):
        a = np.roll(big, int(WIDTH * f / count), 1)
        b = np.roll(np.roll(small, -int(WIDTH * f / count), 1), -int(HEIGHT * f / count), 0)
        fog = np.clip((a * b * 2.4 - 0.35) * edge, 0, 1) * 0.75
        yield np.repeat(fog[..., None], 3, 2) * np.array([.92, .96, 1], np.float32)


def explosion(count):
    random = np.random.default_rng(5)
    puffs = clouds(random, 7)
    ways, speeds = random.uniform(0, 2 * np.pi, 160), random.uniform(.4, 2.6, 160)
    for f in range(count):
        t = f / FPS
        size = 1.05 * (1 - np.exp(-t * 7))
        rough = np.roll(puffs, -int(t * 60), 0)
        ball = np.clip((size * (0.62 + rough * 0.75) - FAR) * 5, 0, 1)
        heat = np.clip(1.5 - t * 1.5 - FAR * .35, 0, 1) * (0.45 + rough * .9)
        fireball = np.dstack([np.clip(heat * 2, 0, 1), np.clip(heat * 1.7 - .25, 0, 1), np.clip(heat * 1.8 - .9, 0, 1)])
        ring = np.exp(-((FAR - t * 3.1) / .06) ** 2) * np.clip(1 - t * 2, 0, 1)
        flash = np.clip(1 - t * 11, 0, 1)
        frame = fireball * ball[..., None] + ring[..., None] * np.array([1, .8, .55], np.float32) + flash
        far = speeds * (1 - np.exp(-t * 2.6))
        fade = max(0, 1 - t / 1.4)
        dots(frame, WIDTH / 2 + np.cos(ways) * far * HEIGHT / 2, HEIGHT / 2 + (np.sin(ways) * far + t * t * .35) * HEIGHT / 2,
             np.full(160, 2.4), np.tile(np.array([1, .65, .25], np.float32) * fade * 1.4, (160, 1)))
        yield frame


def fireworks(count):
    random = np.random.default_rng(6)
    shells = []
    for i in range(7):
        n = 130
        hue = random.random()
        color = np.clip(np.abs((hue * 6 + np.array([0, 4, 2])) % 6 - 3) - 1, 0, 1) * .75 + .25
        ways, power = random.uniform(0, 2 * np.pi, n), np.sqrt(random.uniform(.25, 1, n)) * random.uniform(190, 290)
        shells.append((i * .5, random.uniform(.18, .82) * WIDTH, random.uniform(.18, .5) * HEIGHT, ways, power, color))
    for f in range(count):
        frame = black()
        for start, x, y, ways, power, color in shells:
            for back in range(5):
                t = f / FPS - start - back * .035
                if 0 < t < 1.6:
                    far, bright = power * (1 - np.exp(-t * 3)), (1 - t / 1.6) ** 1.4 * (1 - back * .18)
                    dots(frame, x + np.cos(ways) * far, y + np.sin(ways) * far + 70 * t * t,
                         np.full(len(ways), 2.2 - back * .25), np.tile((color + max(0, .5 - t)) * bright, (len(ways), 1)))
        yield frame


def snow(count):
    random = np.random.default_rng(7)
    n = 330
    size = random.uniform(1, 4.2, n)
    x0, y0, turn = random.uniform(0, WIDTH, n), random.uniform(0, HEIGHT + 40, n), random.uniform(0, 7, n)
    rounds = np.maximum(1, np.round(size * .75))
    for f in range(count):
        part, frame = f / count, black()
        y = (y0 + rounds * (HEIGHT + 40) * part) % (HEIGHT + 40) - 20
        x = x0 + np.sin(part * 4 * np.pi + turn) * 26
        dots(frame, x, y, size, np.repeat((.55 + size / 6)[:, None], 3, 1))
        yield frame


def rain(count):
    random = np.random.default_rng(8)
    n = 420
    x0, y0, long = random.uniform(-100, WIDTH + 100, n), random.uniform(0, HEIGHT + 120, n), random.uniform(22, 60, n)
    rounds, light = random.integers(4, 8, n), random.uniform(.45, 1, n)
    for f in range(count):
        frame = black()
        y = (y0 + rounds * (HEIGHT + 120) * f / count) % (HEIGHT + 120) - 60
        for i in range(n):
            y1, y2 = max(0, int(y[i])), min(HEIGHT, int(y[i] + long[i]))
            rows = np.arange(y1, y2)
            columns = (x0[i] - (rows - y[i]) * .16).astype(int)
            good = (columns >= 0) & (columns < WIDTH - 1)
            strength = light[i] * ((rows - y[i]) / long[i])[good, None]
            frame[rows[good], columns[good]] += strength * np.array([.85, .93, 1], np.float32)
            frame[rows[good], columns[good] + 1] += strength * .5
        yield frame


def speed_lines(count):
    random = np.random.default_rng(9)
    for f in range(count):
        # Drawn anew every second frame, like in a comic
        if f % 2 == 0:
            n = 300
            rays, start = random.random(n), random.uniform(.62, 1.15, n)
            place = (ANGLE / (2 * np.pi) + .5) * n
            i = np.floor(place).astype(int) % n
            wide = np.clip((.16 + rays[i] * .3) * np.clip((FAR - start[i]) * 2.2, 0, 1) - np.abs(place % 1 - .5), 0, 1)
            frame = np.repeat(np.clip(wide * 9, 0, 1)[..., None] * (rays[i] > .3)[..., None], 3, 2)
        yield frame


def shockwave(count):
    for f in range(count):
        t = f / count
        size = 2.4 * (1 - (1 - t) ** 2.4)
        ring = np.exp(-((FAR - size) / (.02 + .07 * t)) ** 2) * (1 - t) ** .8
        glow = np.exp(-((FAR - size * .93) / .22) ** 2) * (1 - t) * .4
        yield ring[..., None] * np.ones(3, np.float32) + glow[..., None] * GREEN + max(0, 1 - f / 3) * .8


def light_leak(count):
    random = np.random.default_rng(10)
    soft = ndimage.gaussian_filter(clouds(random, 2), 40, mode='wrap')
    soft = (soft - soft.min()) / np.ptp(soft)
    for f in range(count):
        a = 2 * np.pi * f / count
        one = np.exp(-((U - 1.5 - .35 * np.cos(a)) ** 2 / .55 + (V - .5 * np.sin(a)) ** 2 / 2.2))
        two = np.exp(-((U + 1.7 + .3 * np.sin(a)) ** 2 / .4 + (V + .6 * np.cos(a)) ** 2 / 1.5))
        moved = np.roll(soft, int(WIDTH * f / count), 1) * .6 + .5
        yield ((one * moved)[..., None] * np.array([1, .45, .12], np.float32)
               + (two * moved)[..., None] * np.array([1, .18, .35], np.float32) * .85)


def gold_dust(count):
    random = np.random.default_rng(11)
    n = 170
    x0, y0, size = random.uniform(0, WIDTH, n), random.uniform(0, HEIGHT, n), random.uniform(1.2, 9, n)
    turn = random.uniform(0, 7, n)
    for f in range(count):
        a, frame = 2 * np.pi * f / count, black()
        bright = (.5 + .5 * np.sin(a * 2 + turn)) * np.where(size > 5, .45, 1.6)
        dots(frame, x0 + np.sin(a + turn) * 34, y0 + np.cos(a + turn * 1.7) * 26, size,
             bright[:, None] * np.array([1, .78, .38], np.float32))
        yield frame


def lightning(count):
    random = np.random.default_rng(12)

    def bolt(x, y, x2, y2, rough):
        points = [(x, y), (x2, y2)]
        while rough > 2:
            more = []
            for (a, b), (c, d) in zip(points, points[1:]):
                more += [(a, b), ((a + c) / 2 + random.normal(0, rough), (b + d) / 2 + random.normal(0, rough * .4))]
            points, rough = more + [points[-1]], rough / 1.9
        return points

    def draw(points, wide):
        line = np.zeros((HEIGHT, WIDTH), np.float32)
        for (a, b), (c, d) in zip(points, points[1:]):
            steps = int(max(abs(c - a), abs(d - b))) + 1
            xs, ys = np.linspace(a, c, steps).astype(int), np.linspace(b, d, steps).astype(int)
            good = (xs >= 0) & (xs < WIDTH) & (ys >= 0) & (ys < HEIGHT)
            line[ys[good], xs[good]] = 1
        core = ndimage.gaussian_filter(line, wide) * wide * 3.2
        return core, ndimage.gaussian_filter(line, wide * 9) * wide * 22

    hits = {}
    for start in (2, 5, 26, 40, 43):
        x = random.uniform(.2, .8) * WIDTH
        main = bolt(x, -10, x + random.normal(0, 160), HEIGHT * .98, 95)
        core, glow = draw(main, 1.6)
        for _ in range(3):
            sx, sy = main[random.integers(len(main) // 5, len(main) * 3 // 4)]
            c2, g2 = draw(bolt(sx, sy, sx + random.normal(0, 260), sy + random.uniform(110, 260), 45), .9)
            core, glow = core + c2 * .7, glow + g2 * .6
        hits[start] = core[..., None] * np.ones(3, np.float32) + glow[..., None] * np.array([.45, .55, 1], np.float32)
    for f in range(count):
        frame = black()
        for start, picture in hits.items():
            if 0 <= f - start < 11:
                frame += picture * [1, .9, .35, .85, .6, .42, .3, .2, .13, .08, .04][f - start]
        yield frame


def hearts(count):
    random = np.random.default_rng(13)
    n = 46
    x0, y0, size = random.uniform(40, WIDTH - 40, n), random.uniform(0, HEIGHT + 160, n), random.uniform(13, 38, n)
    turn, rounds = random.uniform(0, 7, n), random.integers(1, 3, n)
    colors = np.array([[1, .2, .38], [1, .42, .6], [.95, .12, .25]], np.float32)[random.integers(0, 3, n)]
    for f in range(count):
        frame = black()
        ys = HEIGHT + 80 - (y0 + rounds * (HEIGHT + 160) * f / count) % (HEIGHT + 160)
        for i in range(n):
            x, y, r = x0[i] + np.sin(2 * np.pi * f / count * 2 + turn[i]) * 22, ys[i], int(size[i] * 1.6)
            x1, x2, y1, y2 = max(0, int(x) - r), min(WIDTH, int(x) + r), max(0, int(y) - r), min(HEIGHT, int(y) + r)
            if x1 >= x2 or y1 >= y2:
                continue
            p, q = (X[y1:y2, x1:x2] - x) / size[i], -(Y[y1:y2, x1:x2] - y) / size[i]
            shape = (p * p + q * q - .62) ** 3 - 1.6 * p * p * q ** 3
            inside = np.clip(.5 - shape * size[i] * 1.3, 0, 1)[..., None]
            part = frame[y1:y2, x1:x2]
            part[:] = part * (1 - inside) + inside * colors[i]
        yield frame


def warp(count):
    random = np.random.default_rng(14)
    n = 520
    ways, start = random.uniform(0, 2 * np.pi, n), random.random(n)
    for f in range(count):
        frame = black()
        for back in range(7):
            part = (start + 2 * (f - back * .38) / count) % 1
            far = .06 + 2.3 * part ** 2.6
            dots(frame, WIDTH / 2 + np.cos(ways) * far * HEIGHT / 2, HEIGHT / 2 + np.sin(ways) * far * HEIGHT / 2,
                 .7 + part * 1.5, (part * (1 - back * .13))[:, None] * np.array([.75, .9, 1], np.float32))
        yield frame


# Name, seconds, function
EFFECTS = {
    'confetti': ('Confetti', 4, confetti),
    'sparks': ('Sparks', 3, sparks),
    'fire': ('Fire', 4, fire),
    'smoke': ('Smoke', 6, smoke),
    'explosion': ('Explosion', 1.6, explosion),
    'fireworks': ('Fireworks', 4.6, fireworks),
    'snow': ('Snow', 5, snow),
    'rain': ('Rain', 3, rain),
    'speed-lines': ('Speed lines', 2, speed_lines),
    'shockwave': ('Shockwave', 0.8, shockwave),
    'light-leak': ('Light leak', 5, light_leak),
    'gold-dust': ('Gold dust', 5, gold_dust),
    'lightning': ('Lightning', 2, lightning),
    'hearts': ('Hearts', 4, hearts),
    'warp': ('Warp speed', 3, warp),
}


def write(directory, name):
    _, seconds, make = EFFECTS[name]
    child = subprocess.Popen(
        ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{WIDTH}x{HEIGHT}', '-r', str(FPS),
         '-i', 'pipe:0', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709',
         '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-c:v', 'libx264', '-preset', 'slow',
         '-crf', '25', '-threads', '2', '-movflags', '+faststart', os.path.join(directory, f'{name}.mp4')], stdin=subprocess.PIPE)
    for frame in make(round(seconds * FPS)):
        child.stdin.write((np.clip(frame, 0, 1) * 255).astype(np.uint8).tobytes())
    child.stdin.close()
    if child.wait():
        raise SystemExit(f'{name} failed')
    return name


if __name__ == '__main__':
    os.makedirs(sys.argv[1], exist_ok=True)
    with ProcessPoolExecutor(4) as pool:
        for done in pool.map(write, [sys.argv[1]] * len(EFFECTS), EFFECTS):
            print(done)
