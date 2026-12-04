// systems/branding/thumbPrep.js
// Prepares the small sender picture shown on the FakeQ card (the quoted jpegThumbnail).
//
// WhatsApp draws this thumbnail in its own small rounded box (about 50 dp, i.e. up to ~150 px on a
// phone), so a 96 px picture is stretched and looks soft. Here the source is cut to a square
// (a little above centre for portrait pictures, where faces sit), scaled down with area averaging
// (clean, no aliasing), lightly sharpened and encoded as a JPEG of FAKEQ_THUMB_SIDE px (default 160)
// that is kept under MAX_BYTES by lowering quality, then size, if needed.
// Pure JS (jpeg-js), no native build. Never throws: on any problem it returns the input.

import jpeg from 'jpeg-js';

const SIDE = Math.max(64, Math.min(256, Number(process.env.FAKEQ_THUMB_SIDE) || 160));
const MAX_BYTES = 18 * 1024;
const QUALITIES = [88, 82, 76, 70, 62];
const SHARPEN = 0.45; // 0 = off; mild unsharp mask
const FACE_BIAS = 0.3; // 0.5 = centred; lower = crop higher up (portrait sources only)

const isJpeg = (b) => Buffer.isBuffer(b) && b.length > 3 && b[0] === 0xff && b[1] === 0xd8;

/** Square region of the source: { x, y, size }. */
const cropBox = (w, h) => {
    const size = Math.min(w, h);
    return { x: Math.round((w - size) / 2), y: Math.round((h - size) * (h > w ? FACE_BIAS : 0.5)), size };
};

/** Area-average downscale of a square region to side x side RGBA. Never enlarges. */
const scaleSquare = (img, box, side) => {
    const out = Buffer.alloc(side * side * 4);
    const k = box.size / side;
    for (let y = 0; y < side; y++) {
        const y0 = box.y + y * k;
        const y1 = y0 + k;
        for (let x = 0; x < side; x++) {
            const x0 = box.x + x * k;
            const x1 = x0 + k;
            let r = 0, g = 0, b = 0, wsum = 0;
            for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
                const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
                for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
                    const w = wy * (Math.min(sx + 1, x1) - Math.max(sx, x0));
                    const i = (Math.min(img.height - 1, sy) * img.width + Math.min(img.width - 1, sx)) * 4;
                    r += img.data[i] * w;
                    g += img.data[i + 1] * w;
                    b += img.data[i + 2] * w;
                    wsum += w;
                }
            }
            const o = (y * side + x) * 4;
            out[o] = Math.round(r / wsum);
            out[o + 1] = Math.round(g / wsum);
            out[o + 2] = Math.round(b / wsum);
            out[o + 3] = 255;
        }
    }
    return out;
};

/** Mild unsharp mask (3x3 box blur as the base), edges left as they are. */
const sharpen = (rgba, side, amount) => {
    if (!amount) return rgba;
    const out = Buffer.from(rgba);
    for (let y = 1; y < side - 1; y++) {
        for (let x = 1; x < side - 1; x++) {
            const o = (y * side + x) * 4;
            for (let c = 0; c < 3; c++) {
                let s = 0;
                for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += rgba[((y + dy) * side + x + dx) * 4 + c];
                const v = rgba[o + c] + amount * (rgba[o + c] - s / 9);
                out[o + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
            }
        }
    }
    return out;
};

const encode = (img, side) => {
    const rgba = sharpen(scaleSquare(img, cropBox(img.width, img.height), side), side, SHARPEN);
    let best = null;
    for (const q of QUALITIES) {
        best = jpeg.encode({ data: rgba, width: side, height: side }, q).data;
        if (best.length <= MAX_BYTES) break;
    }
    return best;
};

/**
 * @param {Buffer} buf JPEG of any size
 * @returns {Buffer} square JPEG, at most SIDE px, or `buf` itself if it cannot be processed
 */
export const prepareThumb = (buf) => {
    try {
        if (!isJpeg(buf)) return buf;
        const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 64 });
        if (!img?.width || !img?.height) return buf;
        const base = Math.min(img.width, img.height);
        let side = Math.max(16, Math.min(SIDE, base));
        let out = encode(img, side);
        if (out.length > MAX_BYTES && side > 128) out = encode(img, (side = 128));
        return isJpeg(out) && out.length ? out : buf;
    } catch {
        return buf;
    }
};

/** [width, height] of a JPEG from its SOF marker, or null. */
export const jpegSize = (buf) => {
    try {
        if (!isJpeg(buf)) return null;
        let i = 2;
        while (i + 9 < buf.length) {
            if (buf[i] !== 0xff) { i++; continue; }
            const m = buf[i + 1];
            if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
            i += 2 + buf.readUInt16BE(i + 2);
        }
    } catch { /* ignore */ }
    return null;
};
