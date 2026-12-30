"""Makes the wipes of the video editor from those of Kdenlive (data/lumas/HD, CC0, by Massimo Stella).

A wipe is a gray picture: dark parts change first. They are made smaller, to 480 x 270 with 16 bits,
and packed. Usage: python3 get-kdenlive-wipes.py <data/lumas/HD> <shared-resources/video-editor/wipes>
"""
import array
import gzip
import pathlib
import sys

WIDTH, HEIGHT = 480, 270


def read_pgm(file):
    data = file.read_bytes()
    parts, at = [], 0
    while len(parts) < 4:
        end = at
        while data[end : end + 1].strip():
            end += 1
        if data[at : at + 1] == b"#":
            at = data.index(b"\n", at) + 1
            continue
        if end > at:
            parts.append(data[at:end])
        at = end + 1
    assert parts[0] == b"P5"
    width, height, top = (int(part) for part in parts[1:])
    pixels = array.array("H" if top > 255 else "B", data[at:])
    if top > 255:
        pixels.byteswap()
    assert len(pixels) == width * height
    return width, height, top, pixels


source, target = (pathlib.Path(argument) for argument in sys.argv[1:3])
for file in sorted(source.glob("*.pgm")):
    width, height, top, pixels = read_pgm(file)
    small = array.array("H")
    for y in range(HEIGHT):
        rows = range(y * height // HEIGHT, (y + 1) * height // HEIGHT)
        for x in range(WIDTH):
            columns = range(x * width // WIDTH, (x + 1) * width // WIDTH)
            total = sum(pixels[row * width + column] for row in rows for column in columns)
            small.append(round(total / len(rows) / len(columns) / top * 65535))
    if sys.byteorder == "big":
        small.byteswap()
    (target / f"{file.stem}.gz").write_bytes(gzip.compress(small.tobytes(), 9, mtime=0))
    print(file.stem, width, height, top)
