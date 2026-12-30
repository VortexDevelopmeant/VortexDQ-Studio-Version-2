"""Puts the media package together: sounds, effects, meme pictures and moving emojis.

Usage: python build.py <directory> <version>
Needs numpy, scipy, pillow and playwright, and ffmpeg in the path.
"""
import hashlib
import io
import json
import os
import subprocess
import sys
import urllib.request

from PIL import Image
from playwright.sync_api import sync_playwright

import effects
import sounds

HERE = os.path.dirname(os.path.abspath(__file__))
# Noto Emoji Animation, Copyright Google LLC, CC BY 4.0
EMOJIS = {
    '1f602': 'Tears of joy', '1f923': 'Rolling on the floor', '1f62d': 'Crying', '1f631': 'Screaming', '1f92f': 'Mind blown',
    '1f480': 'Skull', '1f921': 'Clown', '1f60e': 'Sunglasses', '1f914': 'Thinking', '1f928': 'Raised eyebrow',
    '1f644': 'Rolling eyes', '1f621': 'Rage', '1f92c': 'Cursing', '1f976': 'Freezing', '1f975': 'Hot',
    '1f973': 'Party', '1f929': 'Star eyes', '1f60d': 'Heart eyes', '1f633': 'Flushed', '1fae0': 'Melting',
    '1fae1': 'Salute', '1f634': 'Sleeping', '1f913': 'Nerd', '1f47b': 'Ghost', '1f4a9': 'Poop', '1f608': 'Devil',
    '1f525': 'Fire emoji', '1f4a5': 'Collision', '1f4af': 'Hundred', '1f389': 'Party popper', '2764_fe0f': 'Beating heart',
    '1f494': 'Broken heart', '1f440': 'Eyes', '1f44f': 'Clapping', '1f44d': 'Thumbs up', '1f44e': 'Thumbs down',
    '1f5ff': 'Moai', '1f3c6': 'Trophy', '1f680': 'Rocket', '1f6a8': 'Police light', '1f4a3': 'Bomb', '1f438': 'Frog',
    '1f410': 'Goat', '1f40c': 'Snail', '1f4b8': 'Flying money', '1f37f': 'Popcorn',
}
CREDIT = 'Noto Emoji by Google, CC BY 4.0, made smaller'


def seconds(file):
    if file.endswith('.gif'):
        with Image.open(file) as picture:
            total = 0
            for frame in range(picture.n_frames):
                picture.seek(frame)
                total += picture.info['duration']
        return round(total / 1000, 2)
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
                         capture_output=True, text=True, check=True).stdout.strip()
    return round(float(out), 2)


def main(directory, version):
    files = []

    def add(kind, folder, name, title, extension, credit='', blend='normal'):
        file = f'{folder}/{name}.{extension}'
        data = open(os.path.join(directory, file), 'rb').read()
        files.append({
            'file': file, 'name': title, 'kind': kind, 'credit': credit, 'blend': blend, 'size': len(data),
            'duration': 0 if extension == 'png' else seconds(os.path.join(directory, file)),
            'sha256': hashlib.sha256(data).hexdigest()})

    for folder in ('meme', 'gif', 'sound', 'effect'):
        os.makedirs(os.path.join(directory, folder), exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROME') or None)
        page = browser.new_page(viewport={'width': 1700, 'height': 1100})
        page.goto(f'file://{HERE}/stickers.html')
        for name, title in page.evaluate('Object.entries(stickers).map(([name, [title]]) => [name, title])'):
            page.evaluate('name => show(name)', name)
            png = page.locator('svg').screenshot(omit_background=True)
            Image.open(io.BytesIO(png)).save(os.path.join(directory, 'meme', f'{name}.png'), optimize=True)
            add('meme', 'meme', name, title, 'png')
        browser.close()

    for code, title in EMOJIS.items():
        name = title.lower().replace(' ', '-')
        target = os.path.join(directory, 'gif', f'{name}.gif')
        if not os.path.exists(target):
            url = f'https://fonts.gstatic.com/s/e/notoemoji/latest/{code}/512.gif'
            data = urllib.request.urlopen(url).read()
            # Smaller, with colors for this picture only
            subprocess.run(
                ['ffmpeg', '-v', 'error', '-y', '-f', 'gif', '-i', 'pipe:0', '-filter_complex',
                 'fps=100/6,scale=256:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:reserve_transparent=1[p];'
                 '[b][p]paletteuse=dither=none:alpha_threshold=128', target], input=data, check=True)
        add('gif', 'gif', name, title, 'gif', CREDIT)

    if not os.listdir(os.path.join(directory, 'sound')):
        sounds.main(os.path.join(directory, 'sound'))
    for name, (title, _) in sounds.SOUNDS.items():
        add('sound', 'sound', name.replace('_', '-'), title, 'mp3')

    for name, (title, _, _) in effects.EFFECTS.items():
        if not os.path.exists(os.path.join(directory, 'effect', f'{name}.mp4')):
            effects.write(os.path.join(directory, 'effect'), name)
        add('effect', 'effect', name, title, 'mp4', blend='screen')

    with open(os.path.join(directory, 'index.json'), 'w') as out:
        json.dump({'version': version, 'files': files}, out, indent=1)
    print(len(files), 'files,', round(sum(file['size'] for file in files) / 1e6, 1), 'MB')


if __name__ == '__main__':
    main(sys.argv[1], int(sys.argv[2]))
