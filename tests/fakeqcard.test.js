// FakeQ info card: message type labels, card text, mention safety, ordering and payload safety.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SESSION_ENCRYPTION_KEY ||= crypto.randomBytes(32).toString('hex');
process.env.LOG_LEVEL = 'silent';
process.env.MONGODB_URI = '';

const card = await import('../systems/branding/fakeQuoteCard.js');
const fq = await import('../systems/branding/fakeQuote.js');
const { applySendGovernor } = await import('../systems/antiban/sendGovernor.js');

test('describeMessage covers the common message types', () => {
    const d = card.describeMessage;
    assert.equal(d({ conversation: 'hi' }), 'Text message');
    assert.equal(d({ extendedTextMessage: { text: 'hi' } }), 'Text message');
    assert.equal(d({ imageMessage: {} }), 'Image');
    assert.equal(d({ videoMessage: {} }), 'Video');
    assert.equal(d({ videoMessage: { gifPlayback: true } }), 'GIF');
    assert.equal(d({ audioMessage: { ptt: true } }), 'Voice note');
    assert.equal(d({ audioMessage: {} }), 'Audio');
    assert.equal(d({ stickerMessage: {} }), 'Sticker');
    assert.equal(d({ documentMessage: {} }), 'Document');
    assert.equal(d({ locationMessage: {} }), 'Location');
    assert.equal(d({ contactMessage: {} }), 'Contact');
    assert.equal(d({ pollCreationMessageV3: {} }), 'Poll');
    assert.equal(d({ viewOnceMessageV2: { message: { imageMessage: {} } } }), 'View once image');
    assert.equal(d({ somethingNew: {} }), 'Message');
    assert.equal(d(null), 'Message');
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const rawMsg = (over = {}) => ({
    key: { remoteJid: '212600000000@s.whatsapp.net', id: 'A1', fromMe: false },
    pushName: 'Sara @everyone\nX',
    message: { conversation: '.ping' },
    ...over
});

test('card is private/group aware, has no emoji and no @ inside the name', async () => {
    card._clearCache();
    const sock = { profilePictureUrl: async () => { throw new Error('not-authorized'); } };
    const c = await card.buildCard(sock, rawMsg());
    assert.ok(c.caption.startsWith('@Sara everyone X'));
    assert.match(c.caption, /Text message \| Private chat/);
    assert.doesNotMatch(c.caption, /\p{Extended_Pictographic}/u);
    const g = await card.buildCard(sock, rawMsg({ key: { remoteJid: '1@g.us', participant: '212611111111@s.whatsapp.net', id: 'B' }, message: { audioMessage: { ptt: true } } }));
    assert.match(g.caption, /Voice note \| Group chat/);
});

test('quoted message never carries mentions', () => {
    const q = card.cardQuotedMessage({ caption: '@Sara\nText message | Private chat', thumb: JPEG });
    assert.equal(JSON.stringify(q).includes('mentionedJid'), false);
    assert.equal(q.imageMessage, undefined);
    assert.equal(q.conversation, '@Sara\nText message | Private chat');
    assert.deepEqual(card.cardQuotedMessage({ caption: 'x', thumb: null }), { conversation: 'x' });
    assert.equal(card.cardQuotedMessage(null), null);
});

test('applyFakeQ uses the card, covers media replies, keeps edit/delete/react', () => {
    fq.setFakeQ(true);
    const c = { caption: '@A', thumb: JPEG };
    const out = fq.applyFakeQ({ text: 'x' }, 'x', c);
    assert.equal(out.contextInfo.participant, '0@s.whatsapp.net');
    assert.equal(out.contextInfo.quotedMessage.conversation, '@A');
    assert.equal(out.contextInfo.mentionedJid, undefined);
    const img = fq.applyFakeQ({ image: Buffer.from('x'), caption: 'c' }, 'c', c);
    assert.ok(img.contextInfo.quotedMessage);
    // the outgoing message's own mentions are left alone
    const m = fq.applyFakeQ({ text: '@1', mentions: ['1@s.whatsapp.net'] }, '@1', c);
    assert.deepEqual(m.mentions, ['1@s.whatsapp.net']);
    for (const p of [{ text: 'x', edit: { id: '1' } }, { delete: { id: '1' } }, { react: { text: 'a' } }]) {
        assert.equal(fq.applyFakeQ(p, 'x', c), p);
    }
    fq.setFakeQ(false);
});

test('send layer: card applied, quoted dropped, edit untouched, order kept', async () => {
    const sent = [];
    const sock = {
        sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); return {}; },
        profilePictureUrl: async () => { await new Promise((r) => setTimeout(r, 30)); throw new Error('none'); }
    };
    const governor = { run: (jid, content, fn) => fn() };
    applySendGovernor(sock, governor);
    const raw = rawMsg();

    fq.setFakeQ(false);
    await sock.sendMessage('j', { text: 'off' }, { quoted: raw });
    assert.equal(sent[0].options.quoted, raw);
    assert.equal(sent[0].content.contextInfo, undefined);

    fq.setFakeQ(true);
    const p1 = sock.sendMessage('j', { text: 'first' }, { quoted: raw });
    const p2 = sock.sendMessage('j', { text: 'second' });
    const p3 = sock.sendMessage('j', { text: 'Done', edit: { id: 'z' } }, { quoted: raw });
    await Promise.all([p1, p2, p3]);
    const [, a, b, c] = sent;
    assert.deepEqual([a.content.text, b.content.text, c.content.text], ['first', 'second', 'Done']);
    assert.equal(a.options.quoted, undefined);
    assert.equal(a.content.contextInfo.participant, '0@s.whatsapp.net');
    assert.match(JSON.stringify(a.content.contextInfo.quotedMessage), /@Sara/);
    assert.equal(c.content.contextInfo, undefined);
    assert.equal(c.options.quoted, raw);
    fq.setFakeQ(false);
});

