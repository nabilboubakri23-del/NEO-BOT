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
    assert.equal(q.imageMessage.jpegThumbnail, JPEG);
    assert.deepEqual(card.cardQuotedMessage({ caption: 'x', thumb: null }), { conversation: 'x' });
    assert.equal(card.cardQuotedMessage(null), null);
});

test('applyFakeQ uses the card, covers media replies, keeps edit/delete/react', () => {
    fq.setFakeQ(true);
    const c = { caption: '@A', thumb: JPEG };
    const out = fq.applyFakeQ({ text: 'x' }, 'x', c);
    assert.equal(out.contextInfo.participant, '0@s.whatsapp.net');
    assert.ok(out.contextInfo.quotedMessage.imageMessage);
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
