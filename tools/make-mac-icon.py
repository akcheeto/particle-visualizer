# Draws the Mac icon (the same tile as app.ico, with the margin and rounder
# corners other Mac icons have) into app/mac/app.iconset. Needs Pillow.
import os
from PIL import Image, ImageDraw
DOTS = [((7, 16, 2), (255, 28, 48)), ((11, 9, 2.2), (255, 28, 48)), ((15, 20, 2.4), (255, 28, 48)),
        ((19, 11, 2), (14, 117, 255)), ((9, 24, 1.6), (14, 117, 255)), ((24, 18, 2), (148, 41, 250)), ((23, 7, 1.5), (148, 41, 250))]
BIG, TILE = 4096, 4096 * 824 / 1024   # drawn at four times the largest size, then made smaller
image = Image.new('RGBA', (BIG, BIG)); draw = ImageDraw.Draw(image)
edge = (BIG - TILE) / 2
draw.rounded_rectangle([edge, edge, BIG - edge, BIG - edge], TILE * .225, fill=(9, 10, 14, 255))
for (x, y, r), color in DOTS:
    x, y, r = edge + x * TILE / 32, edge + y * TILE / 32, r * TILE / 32
    draw.ellipse([x - r, y - r, x + r, y + r], fill=color + (255,))
out = os.path.join(os.path.dirname(__file__), '..', 'app', 'mac', 'app.iconset')
os.makedirs(out, exist_ok=True)
for n in (16, 32, 128, 256, 512):
    for times in (1, 2):
        image.resize((n * times, n * times), Image.LANCZOS).save(os.path.join(out, f'icon_{n}x{n}{"@2x" if times == 2 else ""}.png'))
