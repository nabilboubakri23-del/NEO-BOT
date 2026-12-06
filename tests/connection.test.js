import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { nextPreHandshakeDelay, resolveWhatsAppVersion, shouldRetryAuthHandshake } from '../core/connection.js';

test('retries a transient disconnect before the first WhatsApp pairing handshake', () => {
    assert.equal(shouldRetryAuthHandshake({ wasAuthenticating: true, registered: false, handshakeReceived: false }), true);
});

test('does not retry when pairing handshake has already arrived', () => {
    assert.equal(shouldRetryAuthHandshake({ wasAuthenticating: true, registered: false, handshakeReceived: true }), false);
});

test('does not classify a registered session as a new authentication handshake', () => {
    assert.equal(shouldRetryAuthHandshake({ wasAuthenticating: true, registered: true, handshakeReceived: false }), false);
});

test('does not retry when no authentication choice is active', () => {
    assert.equal(shouldRetryAuthHandshake({ wasAuthenticating: false, registered: false, handshakeReceived: false }), false);
});

test('pre-handshake retries use long fixed delays and stop after two retries', () => {
    assert.equal(nextPreHandshakeDelay(1), 30_000);
    assert.equal(nextPreHandshakeDelay(2), 150_000);
    assert.equal(nextPreHandshakeDelay(3), null);
    assert.equal(nextPreHandshakeDelay(10), null);
});

const withTempCache = async (run) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'wa-version-'));
    try {
        return await run(path.join(dir, 'wa-version.json'));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
};

test('resolveWhatsAppVersion prefers the WhatsApp-direct lookup and caches it', async () => {
    await withTempCache(async (cachePath) => {
        const resolved = await resolveWhatsAppVersion({
            cachePath,
            fetchWa: async () => ({ version: [2, 3000, 1056491763], isLatest: true }),
            fetchBaileys: async () => { throw new Error('unreachable'); }
        });
        assert.deepEqual(resolved, { version: [2, 3000, 1056491763], source: 'whatsapp' });
        const cached = JSON.parse(await readFile(cachePath, 'utf8'));
        assert.deepEqual(cached.version, [2, 3000, 1056491763]);
    });
});

test('resolveWhatsAppVersion falls back to the Baileys constant, then to the disk cache', async () => {
    await withTempCache(async (cachePath) => {
        const dead = async () => { throw new Error('offline'); };
        const fromBaileys = await resolveWhatsAppVersion({
            cachePath,
            fetchWa: dead,
            fetchBaileys: async () => ({ version: [2, 3000, 1056491764], isLatest: true })
        });
        assert.deepEqual(fromBaileys, { version: [2, 3000, 1056491764], source: 'baileys-github' });
        // Both network sources dead: the cache just written above is used.
        const fromCache = await resolveWhatsAppVersion({ cachePath, fetchWa: dead, fetchBaileys: dead });
        assert.deepEqual(fromCache, { version: [2, 3000, 1056491764], source: 'cache' });
    });
});

test('resolveWhatsAppVersion falls back to the embedded last-known-good version', async () => {
    await withTempCache(async (cachePath) => {
        const dead = async () => { throw new Error('offline'); };
        // The library silently returns its bundled default with isLatest: false on failure.
        const staleFallback = async () => ({ version: [2, 3000, 1035194821], isLatest: false });
        const fromStale = await resolveWhatsAppVersion({ cachePath, fetchWa: staleFallback, fetchBaileys: dead });
        assert.equal(fromStale.source, 'embedded');
        // The stale library default is still never used.
        assert.notDeepEqual(fromStale.version, [2, 3000, 1035194821]);
        const fromDead = await resolveWhatsAppVersion({ cachePath, fetchWa: dead, fetchBaileys: dead });
        assert.equal(fromDead.source, 'embedded');
        assert.deepEqual(fromDead.version, fromStale.version);
    });
});
