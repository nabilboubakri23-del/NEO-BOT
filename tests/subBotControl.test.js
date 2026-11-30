import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUBBOT_CONTROL_TOKEN = 'x'.repeat(32);
const { default: control } = await import('../core/subBotControl.js');

const fake = {
    entry: null,
    async start({ ownerNumber }) { this.entry = { ownerNumber, state: 'pairing', pairingCode: 'ABCD-1234', createdAt: 1, authDeadlineAt: 2 }; return { entry: this.entry }; },
    async status() { return this.entry; },
    async stop() { const found = Boolean(this.entry); this.entry = null; return { found }; }
};
const req = (method, auth = 'x'.repeat(32)) => ({ method, headers: { authorization: `Bearer ${auth}` } });
const call = (method, path, body, auth) => control(req(method, auth), new URL(path, 'http://h'), async () => JSON.stringify(body || {}), fake);

test('sub-bot control API: token, start, status, stop', async () => {
    assert.equal((await call('GET', '/api/subbots/status?ownerNumber=212600000000', null, 'bad')).status, 401);
    assert.equal((await call('POST', '/api/subbots/start', { ownerNumber: '12' })).status, 400);
    const started = await call('POST', '/api/subbots/start', { ownerNumber: '+212600000000', method: 'phone' });
    assert.equal(started.body.session.pairingCode, 'ABCD-1234');
    assert.equal((await call('GET', '/api/subbots/status?ownerNumber=212600000000')).body.session.state, 'pairing');
    assert.equal((await call('GET', '/dashboard/v1/sessions/status?ownerNumber=212600000000')).body.ok, true);
    assert.deepEqual((await call('POST', '/api/subbots/stop', { ownerNumber: '212600000000' })).body, { ok: true, found: true });
});
