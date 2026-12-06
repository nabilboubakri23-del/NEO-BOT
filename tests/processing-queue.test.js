import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatProcessingQueue } from '../core/messages/processingQueue.js';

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
    const queue = new ChatProcessingQueue({ normalConcurrency: 2, fastConcurrency: 4 });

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

test('speed mode raises only the bounded cross-chat concurrency', async () => {
    let fast = false;
    const gate = deferred();
    const started = [];
    const queue = new ChatProcessingQueue({ normalConcurrency: 1, fastConcurrency: 3, isFast: () => fast });
    const task = (chat) => queue.enqueue(chat, async () => { started.push(chat); await gate.promise; });

    const pending = [task('a'), task('b'), task('c')];
    await tick();
    assert.deepEqual(started, ['a']);

    fast = true;
    queue.enqueue('d', async () => { started.push('d'); await gate.promise; });
    await tick();
    assert.equal(queue.snapshot().concurrency, 3);
    assert.equal(queue.snapshot().active, 3);
    assert.deepEqual(started, ['a', 'b', 'c']);

    gate.resolve();
    await Promise.all(pending);
    // d's completion is intentionally joined through an observable drain.
    while (queue.snapshot().active || queue.snapshot().pending) await tick();
    assert.deepEqual(queue.snapshot(), { active: 0, pending: 0, concurrency: 3 });
});
