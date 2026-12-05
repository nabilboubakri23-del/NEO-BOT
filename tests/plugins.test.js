// Plugin system + event bus tests. Offline, no WhatsApp.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SESSION_ENCRYPTION_KEY ||= crypto.randomBytes(32).toString('hex');
process.env.LOG_LEVEL = 'silent';
process.env.MONGODB_URI = '';

const { EventBus } = await import('../core/events.js');
const { PluginManager } = await import('../systems/plugins/pluginManager.js');
const docStore = (await import('../systems/database/docStore.js')).default;
const { FileBackend } = await import('../systems/database/docStore.js');

class MemoryBackend extends FileBackend {
    kind = 'memory';
    store = new Map();
    async init() {}
    async read(name) { return this.store.get(name); }
    async write(name, data) { this.store.set(name, structuredClone(data)); }
}

before(async () => {
    await docStore.init(new MemoryBackend());
});

test('event bus: emit runs every listener, failures isolated', async () => {
    const bus = new EventBus();
    const seen = [];
    bus.on('x', () => seen.push('a'));
    bus.on('x', () => { throw new Error('boom'); });
    bus.on('x', () => seen.push('b'));
    await bus.emit('x', {});
    assert.deepEqual(seen, ['a', 'b']);
});

test('event bus: barrier vetoes on false', async () => {
    const bus = new EventBus();
    bus.on('g', () => true);
    assert.equal(await bus.barrier('g', {}), true);
    bus.on('g', () => false);
    assert.equal(await bus.barrier('g', {}), false);
});

test('event bus: offTag removes a whole group', () => {
    const bus = new EventBus();
    bus.on('a', () => {}, { tag: 't' });
    bus.on('b', () => {}, { tag: 't' });
    bus.on('a', () => {}, { tag: 'other' });
    assert.equal(bus.count(), 3);
    assert.equal(bus.offTag('t'), 2);
    assert.equal(bus.count(), 1);
});

test('plugin validation', () => {
    assert.deepEqual(PluginManager.validate({ name: 'ok' }), []);
    assert.ok(PluginManager.validate({ name: 'Bad!' }).length);
    assert.ok(PluginManager.validate({ name: 'x', commands: {} }).length);
    assert.ok(PluginManager.validate(null).length);
});

test('channel status plugin exposes an owner-only publisher command', async () => {
    const plugin = (await import('../plugins/channel-status.js')).default;
    assert.deepEqual(PluginManager.validate(plugin), []);
    const command = plugin.commands.find((entry) => entry.name === 'channelstatus');
    assert.ok(command);
    assert.equal(command.permission, 'owner');
    assert.equal(command.category, 'owner');
  assert.ok(command.aliases.includes('cstatus'));
});

test('status-like plugin is owner-only, persistent, and reacts once per new status', async () => {
    const plugin = (await import('../plugins/status-like.js')).default;
    assert.deepEqual(PluginManager.validate(plugin), []);
    const command = plugin.commands.find((entry) => entry.name === 'statuslike');
    assert.ok(command);
    assert.equal(command.permission, 'owner');

    const state = { enabled: false, liked: [] };
    const reactions = [];
    let saves = 0;
    const api = {
        store: {
            open: async () => state,
            touch: () => { saves += 1; }
        },
        logger: { warn: () => {} }
    };
    const sock = {
        sendMessage: async (...args) => reactions.push(args)
    };
    const replies = [];
    const message = { reply: async (text) => replies.push(text) };
    const ctx = { api, prefix: '.', argsText: 'on' };

    await command.execute(sock, message, ['on'], ctx);
    assert.equal(state.enabled, true);
    assert.equal(saves, 1);
    const raw = {
        key: { id: 'status-1', remoteJid: 'status@broadcast', participant: '212600000000@s.whatsapp.net' },
        message: { conversation: 'hello' },
        messageTimestamp: Math.floor(Date.now() / 1000)
    };
    assert.equal(await plugin.hooks['status:update']({ sock, raw }, api), true);
    assert.equal(await plugin.hooks['status:update']({ sock, raw }, api), false);
    assert.equal(reactions.length, 1);
    assert.equal(reactions[0][0], 'status@broadcast');
    assert.equal(reactions[0][1].react.text, '❤️');
    assert.deepEqual(reactions[0][2].statusJidList, [raw.key.participant]);

    await command.execute(sock, message, ['off'], { ...ctx, argsText: 'off' });
    assert.equal(state.enabled, false);
    assert.equal(saves, 3);
    assert.equal(await plugin.hooks['status:update']({ sock, raw: { ...raw, key: { ...raw.key, id: 'status-2' } } }, api), false);
    assert.equal(reactions.length, 1);
});

test('plugin security scan flags dangerous code', () => {
    assert.ok(PluginManager.scan("import cp from 'child_process'; cp.exec('ls')").length);
    assert.ok(PluginManager.scan('const k = process.env.MONGODB_URI').length);
    assert.deepEqual(PluginManager.scan('export default { name: "safe" }'), []);
});

test('plugin manager loads the example welcome plugin and its command', async () => {
    const pm = new PluginManager();
    const fakeHandler = { reload: async () => ({}) };
    pm.attach(fakeHandler);
    const result = await pm.load();
    assert.ok(result.active >= 1, 'welcome plugin should be active');
    const names = pm.pluginCommands().map((c) => c.name);
    assert.ok(names.includes('welcome'));
    assert.ok(names.includes('channelstatus'));
    assert.ok(names.includes('statuslike'));
    assert.equal(pm.failures.find((failure) => failure.file === 'channel-status.js'), undefined);
    assert.equal(pm.failures.find((failure) => failure.file === 'status-like.js'), undefined);
});

test('plugin manager disable/enable persists and toggles commands', async () => {
    const pm = new PluginManager();
    pm.attach({ reload: async () => ({}) });
    await pm.load();
    assert.equal(await pm.disable('welcome'), true);
    assert.ok(!pm.pluginCommands().some((c) => c.name === 'welcome'));
    assert.equal(await pm.enable('welcome'), true);
    assert.ok(pm.pluginCommands().some((c) => c.name === 'welcome'));
});
