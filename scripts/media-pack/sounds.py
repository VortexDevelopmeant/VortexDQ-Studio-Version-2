"""Makes the sounds of the media package from nothing but arithmetic, so nobody else has rights on them.

Usage: python sounds.py <directory>, with numpy and scipy installed and ffmpeg in the path.
"""
import os
import subprocess
import sys

import numpy as np
from scipy import signal

RATE = 48000
random = np.random.default_rng(47)


def time(seconds):
    return np.arange(int(seconds * RATE)) / RATE


def sweep(frequency):
    """The phase of a tone whose frequency changes"""
    return 2 * np.pi * np.cumsum(frequency) / RATE


def noise(seconds):
    return random.uniform(-1, 1, int(seconds * RATE))


def band(sound, low, high, order=2):
    if low <= 0:
        return signal.sosfilt(signal.butter(order, high, 'low', fs=RATE, output='sos'), sound)
    if high >= RATE / 2:
        return signal.sosfilt(signal.butter(order, low, 'high', fs=RATE, output='sos'), sound)
    return signal.sosfilt(signal.butter(order, [low, high], 'band', fs=RATE, output='sos'), sound)


def fade(sound, start=0.004, end=0.02):
    sound = sound.copy()
    a, b = int(start * RATE), int(end * RATE)
    sound[:a] *= np.linspace(0, 1, a)
    sound[-b:] *= np.linspace(1, 0, b)
    return sound


def saw(phase, bright=30):
    """Without the tones that a computer can not play, which would sound wrong"""
    return sum(np.sin(phase * n) / n for n in range(1, bright)) * 0.6


def square(phase, bright=15):
    return sum(np.sin(phase * n) / n for n in range(1, bright, 2))


def mix(*parts):
    """Puts (start, sound) together"""
    length = max(int(at * RATE) + len(sound) for at, sound in parts)
    result = np.zeros(length)
    for at, sound in parts:
        first = int(at * RATE)
        result[first:first + len(sound)] += sound
    return result


def room(sound, seconds=1.2, amount=0.3, dark=5000):
    t = time(seconds)
    echo = band(noise(seconds) * np.exp(-6 * t / seconds), 150, dark)
    wet = signal.fftconvolve(sound, echo)
    wet *= np.max(np.abs(sound)) / np.max(np.abs(wet))
    return mix((0, sound), (0.01, wet * amount))


def note(name):
    names = {'C': -9, 'D': -7, 'E': -5, 'F': -4, 'G': -2, 'A': 0, 'B': 2}
    half = names[name[0]] + name.count('#') - name.count('b')
    return 440 * 2 ** ((half + (int(name[-1]) - 4) * 12) / 12)


def bell(frequency, seconds, parts=((1, 1), (2.76, 0.5), (5.4, 0.25), (8.9, 0.12))):
    t = time(seconds)
    return sum(
        size * np.sin(2 * np.pi * frequency * times * t) * np.exp(-t * (3 + times * 1.3) / seconds * 1.6)
        for times, size in parts)


def brass(frequency, seconds, wobble=0.0):
    t = time(seconds)
    steady = frequency * (1 + 0.012 * wobble * np.sin(2 * np.pi * 5.5 * t))
    tone = saw(sweep(steady), 14)
    open_up = np.minimum(1, t / 0.05)
    soft = band(tone, 0, 900)
    return fade((soft * (1 - open_up * 0.6) + tone * open_up * 0.6), 0.02, 0.06)


def drum(start, end, seconds, hard=0.4):
    t = time(seconds)
    body = np.sin(sweep(end + (start - end) * np.exp(-t * 28))) * np.exp(-t * 5 / seconds)
    return body + band(noise(seconds), 800, 6000) * np.exp(-t * 90) * hard


def snare(seconds=0.22):
    t = time(seconds)
    return (np.sin(2 * np.pi * 190 * t) * np.exp(-t * 28) * 0.6
            + band(noise(seconds), 1200, 9000) * np.exp(-t * 20))


