// .meta: Meta-AI-style rich replies. Offline: the AI provider is mocked, AIRich only builds.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.AI_PROVIDER = 'groq';
process.env.GROQ_API_KEY = 'test-only-not-a-real-key';
delete process.env.AI_API_KEY;
delete process.env.AI_BASE_URL;
delete process.env.AI_MODEL;
process.env.LOG_LEVEL = 'silent';

const { fakeSock } = await import('./helpers.js');
const meta = (await import('../commands/ai/meta.js')).default;
const { parseRichAnswer, buildMetaReply, needsDeepThought, clearSuggestions } = await import('../commands/ai/meta.js');
const { parseCommand } = await import('../core/commandParser.js');
const { CommandHandler } = await import('../core/commandHandler.js');

const response = (content = '{"text":"salam","suggestions":["more"]}') => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });

let id = 0;
const conversation = (user = '212600123456', chat = 'test-group@g.us') => {
    const replies = [];
    return { replies, message: { chat, senderNumber: user, id: String(++id), reply: async (text) => { replies.push(text); } } };
};
const run = (command, c, text, sock = {}, extra = {}) => {
    const parsed = parseCommand(`.${command.name} ${text}`, '.');
    return command.execute(sock, { ...c.message, ...extra }, parsed.args, parsed);
};

test('.meta is registered as a public AI command and aliases resolve', async () => {
    const registry = new CommandHandler();
    const loaded = await registry.load();
    assert.deepEqual(loaded.failures, []);
    assert.deepEqual(CommandHandler.validate(meta), []);
    assert.equal(meta.category, 'ai');
    assert.equal(meta.permission, 'public');
    assert.equal(registry.get('meta').name, 'meta');
    assert.equal(registry.get('ميتا').name, 'meta');
});

test('Meta persona replaces the default system line and simple questions think fast', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    let payload;
    globalThis.fetch = async (_url, init) => { payload = JSON.parse(init.body); return response(); };
    await run(meta, conversation('212600123470'), 'salam');
    assert.match(payload.messages[0].content, /Meta AI, the official AI assistant built into WhatsApp/);
    assert.doesNotMatch(payload.messages[0].content, /a helpful WhatsApp assistant/);
    assert.equal(payload.reasoning_effort, 'low');
    assert.equal(payload.max_completion_tokens, 2048);
});

test('code and demanding questions take the deeper reasoning pass', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    const payloads = [];
    globalThis.fetch = async (_url, init) => { payloads.push(JSON.parse(init.body)); return response(); };
    assert.equal(needsDeepThought('write a javascript function that sorts an array'), true);
    assert.equal(needsDeepThought('شنو هو هاد الخطأ error فالكود'), true);
    assert.equal(needsDeepThought('salam'), false);
    assert.equal(needsDeepThought('x'.repeat(450)), true);
    await run(meta, conversation('212600123471'), 'write a javascript function that sorts an array');
    assert.equal(payloads.at(-1).reasoning_effort, 'high');
    assert.equal(payloads.at(-1).max_completion_tokens, 4096);
});

test('rich answer is relayed as one AIRich message with text, code and suggestions', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    globalThis.fetch = async () => response('{"text":"Here is the sort.","code":{"language":"javascript","code":"a.sort()"},"table":[["Algo","Big-O"],["quick","n log n"]],"suggestions":["explain it","make it faster"]}');
    const sock = fakeSock();
    const c = conversation('212600123472');
    await run(meta, c, 'sort code', sock);
    const relayed = sock.sent.filter((m) => m.relay);
    assert.equal(relayed.length, 1);
    assert.equal(relayed[0].jid, 'test-group@g.us');
    assert.equal(c.replies.length, 0);
});

test('when WhatsApp refuses the rich message it falls back to a plain reply', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    globalThis.fetch = async () => response('{"text":"Plain answer.","code":{"language":"javascript","code":"x=1"},"suggestions":[]}');
    const sock = fakeSock();
    sock.relayMessage = async () => { throw new Error('rich message rejected'); };
    const c = conversation('212600123473');
    await run(meta, c, 'hello', sock);
    assert.equal(c.replies.length, 1);
    assert.match(c.replies[0], /Plain answer\./);
    assert.match(c.replies[0], /x=1/);
});

