import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SESSION_ENCRYPTION_KEY ||= crypto.randomBytes(32).toString('hex');
delete process.env.MONGODB_URI;

const { SubBotManager, subBotOwnerKey, subBotPaths, makeSubBotEnv, cappedExpiry, MAX_RUNTIME_MS } = await import('../systems/subbots/subBotManager.js');

test('each phone number gets a private hashed storage root', () => {
    const ownerA = '212600000001';
    const ownerB = '212600000002';
    const keyA = subBotOwnerKey(ownerA);
    const keyB = subBotOwnerKey(ownerB);
    const pathsA = subBotPaths('/srv/neo', keyA);
    const pathsB = subBotPaths('/srv/neo', keyB);

    assert.notEqual(keyA, keyB);
    assert.match(keyA, /^[a-f0-9]{24}$/);
    assert.ok(!pathsA.base.includes(ownerA));
    assert.notEqual(pathsA.session, pathsB.session);
    assert.notEqual(pathsA.data, pathsB.data);
    assert.throws(() => subBotPaths('/srv/neo', '../owner'), /Invalid sub-bot owner key/);
});

test('worker environment overrides main identity and namespaces session and database', () => {
    const key = subBotOwnerKey('212600000009');
    const env = makeSubBotEnv({
        baseEnv: { MONGODB_URI: 'mongodb://localhost/db', MONGODB_DB: 'main bot', MAIN_OWNER: '111', OWNER_NUMBERS: '222', WEB_SETUP_ENABLED: 'true' },
        ownerNumber: '212600000009', ownerKey: key, rootDir: '/srv/neo'
    });

    assert.equal(env.SUBBOT_WORKER, '1');
    assert.equal(env.MAIN_OWNER, '212600000009');
    assert.equal(env.OWNER_NUMBERS, '');
    assert.equal(env.WEB_SETUP_ENABLED, 'false');
    assert.equal(env.SUBBOT_AUTH_METHOD, 'phone');
    assert.equal(env.AUTH_METHOD, 'phone');
    assert.equal(env.PAIRING_NUMBER, '212600000009');
    assert.equal(env.SESSION_DIR, `/srv/neo/storage/subbots/${key}/session`);
    assert.equal(env.BOT_DATA_DIR, `/srv/neo/storage/subbots/${key}/data`);
    assert.equal(env.MONGODB_DB, `main_bot_sub_${key}`);
    assert.notEqual(env.MONGODB_DB, 'main bot');
});

test('QR worker environment selects QR authentication and does not inherit a phone number', () => {
    const env = makeSubBotEnv({
        baseEnv: { AUTH_METHOD: 'phone', PAIRING_NUMBER: '1111111111' },
        ownerNumber: '212600000008', ownerKey: subBotOwnerKey('212600000008'), method: 'qr', rootDir: '/srv/neo'
    });
    assert.equal(env.SUBBOT_AUTH_METHOD, 'qr');
    assert.equal(env.AUTH_METHOD, 'qr');
    assert.equal(env.PAIRING_NUMBER, '');
});

test('child runtime cannot exceed the four-hour hard cap', () => {
    const startedAt = 1_800_000_000_000;
    assert.equal(cappedExpiry(startedAt, MAX_RUNTIME_MS), startedAt + MAX_RUNTIME_MS);
    assert.equal(cappedExpiry(startedAt, MAX_RUNTIME_MS * 3), startedAt + MAX_RUNTIME_MS);
    assert.ok(cappedExpiry(startedAt, 60_000) <= startedAt + MAX_RUNTIME_MS);
});

class MemoryStore {
    data = new Map();
    async open(name, defaults) {
        if (!this.data.has(name)) this.data.set(name, defaults());
        return this.data.get(name);
    }
    touch() {}
    async saveNow() {}
}

const fakeProcess = () => {
    const proc = new EventEmitter();
    proc.exitCode = null;
    proc.signalCode = null;
    proc.send = () => setImmediate(() => {
        proc.exitCode = 0;
        proc.emit('exit', 0, null);
    });
    proc.kill = () => setImmediate(() => {
        proc.exitCode = 0;
        proc.emit('exit', 0, null);
    });
    return proc;
};

