# Gera os PNGs do PWA a partir da marca public/Ygara.svg (mesma geometria).
# Uso: functions/venv/Scripts/python tools/gen_icons.py
from PIL import Image, ImageDraw

RIVER = (0x52, 0xe2, 0xc0, 255)
TOP = (0x17, 0x33, 0x3c)
BOT = (0x0e, 0x23, 0x29)

# Contorno do Y em unidades do viewBox 768: ('L', x, y) e ('C', c1, c2, end).
OUTLINE = [
    ('M', 150, 153.6),
    ('L', 272, 153.6),
    ('C', 272, 182, 283, 208, 301, 226),
    ('L', 365, 290),
    ('C', 378, 304, 384, 314, 384, 330),
    ('C', 384, 314, 390, 304, 403, 290),
    ('L', 467, 226),
    ('C', 485, 208, 496, 182, 496, 153.6),
    ('L', 618, 153.6),
    ('C', 618, 203, 598, 251, 560, 289),
    ('L', 476, 355),
    ('C', 446, 388, 439, 418, 439, 450),
    ('L', 439, 514),
    ('C', 439, 565, 415, 608, 384, 650),
    ('C', 353, 608, 329, 565, 329, 514),
    ('L', 329, 450),
    ('C', 329, 418, 322, 388, 292, 355),
    ('L', 208, 289),
    ('C', 170, 251, 150, 203, 150, 153.6),
]

def bez(p0, p1, p2, p3, n=48):
    pts = []
    for i in range(1, n + 1):
        t = i / n; mt = 1 - t
        pts.append((
            mt**3*p0[0] + 3*mt*mt*t*p1[0] + 3*mt*t*t*p2[0] + t**3*p3[0],
            mt**3*p0[1] + 3*mt*mt*t*p1[1] + 3*mt*t*t*p2[1] + t**3*p3[1]))
    return pts

def outline_points():
    pts = []
    for seg in OUTLINE:
        if seg[0] == 'M':
            pts.append((seg[1], seg[2]))
        elif seg[0] == 'L':
            pts.append((seg[1], seg[2]))
        else:
            _, c1x, c1y, c2x, c2y, x, y = seg
            pts += bez(pts[-1], (c1x, c1y), (c2x, c2y), (x, y))
    return pts

def y_mark(d, s, tx, ty):
    pts = [(x*s + tx, y*s + ty) for x, y in outline_points()]
    d.polygon(pts, fill=RIVER)

def gradient(size):
    img = Image.new('RGB', (size, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / (size - 1)
        d.line([(0, y), (size, y)],
               fill=tuple(round(TOP[i] + (BOT[i] - TOP[i]) * t) for i in range(3)))
    return img

def make(size, maskable):
    ss = size * 4
    unit = ss / 768
    img = Image.new('RGBA', (ss, ss), (0, 0, 0, 0))
    grad = gradient(ss).convert('RGBA')
    if maskable:
        img.paste(grad, (0, 0))
    else:
        m = Image.new('L', (ss, ss), 0)
        ImageDraw.Draw(m).rounded_rectangle(
            [0, 0, ss, ss], radius=166.4*unit, fill=255)
        img.paste(grad, (0, 0), m)
    d = ImageDraw.Draw(img)
    if maskable:
        y_mark(d, 0.78*unit, 83*unit, 97*unit)
    else:
        y_mark(d, unit, 0, 0)
    return img.resize((size, size), Image.LANCZOS)

make(192, False).save('web/public/icon-192.png')
make(512, False).save('web/public/icon-512.png')
make(512, True).save('web/public/icon-maskable-512.png')
print('icons written')
