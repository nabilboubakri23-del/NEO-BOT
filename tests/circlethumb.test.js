import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import jpeg from 'jpeg-js';
import { circularThumb } from '../systems/branding/circleThumb.js';
import { cardQuotedMessage } from '../systems/branding/fakeQuoteCard.js';

const src = fs.readFileSync(new URL('../assets/thumbs/thumb1.jpg', import.meta.url));
const px = (img, x, y) => [...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];

test('JPEG output: corners take the fill colour, centre keeps the picture', () => {
    const out = circularThumb(src, { corner: '#808080' });
    assert.equal(out[0], 0xff);
    assert.equal(out[1], 0xd8);
    assert.ok(out.length < 30 * 1024);
    const img = jpeg.decode(out, { formatAsRGBA: true });
    assert.equal(img.width, img.height);
    for (const v of px(img, 0, 0)) assert.ok(Math.abs(v - 128) < 12);
    for (const v of px(img, img.width - 1, img.height - 1)) assert.ok(Math.abs(v - 128) < 12);
});

test('PNG option: transparent corners, opaque centre', async () => {
    const { PNG } = await import('pngjs');
    const out = circularThumb(src, { png: true });
    const p = PNG.sync.read(out);
    assert.equal(p.data[3], 0);
    const c = ((p.height >> 1) * p.width + (p.width >> 1)) * 4 + 3;
    assert.equal(p.data[c], 255);
});

test('failure falls back to the original buffer', () => {
    const junk = Buffer.from('nope');
    assert.equal(circularThumb(junk), junk);
    const bad = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('garbage')]);
    assert.equal(circularThumb(bad), bad);
    assert.equal(circularThumb(null), null);
});

test('card proto mimetype follows the thumbnail', () => {
    const q = cardQuotedMessage({ caption: 'x', thumb: circularThumb(src) });
    assert.equal(q.imageMessage.mimetype, 'image/jpeg');
    const qp = cardQuotedMessage({ caption: 'x', thumb: circularThumb(src, { png: true }) });
    assert.equal(qp.imageMessage.mimetype, 'image/png');
});
