import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeSock, OWNER } from './helpers.js';

const { default: card, buildCardQuote } = await import('../commands/system/test.js');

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

test('test card sends at once and never looks up the profile picture', async () => {
    const sock = fakeSock();
    let looked = 0;
    sock.profilePictureUrl = async () => { looked += 1; return new Promise(() => {}); }; // would hang forever
    await card.execute(sock, msg());
    assert.equal(looked, 0);
    assert.equal(sock.sent.length, 1);
    assert.equal(card.name, 'test');
});
