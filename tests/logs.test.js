import test from 'node:test';
import assert from 'node:assert/strict';
import { record, recent, _reset, _push } from '../core/logBuffer.js';
import logs from '../commands/owner/logs.js';

test('recent returns only the last N minutes, oldest first', () => {
    _reset();
    const now = Date.now();
    _push({ ts: now - 5 * 60_000, level: 'INFO', module: 'a', line: 'old' });
    _push({ ts: now - 60_000, level: 'INFO', module: 'b', line: 'new' });
    const r = recent(2, 3500, now);
    assert.equal(r.shown, 1);
    assert.match(r.lines[0], /INFO \[b\] new/);
});

test('record ignores debug, masks secrets, handles errors', () => {
    _reset();
    record(20, 'x', ['debug line']);
    record(30, 'x', [{ token: 'abc123', jid: '1@s', n: 2 }, 'hello']);
    record(50, 'y', [new Error('boom')]);
    const { lines } = recent(2);
    assert.equal(lines.length, 2);
    assert.ok(lines[0].includes('hello') && lines[0].includes('token=[hidden]') && !lines[0].includes('abc123'));
    assert.ok(lines[1].includes('ERROR') && lines[1].includes('boom'));
});

test('recent keeps the newest lines under the char cap', () => {
    _reset();
    const now = Date.now();
    for (let i = 0; i < 100; i++) _push({ ts: now, level: 'INFO', module: 'm', line: `line-${i} ${'x'.repeat(60)}` });
    const r = recent(2, 1000, now);
    assert.ok(r.lines.join('\n').length <= 1000);
    assert.ok(r.lines.at(-1).includes('line-99'));
});

test('.logs is owner-only and replies', async () => {
    assert.equal(logs.permission, 'owner');
    _reset();
    let out = '';
    await logs.execute({}, { reply: async (t) => { out = t; } }, []);
    assert.match(out, /No log lines/);
});
