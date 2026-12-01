#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成托盘图标与窗口图标（纯标准库手写 PNG，不依赖 Pillow）。

  assets/tray.png    32×32  透明底 + 青绿圆环（Windows 任务栏/托盘）
  assets/icon.png   256×256 深色圆角底 + 同款圆环（窗口/未来安装包）
"""
from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ASSETS.mkdir(exist_ok=True)

ACCENT = (92, 225, 160)     # --accent
ACCENT_HI = (168, 246, 208)
BG = (10, 12, 16)           # --bg


def _chunk(kind: bytes, data: bytes) -> bytes:
    return (struct.pack(">I", len(data)) + kind + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))


def write_png(path: Path, w: int, h: int, px: bytearray) -> None:
    raw = bytearray()
    for y in range(h):
        raw.append(0)                                   # filter type 0
        raw += px[y * w * 4:(y + 1) * w * 4]
    png = (b"\x89PNG\r\n\x1a\n"
           + _chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
           + _chunk(b"IDAT", zlib.compress(bytes(raw), 9))
           + _chunk(b"IEND", b""))
    path.write_bytes(png)


def clamp01(v: float) -> float:
    return 0.0 if v < 0 else 1.0 if v > 1 else v


def over(dst, src, a: float):
    """src 以 alpha a 叠加到 dst（均为 0-255 元组）"""
    return tuple(src[i] * a + dst[i] * (1 - a) for i in range(3))


def sd_round_box(px: float, py: float, hw: float, hh: float, r: float) -> float:
    qx, qy = abs(px) - hw + r, abs(py) - hh + r
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def render(size: int, with_bg: bool) -> bytearray:
    px = bytearray(size * size * 4)
    c = (size - 1) / 2.0
    R = size * 0.325
    ring_w = max(1.6, size * 0.075)
    dot_r = R * 0.34
    radius = size * 0.22 if with_bg else 0.0

    for y in range(size):
        for x in range(size):
            # 与像素中心的距离场，1px 线性过渡做抗锯齿
            dx, dy = x - c, y - c
            d = math.hypot(dx, dy)

            a_ring = clamp01(ring_w / 2 + 0.5 - abs(d - R))
            a_dot = clamp01(dot_r + 0.5 - d)
            a_shape = max(a_ring, a_dot)
            if a_shape <= 0.004:
                continue

            if with_bg:
                a_bg = clamp01(0.5 - sd_round_box(dx, dy, size / 2, size / 2, radius))
                if a_bg <= 0.004:
                    continue
                rgb = BG
                alpha = a_bg
            else:
                rgb = (0, 0, 0)
                alpha = 0.0

            if a_ring > 0:
                rgb = over(rgb, ACCENT, a_ring * (1.0 if with_bg else 1.0))
            if a_dot > 0:
                rgb = over(rgb, ACCENT_HI, a_dot * 0.92)
            alpha = max(alpha, a_shape) if not with_bg else min(1.0, alpha + a_shape * 0.0)
            if not with_bg:
                alpha = a_shape

            i = (y * size + x) * 4
            px[i] = int(rgb[0])
            px[i + 1] = int(rgb[1])
            px[i + 2] = int(rgb[2])
            px[i + 3] = int(alpha * 255)
    return px


def main() -> None:
    write_png(ASSETS / "tray.png", 32, 32, render(32, with_bg=False))
    write_png(ASSETS / "icon.png", 256, 256, render(256, with_bg=True))
    for name in ("tray.png", "icon.png"):
        p = ASSETS / name
        print(f"✓ {p.relative_to(ROOT)}  {p.stat().st_size} bytes")


if __name__ == "__main__":
    main()