test('manager gives one process to each owner and stop clears only that owner session', async () => {
    const children = [];
    const manager = new SubBotManager({
        store: new MemoryStore(),
        rootDir: '/srv/neo',
        maxActive: 2,
        spawnProcess: (executable, args, options) => {
            const proc = fakeProcess();
            children.push({ proc, executable, args, options });
            if (args.at(-1) === path.join('/srv/neo', 'systems/subbots/clearSession.js')) setImmediate(() => {
                proc.exitCode = 0;
                proc.emit('exit', 0, null);
            });
            return proc;
        }
    });
    const socket = { sendMessage: async () => {} };
    const ownerA = '212600000011';
    const ownerB = '212600000012';
    const [startedA, duplicateA] = await Promise.all([
        manager.start({ ownerNumber: ownerA, method: 'qr', sock: socket }),
        manager.start({ ownerNumber: ownerA, method: 'qr', sock: socket })
    ]);
    const startedB = await manager.start({ ownerNumber: ownerB, sock: socket });

    assert.equal(startedA.alreadyRunning, false);
    assert.equal(duplicateA.alreadyRunning, true);
    assert.equal(startedB.alreadyRunning, false);
    assert.equal(children.length, 2);
    assert.equal(children[0].args.at(-1), '--subbot-worker');
    assert.equal(children[0].options.env.AUTH_METHOD, 'qr');
    assert.equal(children[0].options.env.PAIRING_NUMBER, '');
    assert.equal(children[1].options.env.AUTH_METHOD, 'phone');
    assert.notEqual(children[0].options.env.BOT_DATA_DIR, children[1].options.env.BOT_DATA_DIR);
    children[0].proc.emit('message', { type: 'qr-code', qrDataUrl: 'data:image/png;base64,AA==' });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal((await manager.status({ ownerNumber: ownerA })).qrDataUrl, 'data:image/png;base64,AA==');
    const switchedA = await manager.start({ ownerNumber: ownerA, method: 'phone', sock: socket });
    assert.equal(switchedA.alreadyRunning, false);
    assert.equal((await manager.status({ ownerNumber: ownerA })).method, 'phone');
    assert.equal(await manager.status({ ownerNumber: '212600000099' }), null);

    const stopped = await manager.stop({ ownerNumber: ownerA });
    assert.equal(stopped.found, true);
    assert.equal((await manager.status({ ownerNumber: ownerA })).state, 'stopped');
    assert.equal((await manager.status({ ownerNumber: ownerB })).state, 'starting');
    assert.ok(children.some((record) => record.args.at(-1) === path.join('/srv/neo', 'systems/subbots/clearSession.js')));

    await manager.stop({ ownerNumber: ownerB });
    await manager.shutdown();
});

test('the linked person is Owner, never Creator, in child-worker mode', () => {
    const ownerNumber = '212600000021';
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'neo-child-owner-'));
    const script = `
        const { noteBotAccount, isOwner } = await import('./systems/owners/ownerStore.js');
        const { resolveRank } = await import('./systems/permissions/resolveRank.js');
        noteBotAccount({ id: '${ownerNumber}:1@s.whatsapp.net' });
        const person = { senderNumber: '${ownerNumber}', fromMe: true };
        console.log(JSON.stringify({ rank: resolveRank(person).name, creator: resolveRank(person).name === 'creator', owner: isOwner(person) }));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
        env: { ...process.env, SUBBOT_WORKER: '1', BOT_DATA_DIR: dataDir, MAIN_OWNER: ownerNumber, OWNER_NUMBERS: '', SESSION_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') },
        encoding: 'utf8'
    });
    rmSync(dataDir, { recursive: true, force: true });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim()), { rank: 'owner', creator: false, owner: true });
});

test('isolated session cleanup removes credentials but preserves child data', () => {
    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'neo-subbot-cleanup-'));
    const ownerKey = subBotOwnerKey('212600000031');
    const sessionDir = path.join(tempDir, 'session');
    const dataDir = path.join(tempDir, 'data');
    const env = {
        ...process.env,
        SUBBOT_WORKER: '1',
        SUBBOT_ID: ownerKey,
        SESSION_DIR: sessionDir,
        BOT_DATA_DIR: dataDir,
        MONGODB_URI: '',
        SESSION_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex')
    };
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path.join(dataDir, 'keep.json'), '{"xp":42}');

    try {
        const seed = `
            const manager = (await import('./core/sessionManager.js')).default;
            const { state, saveCreds } = await manager.loadAuthState();
            state.creds.me = { id: '212600000031:1@s.whatsapp.net' };
            state.creds.account = { test: true };
            await saveCreds();
            await manager.close();
        `;
        const seeded = spawnSync(process.execPath, ['--input-type=module', '-e', seed], { cwd: rootDir, env, encoding: 'utf8' });
        assert.equal(seeded.status, 0, seeded.stderr);
        assert.ok(readdirSync(sessionDir).some((file) => file.endsWith('.enc')), 'test setup must create an encrypted session file');

        const cleared = spawnSync(process.execPath, ['systems/subbots/clearSession.js'], { cwd: rootDir, env, encoding: 'utf8' });
        assert.equal(cleared.status, 0, cleared.stderr);
        assert.ok(!readdirSync(sessionDir).some((file) => file.endsWith('.enc')));
        assert.equal(readFileSync(path.join(dataDir, 'keep.json'), 'utf8'), '{"xp":42}');
    } finally {
        rmSync(tempDir, { recursive: true, force: true });
    }
});