// ---- automatic messages and relayed (menu / button / carousel / sound sticker) messages ----
const GROUP = '120363000000000000@g.us';

test('automatic notice: card is built from the mentioned user, never a raw number', async () => {
    card._clearCache();
    const sock = { profilePictureUrl: async () => { throw new Error('none'); } };
    const c = await card.buildAutoCard(sock, GROUP, { text: '@142421870510139 reached Stone III', mentions: ['142421870510139@lid'] });
    assert.match(c.caption, /^@User\nAutomatic notification \| Group chat/);
    assert.doesNotMatch(c.caption, /142421870510139/);
    assert.doesNotMatch(c.caption, /\p{Extended_Pictographic}/u);
    const neutral = await card.buildAutoCard(sock, GROUP, { text: 'hello' });
    assert.match(neutral.caption, /Automatic notification \| Group chat/);
    assert.equal(neutral.caption.includes('@'), false);
    const dm = await card.buildAutoCard(sock, '212600000000@s.whatsapp.net', { text: 'hi' });
    assert.match(dm.caption, /Private chat/);
});

test('send layer: automatic text gets the card, nothing leaks the notice text, mentions untouched', async () => {
    const sent = [];
    const sock = { sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); return {}; }, profilePictureUrl: async () => { throw new Error('none'); } };
    applySendGovernor(sock, { run: (jid, content, fn) => fn() });
    fq.setFakeQ(true);
    await sock.sendMessage(GROUP, { text: '@142421870510139 reached Stone III', mentions: ['142421870510139@lid'] });
    const ctx = sent[0].content.contextInfo;
    assert.equal(ctx.participant, '0@s.whatsapp.net');
    assert.doesNotMatch(JSON.stringify(ctx.quotedMessage), /142421870510139|reached/);
    assert.deepEqual(sent[0].content.mentions, ['142421870510139@lid']);
    assert.equal(ctx.mentionedJid, undefined);
    // newsletters and status are left alone
    await sock.sendMessage('123@newsletter', { text: 'post' });
    assert.equal(sent[1].content.contextInfo, undefined);
    await sock.sendMessage(GROUP, { react: { text: 'x', key: {} } });
    assert.equal(sent[2].content.contextInfo, undefined);
    fq.setFakeQ(false);
});