def cymbal(seconds=1.6):
    t = time(seconds)
    metal = sum(square(2 * np.pi * f * t, 5) for f in (317, 421, 533, 611, 797, 941))
    return band(metal * 0.12 + noise(seconds) * 0.7, 5000, 16000) * np.exp(-t * 3.6 / seconds * 1.4)


SOUNDS = {}


def sound(name):
    def add(function):
        SOUNDS[function.__name__.replace('_', '-')] = (name, function)
        return function
    return add


@sound('Air horn')
def air_horn():
    def blast(seconds):
        t = time(seconds)
        up = 1 - 0.06 * np.exp(-t * 40)
        tone = sum(saw(sweep(f * up), 26) for f in (466, 470, 554, 698))
        return fade(np.tanh(tone * 0.9), 0.006, 0.05)
    return room(mix((0, blast(0.13)), (0.17, blast(0.13)), (0.34, blast(0.13)), (0.51, blast(0.95))), 0.7, 0.2)


@sound('Deep boom')
def deep_boom():
    t = time(2.6)
    low = np.sin(sweep(38 + 70 * np.exp(-t * 14))) * np.exp(-t * 1.9)
    return room(np.tanh(low * 2.4) + band(noise(2.6), 60, 900) * np.exp(-t * 22) * 0.8, 1.8, 0.35, 900)


@sound('Dramatic hit')
def dramatic_hit():
    t = time(2.4)
    chord = sum(saw(2 * np.pi * note(n) * t, 18) for n in ('C2', 'G2', 'C3', 'Eb3', 'F#3'))
    return room(chord * np.exp(-t * 2.2) * 0.5 + drum(120, 45, 2.4) * 1.5, 1.8, 0.4)


@sound('Dun dun dun')
def dun_dun_dun():
    def hit(names, seconds):
        t = time(seconds)
        return fade(sum(saw(2 * np.pi * note(n) * t, 16) for n in names) * np.exp(-t * 1.6 / seconds), 0.006, 0.08)
    return room(mix((0, hit(('C3', 'C4', 'G3'), 0.4)), (0.5, hit(('A2', 'A3', 'Eb3'), 0.4)),
                    (1.0, hit(('F#2', 'F#3', 'C4', 'A3'), 1.9))), 1.8, 0.35)


@sound('Record scratch')
def record_scratch():
    t = time(0.75)
    way = 900 + 1500 * np.sin(2 * np.pi * 3.1 * t) * np.exp(-t * 1.5)
    rough = np.interp(np.cumsum(np.abs(way)) / 40, np.arange(RATE), random.uniform(-1, 1, RATE))
    return fade((band(rough, 400, 7000) * 1.6 + saw(sweep(np.abs(way)), 8) * 0.25) * np.exp(-t * 2.2), 0.003, 0.1)


def whoosh_of(seconds, low, high, peak=0.5):
    t = time(seconds)
    part = t / seconds
    shape = np.where(part < peak, (part / peak) ** 2.2, ((1 - part) / (1 - peak)) ** 1.8)
    middle = low + (high - low) * shape
    result, source = np.zeros(len(t)), noise(seconds)
    # Two filters that are followed, sample for sample
    a = b = 0.0
    for i in range(len(t)):
        f = 2 * np.sin(np.pi * min(middle[i], RATE / 7) / RATE)
        b += f * a
        a += f * (source[i] - b - 0.55 * a)
        result[i] = a
    return result * shape


@sound('Whoosh')
def whoosh():
    return whoosh_of(0.55, 200, 2600)


@sound('Fast whoosh')
def fast_whoosh():
    return whoosh_of(0.28, 500, 5200, 0.6)


@sound('Heavy whoosh')
def heavy_whoosh():
    return whoosh_of(1.1, 80, 1100, 0.65)


