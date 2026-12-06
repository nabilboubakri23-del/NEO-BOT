import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeSock, OWNER } from './helpers.js';

const { default: card, buildCardQuote } = await import('../commands/system/card.js');

const msg = (over = {}) => ({ chat: '120363000000000000@g.us', senderNumber: OWNER, reply: async () => {}, ...over });

test('card quote is a verified contact with the invoker as waid', () => {
    const q = buildCardQuote('c@g.us', OWNER, 'NEO BOT');
    assert.equal(q.key.participant, '0@s.whatsapp.net');
    assert.equal(q.message.contactMessage.verified, true);
    assert.match(q.message.contactMessage.vcard, new RegExp(`waid=${OWNER}:`));
});

test('card falls back to waid 0 when the number is unknown', () => {
    const q = buildCardQuote('c@g.us', '', 'NEO BOT');
    assert.match(q.message.contactMessage.vcard, /waid=0:/);
});

test('card sends with the picture when available', async () => {
    const sock = fakeSock();
    sock.profilePictureUrl = async () => 'https://pps.whatsapp.net/x.jpg';
    await card.execute(sock, msg());
    assert.equal(sock.sent.length, 1);
    assert.equal(sock.sent[0].content.contextInfo.externalAdReply.thumbnailUrl, 'https://pps.whatsapp.net/x.jpg');
});

test('card still sends when the profile picture is hidden', async () => {
    const sock = fakeSock();
    sock.profilePictureUrl = async () => { throw new Error('not-authorized'); };
    await card.execute(sock, msg());
    assert.equal(sock.sent.length, 1);
    assert.equal(sock.sent[0].content.contextInfo.externalAdReply.thumbnailUrl, undefined);
});
