"""把立绘的纯色/渐变底抠成透明（四角取色 + 色差 + 羽化）。PIL 不可用时静默退出。"""
import sys

def main(path, near=24, far=46):
    try:
        from PIL import Image, ImageFilter
    except Exception:
        return 2
    try:
        img = Image.open(path).convert('RGBA')
    except Exception:
        return 3
    w, h = img.size
    px = img.load()
    def corner(cx, cy):
        vals = []
        for x in range(cx, cx + 5):
            for y in range(cy, cy + 5):
                vals.append(px[min(w - 1, x), min(h - 1, y)][:3])
        n = len(vals)
        return tuple(sum(v[i] for v in vals) // n for i in range(3))
    corners = [corner(0, 0), corner(w - 5, 0), corner(0, h - 5), corner(w - 5, h - 5)]
    base = tuple(sum(c[i] for c in corners) // 4 for i in range(3))
    spread = max(max(abs(c[i] - base[i]) for i in range(3)) for c in corners)
    if spread > 26:
        return 4
    alpha = img.split()[3]
    ap = alpha.load()
    near, far = max(0, min(254, near)), max(1, min(255, far))
    if near >= far:
        return 5
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            d = max(abs(r - base[0]), abs(g - base[1]), abs(b - base[2]))
            if d <= near:
                ap[x, y] = 0
            elif d < far:
                ap[x, y] = int(255 * (d - near) / (far - near))
    alpha = alpha.filter(ImageFilter.GaussianBlur(0.6))
    img.putalpha(alpha)
    img.save(path, 'PNG')
    return 0

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file')
    parser.add_argument('--near', type=int, default=24)
    parser.add_argument('--far', type=int, default=46)
    args = parser.parse_args()
    sys.exit(main(args.file, args.near, args.far))