@sound('Pop')
def pop():
    t = time(0.12)
    return np.sin(sweep(380 + 900 * (t / 0.12) ** 1.5)) * np.exp(-t * 32)


@sound('Bubble')
def bubble():
    def one(start):
        t = time(0.09)
        return np.sin(sweep(start * (1 + 6 * t))) * np.exp(-t * 34)
    return mix((0, one(420)), (0.09, one(620)), (0.16, one(520)), (0.26, one(840)))


@sound('Ding')
def ding():
    return bell(1568, 1.6)


@sound('Right answer')
def right_answer():
    return room(mix((0, bell(note('E6'), 0.7)), (0.13, bell(note('A6'), 1.3))), 0.6, 0.15)


@sound('Wrong answer')
def wrong_answer():
    def buzz(seconds):
        t = time(seconds)
        return fade(np.tanh(saw(2 * np.pi * 110 * t, 24) + saw(2 * np.pi * 116.5 * t, 24)), 0.004, 0.03)
    return mix((0, buzz(0.18)), (0.25, buzz(0.55)))


@sound('Coin')
def coin():
    t = time(0.75)
    pitch = np.where(t < 0.075, note('B5'), note('E6') )
    return square(sweep(pitch), 11) * np.exp(-np.maximum(0, t - 0.075) * 6) * 0.6


@sound('Level up')
def level_up():
    names = ('C5', 'E5', 'G5', 'C6', 'E6', 'G6')
    def one(name, seconds):
        t = time(seconds)
        return square(2 * np.pi * note(name) * t, 9) * np.exp(-t * 4 / seconds)
    return room(mix(*[(i * 0.075, one(n, 0.18 if i < 5 else 0.8)) for i, n in enumerate(names)]), 0.6, 0.2)


@sound('Game over')
def game_over():
    def one(name, seconds):
        t = time(seconds)
        return fade(square(2 * np.pi * note(name) * t * (1 + 0.004 * np.sin(2 * np.pi * 6 * t)), 9), 0.004, 0.05)
    return mix((0, one('C5', 0.2)), (0.24, one('G4', 0.2)), (0.48, one('E4', 0.2)), (0.72, one('A4', 0.14)),
               (0.87, one('B4', 0.14)), (1.02, one('A4', 0.14)), (1.18, one('G#4', 0.2)), (1.4, one('G4', 0.7)))


@sound('Sad trombone')
def sad_trombone():
    parts = [(i * 0.42, brass(note(n), 0.36)) for i, n in enumerate(('D4', 'C#4', 'C4'))]
    t = time(1.6)
    last = saw(sweep(note('B3') * (1 - 0.06 * t / 1.6) * (1 + 0.02 * np.sin(2 * np.pi * 5 * t))), 14)
    return room(mix(*parts, (1.26, fade(band(last, 0, 2600), 0.03, 0.4))), 0.8, 0.2)


@sound('Ta-da')
def ta_da():
    def chord(names, seconds):
        return sum(brass(note(n), seconds, 1) for n in names)
    return room(mix((0, chord(('C4', 'E4', 'G4'), 0.14)), (0.2, chord(('C4', 'E4', 'G4', 'C5'), 1.3)),
                    (0.2, cymbal(1.5) * 1.5)), 1.2, 0.3)


@sound('Victory')
def victory():
    tune = (('G4', 0.13), ('G4', 0.13), ('G4', 0.13), ('C5', 0.4), ('G4', 0.26), ('C5', 0.95))
    parts, at = [], 0
    for name, seconds in tune:
        parts.append((at, brass(note(name), seconds * 0.92) + brass(note(name) / 2, seconds * 0.92) * 0.6
                      + brass(note(name) * 1.26, seconds * 0.92) * 0.5))
        at += seconds
    return room(mix(*parts), 1.2, 0.3)


@sound('Ba dum tss')
def ba_dum_tss():
    return room(mix((0, drum(260, 150, 0.25)), (0.2, drum(180, 95, 0.3)), (0.46, snare() * 0.8),
                    (0.46, cymbal(1.5) * 1.6), (0.46, drum(110, 55, 0.3))), 0.5, 0.15)


