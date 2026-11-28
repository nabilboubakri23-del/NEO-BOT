import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.RUNNER_SECRET = 'test-secret';
process.env.RUNNER_URL = 'http://runner.test';
process.env.RUNNER_POLL_MS = '5';
const { fakeSock, msg, OWNER } = await import('./helpers.js');

const calls = [];
let busy = true;
globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', headers: opts.headers, body: opts.body && JSON.parse(opts.body) });
    const path = new URL(url).pathname;
    const body = path === '/run' ? { status: 'Started', model: 'claude-haiku-5.5' }
        : path === '/status' ? (busy ? { busy: true, running_minutes: 1, task: 'x', ai: { active: 'freemodel' } }
            : { busy: false, ai: { active: 'freemodel' }, last_result: { exit_code: 0, duration_s: 42, commit: 'abc1234', result: 'Added the command.' } })
        : { status: 'ok' };
    return new Response(JSON.stringify(body), { status: 200 });
};

const { default: claude } = await import('../commands/owner/claude.js');
const ctxOf = (text) => ({ argsText: text, body: '', args: text.split(/\s+/).filter(Boolean) });

test('.claude <task> starts a job with the secret header and reports the commit', async () => {
    const sock = fakeSock();
    const message = msg(sock, '.claude add a ping2 command', { number: OWNER });
    const ctx = ctxOf('add a ping2 command');
    await claude.execute(sock, message, ctx.args, ctx);
    const run = calls.find((c) => c.url.endsWith('/run'));
    assert.equal(run.body.prompt, 'add a ping2 command');
    assert.equal(run.headers['x-runner-secret'], 'test-secret');
    busy = false;
    await new Promise((r) => setTimeout(r, 60));
    const done = sock.sent.map((s) => s.content?.text || '').find((t) => t.includes('abc1234'));
    assert.ok(done, 'final report with commit');
});

test('.claude free <task> forces the fallback provider; quoted code is attached', async () => {
    calls.length = 0;
    const sock = fakeSock();
    const message = { ...msg(sock, '.claude free do it', { number: OWNER }), quoted: { text: 'const a = 1;' } };
    const ctx = ctxOf('free do it');
    await claude.execute(sock, message, ctx.args, ctx);
    const run = calls.find((c) => c.url.endsWith('/run'));
    assert.equal(run.body.provider, 'fallback');
    assert.match(run.body.prompt, /^do it[\s\S]*const a = 1;/);
});

test('.claude status and .claude off call the runner', async () => {
    calls.length = 0;
    const sock = fakeSock();
    for (const word of ['status', 'off']) {
        const ctx = ctxOf(word);
        await claude.execute(sock, msg(sock, `.claude ${word}`, { number: OWNER }), ctx.args, ctx);
    }
    assert.ok(calls.some((c) => c.url.endsWith('/status')));
    assert.ok(calls.some((c) => c.url.endsWith('/cancel') && c.method === 'POST'));
});
