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

// ---- extra AIRich blocks ----
const rb = await import('../systems/ai/richBlocks.js');
const { resolveExtras } = await import('../commands/ai/meta.js');

const sectionTypes = (msg) => {
    const data = msg.botForwardedMessage.message.richResponseMessage.unifiedResponse.data;
    const sections = JSON.parse(Buffer.from(data, 'base64').toString()).sections;
    return sections.flatMap((s) => [].concat(s.view_model.primitives || s.view_model.primitive).map((p) => p.__typename));
};

test('all AIRich blocks build into one message in Meta AI order', () => {
    const extras = {
        tip: 'Drink water',
        formulas: [{ expr: 'E=mc^2', url: 'https://latex.example/e.png', width: 100, height: 40 }],
        images: ['https://img.example/a.png'],
        videos: ['https://img.example/v.mp4'],
        reels: [{ videoUrl: 'https://r.example/1', username: 'u', title: 't', thumbnailUrl: '', profileIconUrl: '' }],
        posts: [{ url: 'https://p.example/1', title: 't' }],
        products: [{ url: 'https://s.example/1', title: 'Shoe', price: '10' }],
        sources: [{ url: 'https://w.example/a', title: 'A', subtitle: 'W', favicon: '' }]
    };
    const msg = buildMetaReply(fakeSock(), { text: 'hi', code: { code: 'x=1', language: 'javascript' }, table: [['A'], ['b']], suggestions: ['more'] }, extras).build();
    const types = sectionTypes(msg);
    for (const t of ['GenAIMarkdownTextUXPrimitive', 'GenAIImaginePrimitive', 'GenAIReelPrimitive', 'GenAIPostPrimitive', 'GenAIProductItemCardPrimitive', 'GenATableUXPrimitive', 'GenAICodeUXPrimitive', 'GenAIMetadataTextPrimitive', 'GenAISearchResultPrimitive', 'GenAIFollowUpSuggestionPillPrimitive']) {
        assert.ok(types.includes(t), `missing ${t}`);
    }
    assert.equal(types.at(-1), 'GenAIFollowUpSuggestionPillPrimitive');
    assert.ok(types.indexOf('GenAICodeUXPrimitive') < types.indexOf('GenAISearchResultPrimitive'));
});

test('cleanBlocks keeps only URLs the user sent and never invents numbers', () => {
    const userUrls = rb.extractUserUrls('look https://shop.example/p/1, and https://cdn.example/a.jpg.');
    assert.deepEqual([...userUrls], ['https://shop.example/p/1', 'https://cdn.example/a.jpg']);
    const out = rb.cleanBlocks({
        products: [{ url: 'https://shop.example/p/1', title: 'Shoe', price: '10$', image: 'https://cdn.example/a.jpg' }, { url: 'https://invented.example/x', title: 'Fake' }],
        reels: [{ url: 'https://made-up.example/reel' }],
        images: ['https://cdn.example/a.jpg', 'https://evil.example/b.png'],
        sources: [{ url: 'https://evil.example', title: 'x' }],
        posts: [{ url: 'https://shop.example/p/1', thumbnail: 'https://evil.example/t.jpg', likes_count: 99999 }],
        wiki: { query: 'Morocco', lang: 'EN; drop' }
    }, { userUrls });
    assert.equal(out.products.length, 1);
    assert.equal(out.products[0].image, 'https://cdn.example/a.jpg');
    assert.deepEqual(out.reels, []);
    assert.deepEqual(out.images, ['https://cdn.example/a.jpg']);
    assert.deepEqual(out.sources, []);
    assert.equal(out.posts[0].thumbnail, '');
    assert.equal(out.posts[0].likes_count, undefined);
    assert.deepEqual(out.wiki, { query: 'Morocco', lang: 'en' });
    assert.deepEqual(rb.cleanBlocks(null).formulas, []);
});

test('pngSize reads PNG dimensions and rejects junk', () => {
    const b = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(b);
    b.writeUInt32BE(120, 16);
    b.writeUInt32BE(40, 20);
    assert.deepEqual(rb.pngSize(b), { width: 120, height: 40 });
    assert.equal(rb.pngSize(Buffer.from('nope')), null);
});

test('resolveExtras adds real Wikipedia sources/picture and rendered formulas, and drops failures', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    const png = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(png);
    png.writeUInt32BE(100, 16);
    png.writeUInt32BE(30, 20);
    globalThis.fetch = async (url) => {
        if (String(url).includes('wikipedia.org')) {
            return { ok: true, json: async () => ({ query: { pages: { 1: { index: 1, title: 'Morocco', fullurl: 'https://en.wikipedia.org/wiki/Morocco', thumbnail: { source: 'https://upload.wikimedia.org/x/Flag.png' } } } } }) };
        }
        if (String(url).includes('codecogs')) {
            return { ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) };
        }
        throw new Error('network down');
    };
    const answer = { text: 'x', suggestions: [], proposals: { tip: 'tip!', latex: ['a^2+b^2=c^2'], wiki: { query: 'Morocco', lang: 'en' } } };
    const extras = await resolveExtras(answer, new Set());
    assert.equal(extras.tip, 'tip!');
    assert.equal(extras.sources[0].url, 'https://en.wikipedia.org/wiki/Morocco');
    assert.deepEqual(extras.images, ['https://upload.wikimedia.org/x/Flag.png']);
    assert.equal(extras.formulas.length, 1);
    assert.deepEqual([extras.formulas[0].width, extras.formulas[0].height], [100, 30]);
    // lookups failing: only the tip survives, nothing throws
    globalThis.fetch = async () => { throw new Error('down'); };
    const degraded = await resolveExtras(answer, new Set());
    assert.equal(degraded.tip, 'tip!');
    assert.deepEqual([degraded.sources, degraded.formulas, degraded.images], [[], [], []]);
    assert.equal(await resolveExtras({ text: 'x', suggestions: [], proposals: {} }, new Set()), null);
});

test('.meta sends the extra blocks, and retries with core blocks if WhatsApp refuses them', async (t) => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    globalThis.fetch = async () => response('{"text":"Nice.","tip":"Be kind","suggestions":["more"]}');
    const sock = fakeSock();
    await run(meta, conversation('212600123480'), 'hello', sock);
    assert.ok(sectionTypes(sock.sent.find((m) => m.relay).relay).includes('GenAIMetadataTextPrimitive'));

    let calls = 0;
    const sock2 = fakeSock();
    sock2.relayMessage = async (jid, msg) => { calls++; if (calls === 1) throw new Error('rejected'); sock2.sent.push({ jid, relay: msg }); return 'id'; };
    const c = conversation('212600123481');
    await run(meta, c, 'hello', sock2);
    assert.equal(calls, 2);
    assert.equal(c.replies.length, 0);
    assert.ok(!sectionTypes(sock2.sent[0].relay).includes('GenAIMetadataTextPrimitive'));
});