test('relay layer: buttons/menu/carousel/sound sticker get the card, other relays are untouched', async () => {
    const relayed = [];
    const sock = { sendMessage: async () => ({}), relayMessage: async (jid, msg, opts) => { relayed.push({ jid, msg, opts }); return 'id'; }, profilePictureUrl: async () => { throw new Error('none'); } };
    applySendGovernor(sock, { run: (jid, content, fn) => fn() });
    const buttons = () => ({ viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {} }, interactiveMessage: {
        body: { text: 'Tap a button' }, nativeFlowMessage: { buttons: [{ name: 'quick_reply', buttonParamsJson: '{"id":"a"}' }] },
        contextInfo: { stanzaId: 'REAL', participant: '212611111111@s.whatsapp.net', quotedMessage: { conversation: '.menu' }, isForwarded: true } } } } });

    // FakeQ off: exactly as before
    const off = buttons();
    await sock.relayMessage(GROUP, off, { messageId: 'M0' });
    assert.equal(relayed[0].msg.viewOnceMessage.message.interactiveMessage.contextInfo.stanzaId, 'REAL');

    fq.setFakeQ(true);
    await sock.relayMessage(GROUP, buttons(), { messageId: 'M1', additionalNodes: ['n'] });
    const i = relayed[1].msg.viewOnceMessage.message.interactiveMessage;
    assert.equal(i.contextInfo.participant, '0@s.whatsapp.net');
    assert.notEqual(i.contextInfo.stanzaId, 'REAL');
    assert.doesNotMatch(JSON.stringify(i.contextInfo.quotedMessage), /\.menu/);
    assert.equal(i.contextInfo.isForwarded, true);              // forward header kept
    assert.equal(i.nativeFlowMessage.buttons.length, 1);         // buttons untouched
    assert.equal(relayed[1].opts.messageId, 'M1');
    assert.deepEqual(relayed[1].opts.additionalNodes, ['n']);

    // automatic menu with no quote at all
    const auto = { interactiveMessage: { body: { text: 'x' }, nativeFlowMessage: { buttons: [] } } };
    await sock.relayMessage(GROUP, auto, {});
    assert.ok(relayed[2].msg.interactiveMessage.contextInfo.quotedMessage);

    // sound sticker that quotes a command
    const sticker = { stickerMessage: { url: 'u', contextInfo: { stanzaId: 'R', participant: '1@s.whatsapp.net', quotedMessage: { conversation: '.ss' } } } };
    await sock.relayMessage('212600000000@s.whatsapp.net', sticker, {});
    assert.equal(relayed[3].msg.stickerMessage.contextInfo.participant, '0@s.whatsapp.net');

    // must stay untouched: stamps, reactions, protocol edits/theme, keep-in-chat, plain placeholder
    const untouched = [
        { stickerMessage: { url: 'u' }, messageContextInfo: { messageAssociation: { associationType: 1 } } },
        { reactionMessage: { text: 'x' } },
        { protocolMessage: { type: 14, editedMessage: { extendedTextMessage: { text: 'e' } } } },
        { keepInChatMessage: { keepType: 1 } },
        { extendedTextMessage: { text: '', contextInfo: { isGroupStatus: true } } }
    ];
    for (const m of untouched) {
        const before = JSON.stringify(m);
        await sock.relayMessage(GROUP, m, {});
        assert.equal(JSON.stringify(m), before);
    }
    await sock.relayMessage('123@newsletter', buttons(), {});
    assert.equal(relayed.at(-1).msg.viewOnceMessage.message.interactiveMessage.contextInfo.stanzaId, 'REAL');
    fq.setFakeQ(false);
});
