#!/usr/bin/env python3
"""Generate committed Hither icons from web art. Requires Python 3 and FFmpeg."""
import pathlib
import struct
import subprocess
import zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
BRAND = ROOT / 'public/brand'


def pixels(name, size):
    return subprocess.check_output([
        'ffmpeg', '-v', 'error', '-i', str(BRAND / name),
        '-vf', f'scale={size}:{size}:flags=area', '-f', 'rawvideo',
        '-pix_fmt', 'rgba', '-threads', '1', 'pipe:1',
    ])


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


def png(size, rgba):
    rows = b''.join(b'\0' + rgba[y*size*4:(y+1)*size*4] for y in range(size))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b'')


def icns():
    chunks = []
    for size, kind in [(32, b'icp5'), (64, b'icp6'), (128, b'ic07'), (256, b'ic08'), (512, b'ic09'), (1024, b'ic10')]:
        data = png(size, pixels('app-icon-light.png', size))
        chunks.append(kind + struct.pack('>I', len(data)+8) + data)
    body = b''.join(chunks)
    return b'icns' + struct.pack('>I', len(body)+8) + body


# The tray icon is drawn by native/ui; only the app icon ships as a file.
(BRAND / 'AppIcon.icns').write_bytes(icns())
