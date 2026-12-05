#!/usr/bin/env python3
"""Generate committed Hither icons from web art. Requires Python 3 and FFmpeg."""
import base64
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


def tray(size, outlined=False):
    source = pixels('hither-mark-mono.png', size)
    result = bytearray(source)
    for i in range(0, len(result), 4):
        # Keep the original silhouette and soften lost brush detail at small sizes.
        alpha = min(255, source[i+3] * 3 // 2)
        result[i:i+4] = bytes((0, 0, 0, alpha))
    if outlined:
        # A white one-pixel halo keeps the black mark visible on dark taskbars.
        for y in range(size):
            for x in range(size):
                i = (y*size+x)*4
                if result[i+3]:
                    continue
                nearby = [source[(ny*size+nx)*4+3] for ny in range(max(0,y-1), min(size,y+2)) for nx in range(max(0,x-1), min(size,x+2))]
                result[i:i+4] = bytes((255, 255, 255, max(nearby)))
    return png(size, result)


def ico(images):
    offset = 6 + 16*len(images)
    headers = []
    for size, data in images:
        headers.append(struct.pack('<BBBBHHII', size, size, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    return struct.pack('<HHH', 0, 1, len(images)) + b''.join(headers) + b''.join(data for _, data in images)


def icns():
    chunks = []
    for size, kind in [(32, b'icp5'), (64, b'icp6'), (128, b'ic07'), (256, b'ic08'), (512, b'ic09'), (1024, b'ic10')]:
        data = png(size, pixels('app-icon-light.png', size))
        chunks.append(kind + struct.pack('>I', len(data)+8) + data)
    body = b''.join(chunks)
    return b'icns' + struct.pack('>I', len(body)+8) + body


def template_tiff():
    # Both TIFF representations describe 22 points, matching trayjs's native size.
    images = [(22, 72), (44, 144)]
    entry_count = 14
    ifd_size = 2 + entry_count*12 + 4
    payload_offset = 8 + len(images)*ifd_size
    payload = bytearray()
    directories = []
    for index, (size, dpi) in enumerate(images):
        bits_offset = payload_offset + len(payload)
        payload.extend(struct.pack('<4H', 8, 8, 8, 8))
        resolution_offset = payload_offset + len(payload)
        payload.extend(struct.pack('<II', dpi, 1))
        image_offset = payload_offset + len(payload)
        raw = pixels('hither-mark-mono.png', size)
        rgba = bytearray(raw)
        for i in range(0, len(raw), 4):
            rgba[i:i+4] = bytes((0, 0, 0, min(255, raw[i+3]*3//2)))
        payload.extend(rgba)
        entries = [
            (256,4,1,size), (257,4,1,size), (258,3,4,bits_offset),
            (259,3,1,1), (262,3,1,2), (273,4,1,image_offset),
            (277,3,1,4), (278,4,1,size), (279,4,1,len(rgba)),
            (282,5,1,resolution_offset), (283,5,1,resolution_offset),
            (284,3,1,1), (296,3,1,2), (338,3,1,2),
        ]
        directory = struct.pack('<H', entry_count)
        directory += b''.join(struct.pack('<HHII', *entry) for entry in entries)
        directory += struct.pack('<I', 8+ifd_size if index == 0 else 0)
        directories.append(directory)
    return b'II' + struct.pack('<HI', 42, 8) + b''.join(directories) + payload


# Only the tray icons are embedded; the app icon ships as a file.
assets = {
    'trayTemplateTiff': template_tiff(),
    'trayPng': tray(32, True),
    'trayIco': ico([(size, tray(size, True)) for size in (16, 24, 32, 48)]),
}
lines = ['// Generated from public/brand artwork by scripts/generate-helper-icons.py.']
for name, data in assets.items():
    lines.append(f'export const {name} =\n  "{base64.b64encode(data).decode()}";')
(ROOT / 'src/helper/tray-icon.ts').write_text('\n'.join(lines) + '\n')
(BRAND / 'AppIcon.icns').write_bytes(icns())
