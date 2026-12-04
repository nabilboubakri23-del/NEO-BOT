import test from 'node:test';
import assert from 'node:assert/strict';
import { createJoinBurstTracker, participantIds, groupWatchLimits } from '../systems/groupWatch/index.js';

test('participant identities accept JIDs and participant objects without inventing identifiers', () => {
    assert.deepEqual(participantIds('15551234567@s.whatsapp.net'), ['15551234567@s.whatsapp.net']);
    assert.deepEqual(participantIds({ id: 'abc@lid', phoneNumber: '15551234567@s.whatsapp.net', lid: 'abc@lid' }), [
        'abc@lid', '15551234567@s.whatsapp.net'
    ]);
    assert.deepEqual(participantIds(null), []);
});

test('join-burst tracker counts unique group targets and actor targets only within the sliding window', () => {
    const tracker = createJoinBurstTracker(15_000);
    const group = '120363000000000000@g.us';
    const first = tracker.record(group, ['a@s.whatsapp.net', 'b@s.whatsapp.net'], 'actor@s.whatsapp.net', 1_000);
    assert.equal(first.groupCount, 2);
    assert.equal(first.actorCount, 2);
    assert.deepEqual(first.groupTargets, ['a@s.whatsapp.net', 'b@s.whatsapp.net']);

    const second = tracker.record(group, ['b@s.whatsapp.net', 'c@s.whatsapp.net'], 'actor@s.whatsapp.net', 5_000);
    assert.equal(second.groupCount, 3);
    assert.equal(second.actorCount, 3);
    assert.deepEqual(second.actorTargets, ['a@s.whatsapp.net', 'b@s.whatsapp.net', 'c@s.whatsapp.net']);

    const afterWindow = tracker.record(group, ['d@s.whatsapp.net'], 'other@s.whatsapp.net', 20_001);
    assert.equal(afterWindow.groupCount, 1);
    assert.equal(afterWindow.actorCount, 1);
});

test('configured join thresholds are conservative and time-bounded', () => {
    assert.equal(groupWatchLimits.windowMs, 15_000);
    assert.equal(groupWatchLimits.groupThreshold, 12);
    assert.equal(groupWatchLimits.actorThreshold, 8);
});
