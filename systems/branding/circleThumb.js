// systems/branding/circleThumb.js
// Turns a square-ish JPEG into a circular picture for the FakeQ card thumbnail.
//
// WhatsApp draws jpegThumbnail in a fixed rectangle, so the circle is baked into the pixels.
// A JPEG has no transparency, so the corners are filled with a solid colour (CORNER_COLOR,
// default a neutral grey that is not harsh on the dark or the light quote background). Optional
// experiment: FAKEQ_THUMB_PNG=1 sends a PNG with transparent corners instead (only worth it if a
// real client shows it; the default stays JPEG, the format WhatsApp documents for this field).
// Pure JS (jpeg-js, pngjs), no native build. Never throws: on any problem it returns the input.

import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const OUT_MAX = 128; // output side in px (keeps the thumbnail well under 30 KB)
const QUALITY = 85;

const parseColor = (hex, fallback) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    const v = parseInt(m ? m[1] : fallback, 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};

const isJpeg = (b) => Buffer.isBuffer(b) && b.length > 3 && b[0] === 0xff && b[1] === 0xd8;

/** Pixels (RGBA, side x side) of the centre square of a decoded image, resampled bilinearly. */
const squareRGBA = (img, side) => {
    const crop = Math.min(img.width, img.height);
    const ox = (img.width - crop) / 2;
    const oy = (img.height - crop) / 2;
    const out = Buffer.alloc(side * side * 4);
    const scale = crop / side;
    const px = (x, y, c) => img.data[(Math.min(img.height - 1, y) * img.width + Math.min(img.width - 1, x)) * 4 + c];
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            const sx = ox + (x + 0.5) * scale - 0.5;
            const sy = oy + (y + 0.5) * scale - 0.5;
            const x0 = Math.max(0, Math.floor(sx));
            const y0 = Math.max(0, Math.floor(sy));
            const fx = Math.max(0, sx - x0);
            const fy = Math.max(0, sy - y0);
            for (let c = 0; c < 3; c++) {
                const top = px(x0, y0, c) * (1 - fx) + px(x0 + 1, y0, c) * fx;
                const bot = px(x0, y0 + 1, c) * (1 - fx) + px(x0 + 1, y0 + 1, c) * fx;
                out[(y * side + x) * 4 + c] = Math.round(top * (1 - fy) + bot * fy);
            }
            out[(y * side + x) * 4 + 3] = 255;
        }
    }
    return out;
};

/**
 * @param {Buffer} buf JPEG
 * @param {{corner?: string, png?: boolean}} [opts]
 * @returns {Buffer} circular JPEG (or PNG when opts.png), or `buf` itself if it cannot be processed
 */
export const circularThumb = (buf, opts = {}) => {
    try {
        if (!isJpeg(buf)) return buf;
        const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 64 });
        if (!img?.width || !img?.height) return buf;
        const side = Math.max(16, Math.min(OUT_MAX, Math.min(img.width, img.height)));
        const rgba = squareRGBA(img, side);
        const [fr, fg, fb] = parseColor(opts.corner ?? process.env.FAKEQ_THUMB_CORNER, '808080');
        const png = opts.png ?? process.env.FAKEQ_THUMB_PNG === '1';
        const r = side / 2;
        for (let y = 0; y < side; y++) {
            for (let x = 0; x < side; x++) {
                // coverage of the circle at this pixel, 1 px soft edge for anti-aliasing
                const d = Math.hypot(x + 0.5 - r, y + 0.5 - r);
                const cov = Math.max(0, Math.min(1, r - d + 0.5));
                const i = (y * side + x) * 4;
                if (png) {
                    rgba[i + 3] = Math.round(255 * cov);
                } else if (cov < 1) {
                    rgba[i] = Math.round(rgba[i] * cov + fr * (1 - cov));
                    rgba[i + 1] = Math.round(rgba[i + 1] * cov + fg * (1 - cov));
                    rgba[i + 2] = Math.round(rgba[i + 2] * cov + fb * (1 - cov));
                }
            }
        }
        if (png) {
            const p = new PNG({ width: side, height: side });
            rgba.copy(p.data);
            return PNG.sync.write(p);
        }
        const out = jpeg.encode({ data: rgba, width: side, height: side }, QUALITY).data;
        return isJpeg(out) && out.length ? out : buf;
    } catch {
        return buf;
    }
};

export const thumbMime = (buf) => (Buffer.isBuffer(buf) && buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : 'image/jpeg');
