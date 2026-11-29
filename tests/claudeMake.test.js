import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.RUNNER_SECRET = 'test-secret';
process.env.RUNNER_URL = 'http://runner.test';
process.env.RUNNER_POLL_MS = '5';
const { fakeSock, msg, OWNER } = await import('./helpers.js');

const calls = [];
let last = null;
globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body && JSON.parse(opts.body) });
    const path = new URL(url).pathname;
    if (path === '/artifact') {
        return new Response('<h1>hi</h1>', { status: 200, headers: { 'content-type': 'text/html', 'x-filename': encodeURIComponent('calc.html') } });
    }
    const body = path === '/run' ? { status: 'Started', mode: 'make', delivery: JSON.parse(opts.body).delivery, model: 'claude-haiku-5.5' }
        : path === '/status' ? { busy: false, last_result: last }
        : { status: 'ok' };
    return new Response(JSON.stringify(body), { status: 200 });
};

const { parseMake } = await import('../systems/claude/makeDelivery.js');
const { default: claude } = await import('../commands/owner/claude.js');
const ctxOf = (text) => ({ argsText: text, body: '', args: text.split(/\s+/).filter(Boolean) });
const run = async (text) => {
    const sock = fakeSock();
    const message = msg(sock, `.claude ${text}`, { number: OWNER });
    const ctx = ctxOf(text);
    await claude.execute(sock, message, ctx.args, ctx);
    await new Promise((r) => setTimeout(r, 60));
    return sock;
};

test('parseMake reads the delivery word (English or Arabic)', () => {
    assert.deepEqual(parseMake('html a calculator'), { delivery: 'html', task: 'a calculator' });
    assert.deepEqual(parseMake('رابط موقع شخصي'), { delivery: 'live', task: 'موقع شخصي' });
    assert.deepEqual(parseMake('a todo app'), { delivery: 'auto', task: 'a todo app' });
});

test('.claude make html sends make mode and delivers the file as a document', async () => {
    calls.length = 0;
    last = { mode: 'make', exit_code: 0, delivery: 'html', artifact: { name: 'calc.html', size: 11 }, result: 'Built a calculator.' };
    const sock = await run('make html a calculator page');
    const r = calls.find((c) => c.url.endsWith('/run'));
    assert.equal(r.body.mode, 'make');
    assert.equal(r.body.delivery, 'html');
    assert.equal(r.body.prompt, 'a calculator page');
    const doc = sock.sent.find((s) => s.content?.document);
    assert.ok(doc, 'document sent');
    assert.equal(doc.content.fileName, 'calc.html');
});

test('.claude make live replies with the published link', async () => {
    last = { mode: 'make', exit_code: 0, delivery: 'live', link: 'https://x.github.io/neo-sites/site/', result: 'Done.' };
    const sock = await run('make live a portfolio');
    assert.ok(sock.sent.some((s) => (s.content?.text || '').includes('https://x.github.io/neo-sites/site/')));
});

test('siteFromText finds a neo-sites slug', async () => {
    const { siteFromText } = await import('../systems/claude/makeInput.js');
    assert.equal(siteFromText('🌐 https://nabilboubakri23-del.github.io/neo-sites/tip-calculator/ done'), 'tip-calculator');
    assert.equal(siteFromText('no link here'), null);
});

test('.claude make replying to a live link sends the site to edit', async () => {
    calls.length = 0;
    last = { mode: 'make', exit_code: 0, delivery: 'live', link: 'https://x.github.io/neo-sites/tip-calculator/', result: 'Updated.' };
    const sock = fakeSock();
    const quoted = { key: { id: 'q1', remoteJid: `${OWNER}@s.whatsapp.net` }, message: { conversation: 'x' }, type: 'conversation',
        text: 'CLAUDE MAKE\n🌐 https://nabilboubakri23-del.github.io/neo-sites/tip-calculator/' };
    const message = msg(sock, '.claude make add a dark mode', { number: OWNER, quoted });
    const ctx = ctxOf('make add a dark mode');
    await claude.execute(sock, message, ctx.args, ctx);
    await new Promise((r) => setTimeout(r, 60));
    const r = calls.find((c) => c.url.endsWith('/run'));
    assert.equal(r.body.site, 'tip-calculator');
    assert.equal(r.body.inputs, undefined);
});
