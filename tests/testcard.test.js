import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeSock, OWNER } from './helpers.js';

const { default: card } = await import('../commands/system/test.js');
const { applyFakeQRelay, isFakeQEnabled } = await import('../systems/branding/fakeQuote.js');

const msg = () => ({ chat: '120363000000000000@g.us', senderNumber: OWNER, reply: async () => {}, key: { id: 'A', remoteJid: '120363000000000000@g.us' } });

test('.test sends the native-flow message with NEO BOT info and no SAAD text', async () => {
    const calls = [];
    const sock = fakeSock();
    sock.relayMessage = async (jid, m, opts) => { calls.push({ jid, m, opts }); return 'id'; };
    await card.execute(sock, msg());
    assert.equal(calls.length, 1);
    const im = calls[0].m.interactiveMessage;
    assert.ok(im.nativeFlowMessage.buttons.length === 1);
    const text = JSON.stringify(im.header) + im.body.text + im.footer.text;
    assert.doesNotMatch(text, /SAAD|𝐒𝐀𝐀𝐃/);
    assert.match(im.body.text, /SERVER STATUS/);
    assert.match(im.body.text, /Version:/);
});

test('.test asks for the fake quote even when .fakeq is off', async () => {
    const calls = [];
    const sock = fakeSock();
    sock.relayMessage = async (jid, m, opts) => { calls.push(opts); return 'id'; };
    await card.execute(sock, msg());
    assert.equal(calls[0].forceFakeQ, true);
});

test('.test finishes after the status card without waiting for the optional reaction', async () => {
    const sock = fakeSock();
    sock.relayMessage = async () => 'id';
    let releaseReaction;
    sock.sendMessage = () => new Promise((resolve) => { releaseReaction = resolve; });

    const finished = await Promise.race([
        card.execute(sock, msg()).then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 50))
    ]);
    releaseReaction?.({});
    assert.equal(finished, true);
});

test('applyFakeQRelay applies when forced, and not when off and not forced', () => {
    assert.equal(isFakeQEnabled(), false);
    const make = () => ({ interactiveMessage: { body: { text: 'x' }, contextInfo: { mentionedJid: [] } } });
    const plain = applyFakeQRelay(make(), { caption: 'NEO BOT', thumb: null });
    assert.equal(plain.interactiveMessage.contextInfo.quotedMessage, undefined);
    const forced = applyFakeQRelay(make(), { caption: 'NEO BOT', thumb: null }, { force: true });
    assert.ok(forced.interactiveMessage.contextInfo.quotedMessage);
    assert.ok(forced.interactiveMessage.contextInfo.stanzaId);
});
