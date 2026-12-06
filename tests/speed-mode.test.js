import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.MONGODB_URI = '';

const docStore = (await import('../systems/database/docStore.js')).default;
const { FileBackend } = await import('../systems/database/docStore.js');
const { getSpeedMode, loadSpeedMode, setSpeedMode } = await import('../systems/performance/speedMode.js');
const speedCommand = (await import('../commands/owner/speed.js')).default;

class MemoryBackend extends FileBackend {
    kind = 'memory';
    documents = new Map();
    async init() {}
    async read(name) { return this.documents.get(name); }
    async write(name, data) { this.documents.set(name, structuredClone(data)); }
}

test('speed mode is creator-only and survives reload through the document store', async () => {
    await docStore.init(new MemoryBackend());
    assert.equal(speedCommand.permission, 'creator');
    assert.equal(await loadSpeedMode(), false);
    assert.equal(getSpeedMode(), false);

    assert.equal(setSpeedMode(true), true);
    assert.equal(getSpeedMode(), true);
    await docStore.flush();
    assert.equal(await loadSpeedMode(), true);
    assert.equal(getSpeedMode(), true);

    setSpeedMode(false);
    await docStore.flush();
    assert.equal(await loadSpeedMode(), false);
    await docStore.close();
});
