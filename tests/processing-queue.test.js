import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatProcessingQueue, messageProcessingQueue } from '../core/messages/processingQueue.js';
import speedCommand from '../commands/owner/speed.js';

const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('messages from one chat stay FIFO while independent chats use bounded concurrency', async () => {
    const releaseFirst = deferred();
    const releaseOther = deferred();
    const started = [];
    const queue = new ChatProcessingQueue({ concurrency: 2 });

    const first = queue.enqueue('chat-a', async () => {
        started.push('a1');
        await releaseFirst.promise;
        return 'first';
    });
    const second = queue.enqueue('chat-a', async () => { started.push('a2'); return 'second'; });
    const other = queue.enqueue('chat-b', async () => { started.push('b1'); await releaseOther.promise; return 'other'; });

    await tick();
    assert.deepEqual(started, ['a1', 'b1']);
    assert.deepEqual(queue.snapshot(), { active: 2, pending: 1, concurrency: 2 });

    releaseFirst.resolve();
    releaseOther.resolve();
    assert.deepEqual(await Promise.all([first, second, other]), ['first', 'second', 'other']);
    assert.deepEqual(started, ['a1', 'b1', 'a2']);
    assert.deepEqual(queue.snapshot(), { active: 0, pending: 0, concurrency: 2 });
});

test('fixed concurrency limit bounds work across independent chats', async () => {
    const gate = deferred();
    const started = [];
    const queue = new ChatProcessingQueue({ concurrency: 3 });
    const task = (chat) => queue.enqueue(chat, async () => { started.push(chat); await gate.promise; });

    const pending = [task('a'), task('b'), task('c'), task('d')];
    await tick();
    assert.deepEqual(started, ['a', 'b', 'c']);
    assert.equal(queue.snapshot().active, 3);
    assert.equal(queue.snapshot().pending, 1);

    gate.resolve();
    await Promise.all(pending);
    assert.deepEqual(queue.snapshot(), { active: 0, pending: 0, concurrency: 3 });
});

test('production queue is permanently fast and status command is creator-only', async () => {
    assert.equal(messageProcessingQueue.limit, 8);
    assert.equal(speedCommand.permission, 'creator');
    const sent = [];
    await speedCommand.execute({}, { reply: async (text) => sent.push(text) }, ['status']);
    assert.match(sent[0], /ALWAYS ON/);
    assert.match(sent[0], /8/);
});