test('parseRichAnswer: clean JSON, fenced JSON, coercion and garbage fallback', () => {
    assert.deepEqual(parseRichAnswer('garbage'), { text: 'garbage', code: null, table: null, suggestions: [] });
    assert.deepEqual(parseRichAnswer('{"nope":1}').text, '{"nope":1}');
    const fenced = parseRichAnswer('```json\n{"text":"hi","suggestions":["a", 7, "b", "c", "d"]}\n```');
    assert.equal(fenced.text, 'hi');
    assert.deepEqual(fenced.suggestions, ['a', 'b', 'c']);
    const coerced = parseRichAnswer('{"text":"t","code":{"code":"y=2"},"table":[["H",1],["a",null]]}');
    assert.equal(coerced.code.language, 'javascript');
    assert.deepEqual(coerced.table, [['H', '1'], ['a', '']]);
});

test('buildMetaReply builds a message object', () => {
    const msg = buildMetaReply(fakeSock(), { text: 'hi', code: { code: 'x=1', language: 'javascript' }, table: [['A'], ['b']], suggestions: ['more'] }).build();
    assert.ok(msg && typeof msg === 'object');
});

test('.meta keeps per-person history and reset forgets it', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    const requests = [];
    globalThis.fetch = async (_url, init) => { requests.push(JSON.parse(init.body)); return response(); };
    const sock = fakeSock();
    const c = conversation('212600123474');
    await run(meta, c, 'first', sock);
    await run(meta, c, 'second', sock);
    assert.equal(requests.at(-1).messages.length, 4);
    await run(meta, c, 'reset', sock);
    await run(meta, c, 'after reset', sock);
    assert.equal(requests.at(-1).messages.length, 2);
});

test('a tapped suggestion runs .meta with that question and consumes the message', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; clearSuggestions(); });
    const { default: events } = await import('../core/events.js');
    const requests = [];
    globalThis.fetch = async (_url, init) => { requests.push(JSON.parse(init.body)); return response(requests.length === 1 ? '{"text":"answer","suggestions":["Tell me more","Explain recursion"]}' : '{"text":"second","suggestions":["Something new"]}'); };
    const sock = fakeSock();
    const c = conversation('212600123475');
    await run(meta, c, 'hello', sock);
    assert.equal(requests.length, 1);
    // Tapping the pill sends its text as a plain message: it becomes a .meta run.
    const tap = { ...c.message, id: 'tap-1', text: 'Tell me more', fromMe: false };
    assert.equal(await events.barrier('message', { sock, message: tap }), false);
    for (let i = 0; i < 50 && sock.sent.filter((m) => m.relay).length < 2; i++) await new Promise((r) => setImmediate(r));
    assert.equal(requests.length, 2);
    assert.equal(requests.at(-1).messages.at(-1).content, 'Tell me more');
    const relayed = sock.sent.filter((m) => m.relay);
    assert.equal(relayed.length, 2);
    // Consumed: the same text again is just a plain message.
    assert.equal(await events.barrier('message', { sock, message: { ...tap, id: 'tap-2' } }), true);
});

test('plain text, commands and unknown suggestions pass through untouched', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; clearSuggestions(); });
    const { default: events } = await import('../core/events.js');
    globalThis.fetch = async (_url, init) => response('{"text":"answer","suggestions":["More details"]}');
    const sock = fakeSock();
    const c = conversation('212600123476');
    await run(meta, c, 'hello', sock);
    assert.equal(await events.barrier('message', { sock, message: { ...c.message, id: 'x1', text: 'something else' } }), true);
    assert.equal(await events.barrier('message', { sock, message: { ...c.message, id: 'x2', text: '.ping' } }), true);
    assert.equal(await events.barrier('message', { sock, message: { ...c.message, id: 'x3', text: 'More details', selectionId: 'meta:1' } }), true);
    // Matching is whitespace- and case-insensitive.
    assert.equal(await events.barrier('message', { sock, message: { ...c.message, id: 'x4', text: '  more   details ' } }), false);
});

test('suggestions are not stored when the rich message fails to send', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; clearSuggestions(); });
    const { default: events } = await import('../core/events.js');
    globalThis.fetch = async () => response('{"text":"answer","suggestions":["More"]}');
    const sock = fakeSock();
    sock.relayMessage = async () => { throw new Error('rejected'); };
    const c = conversation('212600123477');
    await run(meta, c, 'hello', sock);
    assert.equal(c.replies.length, 1); // plain fallback replied
    assert.equal(await events.barrier('message', { sock, message: { ...c.message, id: 'y1', text: 'More' } }), true);
});
