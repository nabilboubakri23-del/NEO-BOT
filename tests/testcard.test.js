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

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

test('a hanging picture lookup never blocks the send past the budget', async () => {
    const sock = fakeSock();
    sock.profilePictureUrl = () => new Promise(() => {}); // never answers
    const t0 = Date.now();
    await card.execute(sock, msg({ senderNumber: '212600000001' }));
    assert.ok(Date.now() - t0 < 2500);
    assert.equal(sock.sent.length, 1);
    assert.equal(sock.sent[0].content.contextInfo.externalAdReply.thumbnail, undefined);
});

test('picture is used as thumbnail and cached per number', async () => {
    const sock = fakeSock();
    let lookups = 0;
    sock.profilePictureUrl = async () => { lookups += 1; return 'https://pps.example/p.jpg'; };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JPEG);
    try {
        await card.execute(sock, msg({ senderNumber: '212600000002' }));
        await card.execute(sock, msg({ senderNumber: '212600000002' }));
    } finally {
        globalThis.fetch = realFetch;
    }
    assert.equal(lookups, 1);
    assert.deepEqual(sock.sent[1].content.contextInfo.externalAdReply.thumbnail, JPEG);
});

test('hidden picture still sends, plain professional text', async () => {
    const sock = fakeSock();
    sock.profilePictureUrl = async () => { throw new Error('not-authorized'); };
    await card.execute(sock, msg({ senderNumber: '212600000003' }));
    const { text } = sock.sent[0].content;
    assert.match(text, /^\*NEO BOT\*\nServer status/);
    assert.doesNotMatch(text, /[─━✦]/);
    assert.equal(card.name, 'test');
});
