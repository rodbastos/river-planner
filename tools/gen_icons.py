# Gera os PNGs do PWA a partir da marca public/Ygara.svg (mesma geometria).
# Uso: functions/venv/Scripts/python tools/gen_icons.py
from PIL import Image, ImageDraw

RIVER = (0x52, 0xe2, 0xc0, 255)
TOP = (0x17, 0x33, 0x3c)
BOT = (0x0e, 0x23, 0x29)

# Contorno do Y em unidades do viewBox 768: ('L', x, y) e ('C', c1, c2, end).
OUTLINE = [
    ('M', 170.667, 153.6),
    ('L', 256, 153.6),
    ('C', 256, 180, 266.5, 205.5, 285.5, 224.5),
    ('L', 349, 288),
    ('C', 364, 303, 375, 316, 384, 330),
    ('C', 393, 316, 404, 303, 419, 288),
    ('L', 482.5, 224.5),
    ('C', 501.5, 205.5, 512, 180, 512, 153.6),
    ('L', 597.333, 153.6),
    ('C', 597.333, 203, 576, 251, 538, 289),
    ('L', 474, 353),
    ('C', 443, 384, 426.667, 414, 426.667, 448),
    ('L', 426.667, 512),
    ('C', 426.667, 557, 410, 601, 384, 640),
    ('C', 358, 601, 341.333, 557, 341.333, 512),
    ('L', 341.333, 448),
    ('C', 341.333, 414, 325, 384, 294, 353),
    ('L', 230, 289),
    ('C', 192, 251, 170.667, 203, 170.667, 153.6),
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
