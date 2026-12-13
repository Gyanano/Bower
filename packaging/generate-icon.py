#!/usr/bin/env python3
"""Pure-Python PNG-to-ICO converter for Bower desktop packaging.

Generates a multi-resolution Windows .ico container (256x256 PNG + 64/48/32/16
32-bit BGRA DIB entries) using only the Python standard library (zlib + struct).
"""

from __future__ import annotations

import argparse
import struct
import sys
import zlib
from pathlib import Path

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
DEFAULT_SIZES = (256, 64, 48, 32, 16)


def _paeth_predictor(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _unfilter_scanlines(raw: bytes, width: int, height: int, bpp: int) -> bytearray:
    stride = width * bpp
    expected_len = (stride + 1) * height
    if len(raw) < expected_len:
        raise ValueError(f"Decompressed PNG data too short: got {len(raw)}, expected {expected_len}")

    out = bytearray(height * stride)
    prev_row = bytearray(stride)
    pos = 0

    for y in range(height):
        filter_type = raw[pos]
        pos += 1
        row_start = y * stride
        scan = raw[pos : pos + stride]
        pos += stride
        cur_row = bytearray(stride)

        if filter_type == 0:
            cur_row[:] = scan
        elif filter_type == 1:
            for i in range(stride):
                left = cur_row[i - bpp] if i >= bpp else 0
                cur_row[i] = (scan[i] + left) & 0xFF
        elif filter_type == 2:
            for i in range(stride):
                cur_row[i] = (scan[i] + prev_row[i]) & 0xFF
        elif filter_type == 3:
            for i in range(stride):
                left = cur_row[i - bpp] if i >= bpp else 0
                up = prev_row[i]
                cur_row[i] = (scan[i] + ((left + up) >> 1)) & 0xFF
        elif filter_type == 4:
            for i in range(stride):
                left = cur_row[i - bpp] if i >= bpp else 0
                up = prev_row[i]
                up_left = prev_row[i - bpp] if i >= bpp else 0
                cur_row[i] = (scan[i] + _paeth_predictor(left, up, up_left)) & 0xFF
        else:
            raise ValueError(f"Unsupported PNG scanline filter type: {filter_type}")

        out[row_start : row_start + stride] = cur_row
        prev_row = cur_row

    return out


def decode_png_rgba(png_bytes: bytes) -> tuple[int, int, bytearray]:
    """Decode an 8-bit non-interlaced PNG into raw RGBA bytes."""
    if not png_bytes.startswith(PNG_SIGNATURE):
        raise ValueError("Input file is not a valid PNG signature")

    offset = len(PNG_SIGNATURE)
    width = 0
    height = 0
    bit_depth = 0
    color_type = 0
    interlace = 0
    palette: bytes = b""
    trns: bytes = b""
    idat_chunks: list[bytes] = []

    while offset + 8 <= len(png_bytes):
        chunk_len, chunk_type = struct.unpack(">I4s", png_bytes[offset : offset + 8])
        offset += 8
        chunk_data = png_bytes[offset : offset + chunk_len]
        offset += chunk_len + 4  # Skip CRC32

        if chunk_type == b"IHDR":
            width, height, bit_depth, color_type, comp, flt, interlace = struct.unpack(">IIBBBBB", chunk_data)
            if comp != 0 or flt != 0:
                raise ValueError(f"Unsupported PNG compression/filter method: {comp}/{flt}")
            if bit_depth != 8:
                raise ValueError(f"Unsupported PNG bit depth {bit_depth}; expected 8-bit")
            if interlace != 0:
                raise ValueError("Interlaced PNGs are not supported")
        elif chunk_type == b"PLTE":
            palette = chunk_data
        elif chunk_type == b"tRNS":
            trns = chunk_data
        elif chunk_type == b"IDAT":
            idat_chunks.append(chunk_data)
        elif chunk_type == b"IEND":
            break

    if width <= 0 or height <= 0 or not idat_chunks:
        raise ValueError("Invalid or incomplete PNG image")

    bpp_map = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
    if color_type not in bpp_map:
        raise ValueError(f"Unsupported PNG color type: {color_type}")
    bpp = bpp_map[color_type]

    decompressed = zlib.decompress(b"".join(idat_chunks))
    pixels = _unfilter_scanlines(decompressed, width, height, bpp)

    if color_type == 6:
        return width, height, pixels

    rgba = bytearray(width * height * 4)
    if color_type == 2:
        for idx in range(width * height):
            s = idx * 3
            d = idx * 4
            rgba[d] = pixels[s]
            rgba[d + 1] = pixels[s + 1]
            rgba[d + 2] = pixels[s + 2]
            rgba[d + 3] = 255
    elif color_type == 4:
        for idx in range(width * height):
            s = idx * 2
            d = idx * 4
            v = pixels[s]
            rgba[d] = v
            rgba[d + 1] = v
            rgba[d + 2] = v
            rgba[d + 3] = pixels[s + 1]
    elif color_type == 0:
        for idx in range(width * height):
            v = pixels[idx]
            d = idx * 4
            rgba[d] = v
            rgba[d + 1] = v
            rgba[d + 2] = v
            rgba[d + 3] = 255
    elif color_type == 3:
        for idx in range(width * height):
            p_idx = pixels[idx]
            d = idx * 4
            p_off = p_idx * 3
            rgba[d] = palette[p_off] if p_off < len(palette) else 0
            rgba[d + 1] = palette[p_off + 1] if p_off + 1 < len(palette) else 0
            rgba[d + 2] = palette[p_off + 2] if p_off + 2 < len(palette) else 0
            rgba[d + 3] = trns[p_idx] if p_idx < len(trns) else 255

    return width, height, rgba


def resize_rgba_area(src: bytearray, sw: int, sh: int, dw: int, dh: int) -> bytearray:
    """Downsample/resample RGBA buffer using premultiplied-alpha area averaging."""
    if sw == dw and sh == dh:
        return bytearray(src)

    dst = bytearray(dw * dh * 4)

    # Fast exact integer block averaging when source is an integer multiple of dest.
    if sw % dw == 0 and sh % dh == 0:
        bx = sw // dw
        by = sh // dh
        block_count = bx * by
        src_stride = sw * 4
        dst_stride = dw * 4

        for dy in range(dh):
            sy0 = dy * by
            dst_row = dy * dst_stride
            for dx in range(dw):
                sx0 = dx * bx
                sum_r = 0
                sum_g = 0
                sum_b = 0
                sum_a = 0
                for ky in range(by):
                    row_off = (sy0 + ky) * src_stride + sx0 * 4
                    for kx in range(bx):
                        p = row_off + kx * 4
                        a = src[p + 3]
                        if a:
                            sum_r += src[p] * a
                            sum_g += src[p + 1] * a
                            sum_b += src[p + 2] * a
                            sum_a += a
                out_p = dst_row + dx * 4
                out_a = (sum_a + block_count // 2) // block_count
                if out_a > 0 and sum_a > 0:
                    dst[out_p] = min(255, (sum_r + sum_a // 2) // sum_a)
                    dst[out_p + 1] = min(255, (sum_g + sum_a // 2) // sum_a)
                    dst[out_p + 2] = min(255, (sum_b + sum_a // 2) // sum_a)
                    dst[out_p + 3] = min(255, out_a)
        return dst

    # General fractional area resampling for arbitrary dimensions (e.g. 256 -> 48).
    x_ranges: list[tuple[int, int]] = []
    for dx in range(dw):
        x0 = (dx * sw) // dw
        x1 = max(x0 + 1, ((dx + 1) * sw + dw - 1) // dw)
        x_ranges.append((x0, min(sw, x1)))

    src_stride = sw * 4
    for dy in range(dh):
        y0 = (dy * sh) // dh
        y1 = min(sh, max(y0 + 1, ((dy + 1) * sh + dh - 1) // dh))
        for dx, (x0, x1) in enumerate(x_ranges):
            sum_r = 0
            sum_g = 0
            sum_b = 0
            sum_a = 0
            count = 0
            for sy in range(y0, y1):
                row_off = sy * src_stride
                for sx in range(x0, x1):
                    p = row_off + sx * 4
                    a = src[p + 3]
                    if a:
                        sum_r += src[p] * a
                        sum_g += src[p + 1] * a
                        sum_b += src[p + 2] * a
                        sum_a += a
                    count += 1
            out_p = (dy * dw + dx) * 4
            out_a = (sum_a + count // 2) // count if count else 0
            if out_a > 0 and sum_a > 0:
                dst[out_p] = min(255, (sum_r + sum_a // 2) // sum_a)
                dst[out_p + 1] = min(255, (sum_g + sum_a // 2) // sum_a)
                dst[out_p + 2] = min(255, (sum_b + sum_a // 2) // sum_a)
                dst[out_p + 3] = min(255, out_a)

    return dst


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_png_rgba(rgba: bytes | bytearray, width: int, height: int) -> bytes:
    """Encode raw RGBA pixels as a compact 8-bit RGBA PNG."""
    stride = width * 4
    raw = bytearray((stride + 1) * height)
    for y in range(height):
        src_off = y * stride
        dst_off = y * (stride + 1)
        raw[dst_off] = 0
        raw[dst_off + 1 : dst_off + 1 + stride] = rgba[src_off : src_off + stride]

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    return PNG_SIGNATURE + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def encode_dib_bmp(rgba: bytes | bytearray, width: int, height: int) -> bytes:
    """Encode RGBA pixels as a 32-bit BGRA DIB + 1bpp AND mask for ICO entries."""
    xor_stride = width * 4
    xor_data = bytearray(height * xor_stride)
    and_row_bytes = ((width + 31) // 32) * 4
    and_data = bytearray(height * and_row_bytes)

    for y in range(height):
        src_y = height - 1 - y  # Bottom-up scanlines in BMP/DIB
        src_row = src_y * xor_stride
        dst_row = y * xor_stride
        and_row = y * and_row_bytes

        for x in range(width):
            sp = src_row + x * 4
            dp = dst_row + x * 4
            r = rgba[sp]
            g = rgba[sp + 1]
            b = rgba[sp + 2]
            a = rgba[sp + 3]
            xor_data[dp] = b
            xor_data[dp + 1] = g
            xor_data[dp + 2] = r
            xor_data[dp + 3] = a

            if a < 128:
                and_data[and_row + (x >> 3)] |= 0x80 >> (x & 7)

    header = struct.pack(
        "<IIIHHIIIIII",
        40,              # biSize
        width,           # biWidth
        height * 2,      # biHeight (XOR + AND masks combined)
        1,               # biPlanes
        32,              # biBitCount
        0,               # biCompression (BI_RGB)
        len(xor_data),   # biSizeImage
        0,               # biXPelsPerMeter
        0,               # biYPelsPerMeter
        0,               # biClrUsed
        0,               # biClrImportant
    )
    return header + bytes(xor_data) + bytes(and_data)


def build_ico(rgba: bytearray, src_w: int, src_h: int, sizes: tuple[int, ...], png_only: bool = False) -> bytes:
    """Build a multi-resolution Windows .ico byte payload."""
    sorted_sizes = sorted(set(sizes), reverse=True)
    cache: dict[int, bytearray] = {}

    # Seed with 256x256 first so smaller icons downsample fast from 256 instead of 1024.
    if max(sorted_sizes) >= 256 or (src_w >= 256 and src_h >= 256):
        cache[256] = resize_rgba_area(rgba, src_w, src_h, 256, 256)

    entries: list[tuple[int, bytes]] = []
    for size in sorted_sizes:
        if size <= 0 or size > 256:
            raise ValueError(f"ICO entry size must be between 1 and 256, got {size}")
        if size in cache:
            resized = cache[size]
        elif 256 in cache and size < 256:
            resized = resize_rgba_area(cache[256], 256, 256, size, size)
            cache[size] = resized
        else:
            resized = resize_rgba_area(rgba, src_w, src_h, size, size)
            cache[size] = resized

        # Use PNG payload for 256x256 (Vista+ spec) and 32bpp DIB BMP for <=128px
        # so both Windows Explorer and legacy GDI/Win32 icon loaders work seamlessly.
        if png_only or size >= 256:
            payload = encode_png_rgba(resized, size, size)
        else:
            payload = encode_dib_bmp(resized, size, size)
        entries.append((size, payload))

    header = struct.pack("<HHH", 0, 1, len(entries))
    dir_size = 16 * len(entries)
    offset = len(header) + dir_size

    directory = bytearray()
    payload_blob = bytearray()
    for size, payload in entries:
        dim = 0 if size == 256 else size
        directory.extend(
            struct.pack(
                "<BBBBHHII",
                dim,
                dim,
                0,
                0,
                1,
                32,
                len(payload),
                offset,
            )
        )
        payload_blob.extend(payload)
        offset += len(payload)

    return header + bytes(directory) + bytes(payload_blob)


def parse_args(argv: list[str]) -> argparse.Namespace:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Generate multi-size Windows BowerLogo.ico from BowerLogo.png")
    parser.add_argument(
        "--input",
        type=Path,
        default=repo_root / "BowerLogo.png",
        help="Path to source PNG image (default: <repo>/BowerLogo.png)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=repo_root / "packaging" / "BowerLogo.ico",
        help="Path to output ICO file (default: <repo>/packaging/BowerLogo.ico)",
    )
    parser.add_argument(
        "--sizes",
        default=",".join(str(s) for s in DEFAULT_SIZES),
        help="Comma-separated icon sizes up to 256 (default: 256,64,48,32,16)",
    )
    parser.add_argument(
        "--png-only",
        action="store_true",
        help="Store all icon sizes as PNG payloads instead of hybrid PNG+BMP",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv if argv is not None else sys.argv[1:])
    if not args.input.is_file():
        print(f"Error: source PNG not found: {args.input}", file=sys.stderr)
        return 1

    sizes = tuple(int(part.strip()) for part in args.sizes.split(",") if part.strip())
    if not sizes:
        print("Error: at least one icon size is required", file=sys.stderr)
        return 1

    png_bytes = args.input.read_bytes()
    width, height, rgba = decode_png_rgba(png_bytes)
    ico_bytes = build_ico(rgba, width, height, sizes=sizes, png_only=args.png_only)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(ico_bytes)
    print(f"Generated {args.output} ({len(ico_bytes)} bytes) with sizes {sorted(set(sizes), reverse=True)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