@sound('Drum roll')
def drum_roll():
    hits = [(i * 0.043, snare(0.12) * (0.3 + 0.7 * i / 52) * random.uniform(0.8, 1)) for i in range(52)]
    return room(mix(*hits, (2.3, snare(0.3) * 1.6), (2.3, cymbal(1.6) * 1.8), (2.3, drum(120, 50, 0.4) * 1.5)), 0.6, 0.2)


@sound('Crickets')
def crickets():
    t = time(4)
    def one(pitch, rate, start):
        chirp = (np.sin(2 * np.pi * 27 * t) > 0) * (((t + start) * rate) % 1 < 0.42)
        smooth = signal.lfilter([0.01], [1, -0.99], chirp)
        return np.sin(2 * np.pi * pitch * t) * smooth
    night = band(noise(4), 200, 900) * 0.02
    return fade(one(4250, 1.15, 0) + one(4710, 0.95, 0.4) * 0.5 + one(3980, 1.3, 0.7) * 0.25 + night, 0.2, 0.4)


@sound('Heartbeat')
def heartbeat():
    beat = mix((0, drum(75, 42, 0.3, 0.05)), (0.24, drum(65, 38, 0.3, 0.05) * 0.75))
    return mix(*[(i * 0.92, beat) for i in range(4)])


@sound('Clock')
def clock():
    def tick(pitch):
        t = time(0.05)
        return (np.sin(2 * np.pi * pitch * t) + band(noise(0.05), 2500, 9000)) * np.exp(-t * 150)
    return room(mix(*[(i * 0.5, tick(2300 if i % 2 else 1750)) for i in range(8)], (4, np.zeros(9))), 0.3, 0.2)


@sound('Suspense')
def suspense():
    t = time(4.5)
    part = t / 4.5
    strings = sum(saw(sweep(f * (1 + part * 0.5 + 0.004 * np.sin(2 * np.pi * (6 + i) * t))), 20)
                  for i, f in enumerate((220, 233, 247, 311)))
    shake = 0.6 + 0.4 * np.sin(2 * np.pi * (7 + part * 9) * t)
    return fade(room(strings * shake * part ** 1.6, 0.8, 0.3), 0.3, 0.5)


@sound('Riser')
def riser():
    t = time(3)
    part = t / 3
    tone = saw(sweep(110 * 2 ** (part * 3)), 20) * 0.4
    return fade((tone + whoosh_of(3, 200, 6500, 0.97) * 2) * part ** 1.5, 0.1, 0.03)


@sound('Bass drop')
def bass_drop():
    t = time(2.4)
    down = np.sin(sweep(30 + 420 * np.exp(-t * 2.6)))
    return np.tanh(down * 2.2) * np.exp(-t * 0.9) * np.minimum(1, (2.4 - t) / 0.3)


@sound('Explosion')
def explosion():
    t = time(3)
    crack = noise(3) * np.exp(-t * 14)
    rumble = band(noise(3), 0, 260) * np.exp(-t * 1.8) * 5
    return room(np.tanh(crack + rumble + np.sin(sweep(30 + 90 * np.exp(-t * 9))) * np.exp(-t * 3) * 1.5), 2, 0.3, 1600)


@sound('Punch')
def punch():
    t = time(0.28)
    return np.tanh(drum(190, 55, 0.28, 0) * 2 + band(noise(0.28), 300, 3800) * np.exp(-t * 55) * 2.2)


@sound('Slap')
def slap():
    t = time(0.25)
    return room(band(noise(0.25), 900, 7500) * (np.exp(-t * 110) + 0.12 * np.exp(-t * 26)), 0.35, 0.25)


@sound('Boing')
def boing():
    t = time(0.95)
    wobble = 1 + 0.32 * np.sin(2 * np.pi * (17 - 9 * t) * t) * np.exp(-t * 2.2)
    return saw(sweep((170 + 170 * t) * wobble), 9) * np.exp(-t * 3.6)


