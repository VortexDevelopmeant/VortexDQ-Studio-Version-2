"""Draws the pictures of the installer. Needs playwright and pillow. Run: python3 scripts/installer-art.py"""
import io
import os

from PIL import Image
from playwright.sync_api import sync_playwright

here = os.path.dirname(os.path.abspath(__file__))
out = os.path.join(here, "..", "installer-ui")
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROME"))
    page = browser.new_page()
    page.goto(f"file://{here}/installer-art.html")
    for name in ("side", "unside", "install", "open", "close"):
        picture = Image.open(io.BytesIO(page.locator(f"#{name}").screenshot())).convert("RGB")
        picture.save(os.path.join(out, f"{name}.bmp"))
        print(name, picture.size)
