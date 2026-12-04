// FakeQ: the toggle in the command and the send layer must share one state, even though the
// command loader imports command files again with a version query on every reload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SESSION_ENCRYPTION_KEY ||= crypto.randomBytes(32).toString('hex');
process.env.LOG_LEVEL = 'silent';
process.env.MONGODB_URI = '';

const shared = await import('../systems/branding/fakeQuote.js');
const reloaded = await import('../commands/owner/fakeq.js?v=reload-1');

test('toggling from a reloaded command copy reaches the send layer', () => {
    shared.setFakeQ(false);
    const before = shared.applyFakeQ({ text: 'hi' }, 'hi');
    assert.equal(before.contextInfo, undefined);

    reloaded.setFakeQ(true);
    const out = shared.applyFakeQ({ text: 'hi' }, 'hi');
    assert.equal(out.contextInfo.participant, '0@s.whatsapp.net');
    assert.ok(out.contextInfo.stanzaId);
    assert.equal(out.contextInfo.quotedMessage.conversation, 'hi');
    shared.setFakeQ(false);
});

test('edit, delete and react payloads are never touched', () => {
    shared.setFakeQ(true);
    for (const p of [{ text: 'x', edit: { id: '1' } }, { delete: { id: '1' } }, { react: { text: '👍' } }]) {
        assert.equal(shared.applyFakeQ(p, 'x'), p);
    }
    shared.setFakeQ(false);
});