@sound('Slide whistle up')
def slide_whistle_up():
    t = time(0.75)
    pitch = 500 * 2 ** (1.75 * (t / 0.75) ** 1.3) * (1 + 0.012 * np.sin(2 * np.pi * 7 * t))
    return fade(np.sin(sweep(pitch)) + band(noise(0.75), 1500, 5000) * 0.07, 0.03, 0.05)


@sound('Slide whistle down')
def slide_whistle_down():
    t = time(1.0)
    pitch = 1750 * 2 ** (-2.1 * (t / 1.0) ** 0.9) * (1 + 0.012 * np.sin(2 * np.pi * 7 * t))
    return fade(np.sin(sweep(pitch)) + band(noise(1.0), 1500, 5000) * 0.07, 0.03, 0.08)


@sound('Metal pipe')
def metal_pipe():
    def hit(size, stretch):
        parts = ((1, 1), (1.51, 0.8), (2.32, 0.9), (3.76, 0.6), (4.97, 0.5), (6.83, 0.35), (9.4, 0.2))
        return bell(415 * stretch, 1.9, parts) * size
    return room(mix((0, hit(1, 1)), (0.32, hit(0.5, 1.01)), (0.52, hit(0.3, 0.995)), (0.66, hit(0.18, 1.005))), 1.6, 0.45)


@sound('Laser')
def laser():
    t = time(0.38)
    return square(sweep(180 + 2700 * np.exp(-t * 13)), 9) * np.exp(-t * 7)


@sound('Glitch')
def glitch():
    parts, at = [], 0
    while at < 0.9:
        length = random.uniform(0.02, 0.09)
        t = time(length)
        kind = random.integers(3)
        tone = (square(2 * np.pi * random.uniform(200, 3200) * t, 7) if kind == 0
                else np.round(noise(length) * 3) / 3 if kind == 1
                else np.sin(sweep(random.uniform(300, 5000) * (1 - t / length * 0.8))))
        parts.append((at, fade(tone * random.uniform(0.4, 1), 0.001, 0.002)))
        at += length + (random.uniform(0, 0.05) if random.random() < 0.4 else 0)
    return mix(*parts)


@sound('Censor beep')
def censor_beep():
    return fade(np.sin(2 * np.pi * 1000 * time(0.8)), 0.004, 0.004)


@sound('Alarm')
def alarm():
    t = time(2.4)
    return fade(square(sweep(np.where((t * 2.5) % 1 < 0.5, 780, 620)), 9), 0.005, 0.03)


@sound('Siren')
def siren():
    t = time(3.6)
    return fade(saw(sweep(900 + 420 * np.sin(2 * np.pi * 0.55 * t - 1.5)), 8), 0.1, 0.4)


@sound('Notification')
def notification():
    return room(mix((0, bell(note('G5'), 0.5, ((1, 1), (2, 0.3)))), (0.1, bell(note('D6'), 0.9, ((1, 1), (2, 0.25))))), 0.4, 0.12)


@sound('Error')
def error():
    def one(name, seconds):
        t = time(seconds)
        return fade(np.sin(2 * np.pi * note(name) * t) + 0.3 * np.sin(4 * np.pi * note(name) * t), 0.004, 0.05)
    return mix((0, one('E4', 0.16)), (0.17, one('Bb3', 0.4)))


@sound('Mouse click')
def mouse_click():
    def one(size):
        t = time(0.03)
        return (band(noise(0.03), 2000, 9000) + np.sin(2 * np.pi * 2900 * t) * 0.4) * np.exp(-t * 330) * size
    return mix((0, one(1)), (0.085, one(0.6)), (0.12, np.zeros(200)))


