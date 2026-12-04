import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import jpeg from 'jpeg-js';
import { prepareThumb, jpegSize } from '../systems/branding/thumbPrep.js';
import { cardQuotedMessage } from '../systems/branding/fakeQuoteCard.js';

const makeJpeg = (w, h) => {
    const data = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            data[i] = (x * 255) / w;
            data[i + 1] = (y * 255) / h;
            data[i + 2] = ((x >> 3) + (y >> 3)) % 2 ? 220 : 40;
            data[i + 3] = 255;
        }
    }
    return Buffer.from(jpeg.encode({ data, width: w, height: h }, 90).data);
};

test('large rectangular source becomes a small square JPEG under the size cap', () => {
    const out = prepareThumb(makeJpeg(640, 800));
    assert.equal(out[0], 0xff);
    assert.equal(out[1], 0xd8);
    const [w, h] = jpegSize(out);
    assert.equal(w, h);
    assert.ok(w >= 128 && w <= 256, `side ${w}`);
    assert.ok(out.length <= 18 * 1024, `bytes ${out.length}`);
});

test('small source is never enlarged', () => {
    const [w, h] = jpegSize(prepareThumb(makeJpeg(96, 96)));
    assert.deepEqual([w, h], [96, 96]);
});

test('bundled default thumbnails process fine', () => {
    const src = fs.readFileSync(new URL('../assets/thumbs/thumb1.jpg', import.meta.url));
    const out = prepareThumb(src);
    assert.ok(jpegSize(out));
    assert.ok(out.length < 30 * 1024);
});

test('failure falls back to the original buffer', () => {
    const junk = Buffer.from('nope');
    assert.equal(prepareThumb(junk), junk);
    const bad = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('garbage')]);
    assert.equal(prepareThumb(bad), bad);
    assert.equal(prepareThumb(null), null);
});

test('card proto is plain text, never a picture', () => {
    const t = prepareThumb(makeJpeg(640, 640));
    assert.deepEqual(cardQuotedMessage({ caption: 'x', thumb: t }), { conversation: 'x' });
});
    assert.equal(q.imageMessage.mimetype, 'image/jpeg');
    assert.equal(q.imageMessage.width, jpegSize(t)[0]);
    assert.equal(q.imageMessage.height, jpegSize(t)[1]);
});
