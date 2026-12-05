// .img: Pollinations image command. Offline: fetch is mocked.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LOG_LEVEL = 'silent';
const { fakeSock } = await import('./helpers.js');
const img = (await import('../commands/ai/img.js')).default;
const { generateImage, imageUrl } = await import('../commands/ai/img.js');
const { parseCommand } = await import('../core/commandParser.js');
const { CommandHandler } = await import('../core/commandHandler.js');

const imgRes = (bytes = [1, 2, 3]) => ({ ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => new Uint8Array(bytes).buffer });
const busy = () => ({ ok: false, status: 503, headers: { get: () => 'application/json' }, arrayBuffer: async () => new ArrayBuffer(0) });
const noWait = async () => {};

test('.img registers as a public AI command with aliases', async () => {
    const registry = new CommandHandler();
    const loaded = await registry.load();
    assert.deepEqual(loaded.failures, []);
    assert.deepEqual(CommandHandler.validate(img), []);
    assert.equal(img.category, 'ai');
    assert.equal(img.permission, 'public');
    assert.equal(registry.get('aiimg').name, 'img');
    assert.equal(registry.get('img').name, 'img');
});

test('imageUrl encodes the prompt', () => {
    assert.match(imageUrl('a b&c', 1), /prompt\/a%20b%26c\?width=1024&height=1024&nologo=true&seed=1$/);
});

test('generateImage returns the bytes', async () => {
    const buf = await generateImage('cat', { fetchImpl: async () => imgRes([9, 8]), sleep: noWait });
    assert.deepEqual([...buf], [9, 8]);
});

test('generateImage retries a busy answer then succeeds', async () => {
    let calls = 0;
    const buf = await generateImage('cat', { fetchImpl: async () => (++calls < 3 ? busy() : imgRes()), sleep: noWait });
    assert.equal(calls, 3);
    assert.equal(buf.length, 3);
});

test('generateImage gives a friendly error after repeated failure or a network error', async () => {
    await assert.rejects(generateImage('cat', { fetchImpl: async () => busy(), sleep: noWait }), (e) => e.expose === true);
    await assert.rejects(generateImage('cat', { fetchImpl: async () => { throw new Error('timeout'); }, sleep: noWait }), (e) => e.expose === true);
});

test('empty prompt shows usage', async () => {
    const m = { chat: 'g@g.us', senderNumber: '212600000001', id: '1', reply: async () => {} };
    const parsed = parseCommand('.img', '.');
    await assert.rejects(img.execute(fakeSock(), m, parsed.args, parsed), (e) => e.code === 'USAGE_ERROR');
});

test('execute sends the image as a buffer with a caption', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => imgRes([5, 5]);
    try {
        const sock = fakeSock();
        const sent = [];
        sock.sendMessage = async (...a) => { sent.push(a); };
        const replies = [];
        const m = { chat: 'g@g.us', senderNumber: '212600000002', id: '2', raw: { k: 1 }, reply: async (t) => replies.push(t) };
        const parsed = parseCommand('.img a red apple', '.');
        await img.execute(sock, m, parsed.args, parsed);
        assert.equal(replies.length, 1);
        assert.equal(sent.length, 1);
        assert.ok(Buffer.isBuffer(sent[0][1].image));
        assert.match(sent[0][1].caption, /a red apple/);
        assert.deepEqual(sent[0][2], { quoted: m.raw });
    } finally {
        globalThis.fetch = realFetch;
    }
});
