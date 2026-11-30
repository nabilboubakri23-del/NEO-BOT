// .rvo: reveal view-once media. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeSock, msg } from './helpers.js';

const { rvo, buildPayload } = await import('../commands/media/rvo.js');
const { atLeast } = await import('../systems/permissions/ranks.js');

test('.rvo needs VIP and above', () => {
    assert.equal(rvo.permission, 'vip');
    assert.ok(atLeast('moderator', rvo.permission));
    assert.ok(!atLeast('premium', rvo.permission));
    assert.ok(!atLeast('user', rvo.permission));
});

test('.rvo asks for a reply, and refuses non view-once media', async () => {
    const sock = fakeSock();
    await assert.rejects(rvo.execute(sock, msg(sock, '.rvo')), /Reply to a view-once/);
    const quoted = { key: { id: 'q' }, message: { imageMessage: { mimetype: 'image/jpeg' } } };
    await assert.rejects(rvo.execute(sock, msg(sock, '.rvo', { quoted })), /not view-once/);
    const text = { key: { id: 'q' }, message: { conversation: 'hi' } };
    await assert.rejects(rvo.execute(sock, msg(sock, '.rvo', { quoted: text })), /photo, video or voice/);
    assert.equal(sock.sent.length, 0);
});

test('buildPayload covers image, video and voice note', () => {
    const b = Buffer.from('x');
    assert.deepEqual(Object.keys(buildPayload({ kind: 'image', mimetype: 'image/png' }, b)), ['image', 'mimetype']);
    assert.ok(buildPayload({ kind: 'video', mimetype: '' }, b).video);
    const voice = buildPayload({ kind: 'audio', mimetype: 'audio/ogg; codecs=opus', ptt: true }, b);
    assert.equal(voice.ptt, true);
    assert.ok(voice.audio);
});