@sound('Typing')
def typing():
    parts, at = [], 0
    while at < 2.2:
        t = time(0.06)
        key = band(noise(0.06), random.uniform(900, 1700), random.uniform(5000, 8000)) * np.exp(-t * 130)
        parts.append((at, (key + drum(230, 140, 0.06, 0) * 0.35) * random.uniform(0.6, 1)))
        at += random.uniform(0.06, 0.17)
    return room(mix(*parts), 0.25, 0.12)


@sound('Camera')
def camera():
    def shutter(size, low):
        t = time(0.07)
        return band(noise(0.07), low, 8500) * np.exp(-t * 75) * size
    return mix((0, shutter(1, 1300)), (0.065, shutter(0.8, 2100)), (0.1, shutter(0.35, 900)))


@sound('Cash register')
def cash_register():
    t = time(0.22)
    drawer = band(noise(0.22), 500, 5000) * np.exp(-t * 18) * 0.7
    return room(mix((0, mouse_click()), (0.12, drawer), (0.3, bell(2093, 1.3)), (0.3, bell(2637, 1.2) * 0.7),
                    (0.34, drawer * 0.6)), 0.4, 0.12)


@sound('Magic')
def magic():
    names = ('C6', 'E6', 'G6', 'B6', 'D7', 'E7', 'G7', 'B7')
    parts = [(i * 0.055 + random.uniform(0, 0.015), bell(note(n), 1.1, ((1, 1), (3.01, 0.2))) * 0.7)
             for i, n in enumerate(names)]
    return room(mix(*parts), 1.6, 0.45, 12000)


@sound('Thunder')
def thunder():
    t = time(4)
    rolls = sum(np.exp(-((t - at) / width) ** 2) * size
                for at, width, size in ((0.15, 0.13, 1), (0.6, 0.3, 0.7), (1.3, 0.45, 0.6), (2.2, 0.6, 0.35)))
    return fade(np.tanh(band(noise(4), 0, 330) * rolls * 8 + band(noise(4), 500, 4500) * np.exp(-t * 12) * 0.8), 0.003, 0.8)


@sound('Applause')
def applause():
    length = int(4 * RATE)
    result = np.zeros(length + RATE)
    for _ in range(34):
        at = random.uniform(0, 0.35)
        pace, tone, size = random.uniform(0.17, 0.27), random.uniform(900, 2000), random.uniform(0.3, 1)
        while at < 3.9:
            t = time(0.045)
            clap = band(noise(0.045), tone, tone * 2.6) * np.exp(-t * 115) * size * random.uniform(0.6, 1)
            first = int(at * RATE)
            result[first:first + len(clap)] += clap
            at += pace * random.uniform(0.88, 1.12)
    t = np.arange(len(result)) / RATE
    return room(result * np.minimum(1, t / 0.4) * np.clip((4.2 - t) / 1.4, 0, 1), 0.9, 0.35)[:int(4.6 * RATE)]


@sound('TV noise')
def tv_noise():
    return fade(band(noise(1.6), 300, 12000), 0.003, 0.003)


def main(directory):
    os.makedirs(directory, exist_ok=True)
    for name, (_, make) in SOUNDS.items():
        samples = fade(np.asarray(make(), dtype=float), 0.001, 0.01)
        samples = samples - np.mean(samples)
        # All about as loud: long ones are quieter at their peak
        loud = np.sqrt(np.mean(np.sort(samples ** 2)[-RATE // 3:]))
        samples = np.tanh(samples * 0.22 / loud) if loud else samples
        samples *= min(1, 0.75 / np.max(np.abs(samples)))
        data = (samples * 32767).astype('<i2').tobytes()
        subprocess.run(
            ['ffmpeg', '-v', 'error', '-y', '-f', 's16le', '-ar', str(RATE), '-ac', '1', '-i', 'pipe:0',
             '-b:a', '128k', os.path.join(directory, f'{name}.mp3')], input=data, check=True)
    print(len(SOUNDS), 'sounds')


if __name__ == '__main__':
    main(sys.argv[1])
