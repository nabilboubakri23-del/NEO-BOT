import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactStore } from '../systems/contacts/contactStore.js';

const makeStore = () => {
    let data;
    const backend = {
        async open(_name, defaults) { data ??= defaults(); return data; },
        touch() {},
        async saveNow() {}
    };
    return createContactStore(backend);
};

test('contact book registers, resolves and removes contacts by phone or LID', async () => {
    const contacts = makeStore();
    const saved = await contacts.register({ number: '212600000000', lid: '987654321' }, '  Ahmed   Ali ');
    assert.equal(saved.ok, true);
    assert.equal(saved.entry.name, 'Ahmed Ali');
    assert.ok(Number.isFinite(Date.parse(saved.entry.updatedAt)));
    assert.equal(await contacts.getName({ number: '212600000000' }), 'Ahmed Ali');
    assert.equal(await contacts.getName({ lid: '987654321' }), 'Ahmed Ali');

    const updated = await contacts.register({ number: '212600000000', lid: '987654321' }, 'Salma');
    assert.equal(updated.entry.name, 'Salma');
    assert.equal((await contacts.list()).length, 1);

    const removed = await contacts.remove({ lid: '987654321' });
    assert.equal(removed.name, 'Salma');
    assert.equal(await contacts.getName({ number: '212600000000' }), null);
});

test('contact book supports LID-only identities and rejects invalid names', async () => {
    const contacts = makeStore();
    const saved = await contacts.register({ lid: '123456789' }, 'Nora');
    assert.equal(saved.ok, true);
    assert.equal(saved.entry.number, '');
    assert.equal(await contacts.getName({ lid: '123456789' }), 'Nora');
    assert.deepEqual(await contacts.register({ number: '123456789' }, '   '), { ok: false, reason: 'name' });
    assert.deepEqual(await contacts.register({}, 'Nora'), { ok: false, reason: 'identity' });
    assert.deepEqual(await contacts.register({ number: '123456789' }, 'x'.repeat(61)), { ok: false, reason: 'name' });
});
