// .airich: owner-only demo of the AIRich builder. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeSock } from './helpers.js';

const { AIRich } = await import('baileys');
const airich = (await import('../commands/owner/airich.js')).default;
const { buildDemo } = await import('../commands/owner/airich.js');

test('AIRich resolves from the baileys package root', () => {
    assert.equal(typeof AIRich, 'function');
});

test('.airich is registered owner-only', () => {
    assert.equal(airich.name, 'airich');
    assert.equal(airich.permission, 'owner');
    assert.equal(airich.category, 'owner');
});

test('demo message builds with text, table, code and suggestions', () => {
    const msg = buildDemo(fakeSock()).build();
    assert.ok(msg && typeof msg === 'object');
});

test('.airich relays one message for an owner and refuses others', async () => {
    const relayed = [];
    const sock = fakeSock();
    sock.relayMessage = async (jid, m) => { relayed.push({ jid, m }); return {}; };
    await airich.execute(sock, { chat: 'c@g.us', raw: { key: {} } }, [], { access: { isOwner: true } });
    assert.equal(relayed.length, 1);
    assert.equal(relayed[0].jid, 'c@g.us');
    await airich.execute(sock, { chat: 'c@g.us', raw: { key: {} } }, [], { access: { isOwner: false } });
    assert.equal(relayed.length, 1);
});
