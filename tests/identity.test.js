import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveIdentity, resolveMessageTarget } from '../systems/identity/identityResolver.js';
import { targetJid } from '../utils/targets.js';

const PN = '212612345678@s.whatsapp.net';
const LID = '987654321012345@lid';

test('a LID without a known mapping stays a LID and never becomes a phone number', async () => {
    const identity = await resolveIdentity({ signalRepository: { lidMapping: { getPNForLID: async () => null } } }, LID);
    assert.equal(identity.jid, LID);
    assert.equal(identity.lid, '987654321012345');
    assert.equal(identity.phone, null);
    assert.equal(identity.number, '');
    assert.equal(identity.isResolved, true);
    assert.equal(targetJid(identity), LID);
});

test('a LID resolves to PN when Baileys has the mapping', async () => {
    const sock = { signalRepository: { lidMapping: { getPNForLID: async (jid) => jid === LID ? PN : null } } };
    const identity = await resolveIdentity(sock, LID);
    assert.equal(identity.number, '212612345678');
    assert.equal(identity.phone, '212612345678');
    assert.equal(identity.lid, '987654321012345');
    assert.equal(identity.jid, PN);
});

test('a PN resolves to its LID using Baileys reverse mapping', async () => {
    const sock = { signalRepository: { lidMapping: { getLIDForPN: async () => LID } } };
    const identity = await resolveIdentity(sock, PN);
    assert.equal(identity.jid, PN);
    assert.equal(identity.lidJid, LID);
    assert.equal(identity.lid, '987654321012345');
});

test('a PN resolves through getLIDsForPNs when the singular API is absent', async () => {
    const sock = { signalRepository: { lidMapping: { getLIDsForPNs: async (jids) => ({ [jids[0]]: LID }) } } };
    const identity = await resolveIdentity(sock, PN);
    assert.equal(identity.lidJid, LID);
});

test('username is included only when the contact record explicitly exposes it', async () => {
    const identity = await resolveIdentity({ store: { contacts: { [PN]: { username: 'montion' } } } }, PN);
    assert.equal(identity.username, 'montion');
});

test('username target resolves only from a known matching contact', async () => {
    const sock = { store: { contacts: { [LID]: { username: 'montion' } } } };
    const target = await resolveMessageTarget(sock, { mentions: [], quoted: { sender: '111111111111111@lid' } }, '@montion');
    assert.equal(target.lidJid, LID);
    assert.equal(target.username, 'montion');
    assert.equal(await resolveMessageTarget({}, { mentions: [], quoted: { sender: LID } }, '@notknown'), null);
});

test('typed legacy numeric LID data is not interpreted as a phone number', async () => {
    const identity = await resolveIdentity({}, { lid: '987654321012345' });
    assert.equal(identity.number, '');
    assert.equal(identity.jid, LID);
});

test('target resolver chooses mention, explicit PN, then reply and returns a unified record', async () => {
    const sock = { signalRepository: { lidMapping: { getPNForLID: async () => PN } } };
    const mentioned = await resolveMessageTarget(sock, { mentions: [LID], quoted: { sender: '111111111111111@lid' } });
    assert.equal(mentioned.number, '212612345678');
    assert.equal(mentioned.lidJid, LID);
    assert.equal(mentioned.mention, '@212612345678');

    const explicit = await resolveMessageTarget(sock, { mentions: [], quoted: { sender: '111111111111111@lid' } }, '212612345678');
    assert.equal(explicit.jid, PN);
    assert.equal(explicit.lid, '');

    const replied = await resolveMessageTarget(sock, { mentions: [], quoted: { sender: LID } });
    assert.equal(replied.number, '212612345678');
    assert.equal(replied.lid, '987654321012345');
});
