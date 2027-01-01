import math
from PIL import Image, ImageDraw

RIVER = (0x52, 0xe2, 0xc0, 255)
TOP = (0x17, 0x33, 0x3c)
BOT = (0x0e, 0x23, 0x29)

def bez(p0, p1, p2, p3, n=90):
    pts = []
    for i in range(n + 1):
        t = i / n; mt = 1 - t
        pts.append((
            mt**3*p0[0] + 3*mt*mt*t*p1[0] + 3*mt*t*t*p2[0] + t**3*p3[0],
            mt**3*p0[1] + 3*mt*mt*t*p1[1] + 3*mt*t*t*p2[1] + t**3*p3[1]))
    return pts

def stroke_poly(pts, w):
    h = w / 2; left = []; right = []
    for i, (x, y) in enumerate(pts):
        ax, ay = pts[max(0, i - 1)]; bx, by = pts[min(len(pts) - 1, i + 1)]
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy) or 1
        nx, ny = -dy / L * h, dx / L * h
        left.append((x + nx, y + ny)); right.append((x - nx, y - ny))
    return left + right[::-1]

def y_mark(d, s, tx, ty):
    P = lambda x, y: (x*s + tx, y*s + ty)
    arms = bez(P(21,11), P(21,22.5), P(25.5,28.5), P(32,31)) + \
           bez(P(32,31), P(38.5,28.5), P(43,22.5), P(43,11))[1:]
    d.polygon(stroke_poly(arms, 10*s), fill=RIVER)
    cx, cy = P(32, 30.5); r = 5.1 * s
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=RIVER)
    left  = bez(P(32,28), P(27.4,36), P(27,45.5), P(32,57))
    right = bez(P(32,28), P(36.6,36), P(37,45.5), P(32,57))
    d.polygon(left + right[::-1], fill=RIVER)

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
    unit = ss / 64
    img = Image.new('RGBA', (ss, ss), (0, 0, 0, 0))
    grad = gradient(ss).convert('RGBA')
    if maskable:
        img.paste(grad, (0, 0))
    else:
        m = Image.new('L', (ss, ss), 0)
        ImageDraw.Draw(m).rounded_rectangle(
            [4*unit, 4*unit, 60*unit, 60*unit], radius=15*unit, fill=255)
        img.paste(grad, (0, 0), m)
    d = ImageDraw.Draw(img)
    if maskable:
        y_mark(d, 0.78*unit, 7*unit, 8.5*unit)
    else:
        y_mark(d, unit, 0, 0)
    return img.resize((size, size), Image.LANCZOS)

make(192, False).save('web/public/icon-192.png')
make(512, False).save('web/public/icon-512.png')
make(512, True).save('web/public/icon-maskable-512.png')
print('icons written')
