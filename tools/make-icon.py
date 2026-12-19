# Draws the visualizer's icon (the page's favicon: a dark tile with red, blue
# and purple grains) into app/app.ico. Standard library only.
import struct, zlib, os
DOTS = [((7, 16, 2), (255, 28, 48)), ((11, 9, 2.2), (255, 28, 48)), ((15, 20, 2.4), (255, 28, 48)),
        ((19, 11, 2), (14, 117, 255)), ((9, 24, 1.6), (14, 117, 255)), ((24, 18, 2), (148, 41, 250)), ((23, 7, 1.5), (148, 41, 250))]
def png(n):
    rows = []
    s = 32 / n
    for y in range(n):
        row = bytearray([0])
        for x in range(n):
            acc = [0, 0, 0, 0]
            for sy in range(4):
                for sx in range(4):
                    px, py = (x + (sx + .5) / 4) * s, (y + (sy + .5) / 4) * s
                    # rounded tile, radius 8
                    cx, cy = min(max(px, 8), 24), min(max(py, 8), 24)
                    if (px - cx) ** 2 + (py - cy) ** 2 > 64: continue
                    c = (9, 10, 14)
                    for (dx, dy, r), col in DOTS:
                        if (px - dx) ** 2 + (py - dy) ** 2 <= r * r: c = col
                    acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; acc[3] += 255
            a = acc[3] // 16
            row += bytes([acc[0] * 255 // max(1, acc[3]), acc[1] * 255 // max(1, acc[3]), acc[2] * 255 // max(1, acc[3]), a]) if a else bytes(4)
        rows.append(bytes(row))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b'')
sizes = [16, 24, 32, 48, 64, 256]
images = [png(n) for n in sizes]
out = struct.pack('<HHH', 0, 1, len(sizes)); at = 6 + 16 * len(sizes)
for n, im in zip(sizes, images):
    out += struct.pack('<BBBBHHII', n % 256, n % 256, 0, 0, 1, 32, len(im), at); at += len(im)
open(os.path.join(os.path.dirname(__file__), '..', 'app', 'app.ico'), 'wb').write(out + b''.join(images))
