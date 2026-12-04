import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createAdditionPolicyTracker,
    createJoinBurstTracker,
    participantIds,
    groupWatchLimits
} from '../systems/groupWatch/index.js';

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

test('add policy admits at most five participants from a batch and blocks overflow', () => {
    const tracker = createAdditionPolicyTracker();
    const result = tracker.record('group@g.us', ['a', 'b', 'c', 'd', 'e', 'f'], 1_000);
    assert.deepEqual(result.allowed, ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(result.rejected, ['f']);
    assert.deepEqual(result.reasons, ['batch']);
});

test('add policy limits a group to five attempted additions per rolling minute', () => {
    const tracker = createAdditionPolicyTracker();
    const first = tracker.record('group@g.us', ['a', 'b', 'c', 'd', 'e'], 1_000);
    assert.equal(first.allowed.length, 5);

    const atLimit = tracker.record('group@g.us', ['f'], 11_001);
    assert.deepEqual(atLimit.allowed, []);
    assert.deepEqual(atLimit.rejected, ['f']);
    assert.ok(atLimit.reasons.includes('rate'));

    const afterWindow = tracker.record('group@g.us', ['g'], 61_002);
    assert.deepEqual(afterWindow.allowed, ['g']);
    assert.deepEqual(afterWindow.rejected, []);
});

test('add policy enforces a ten-second interval between attempts', () => {
    const tracker = createAdditionPolicyTracker();
    tracker.record('group@g.us', ['a'], 1_000);
    const tooSoon = tracker.record('group@g.us', ['b'], 10_999);
    assert.deepEqual(tooSoon.rejected, ['b']);
    assert.ok(tooSoon.reasons.includes('cooldown'));

    const afterCooldown = tracker.record('group@g.us', ['c'], 21_000);
    assert.deepEqual(afterCooldown.allowed, ['c']);
});

test('strict mode rejects even a single participant from an untrusted actor without consuming the normal quota', () => {
    const tracker = createAdditionPolicyTracker();
    const blocked = tracker.record('group@g.us', ['one-person'], 1_000, { rejectAll: true });
    assert.deepEqual(blocked.allowed, []);
    assert.deepEqual(blocked.rejected, ['one-person']);
    assert.ok(blocked.reasons.includes('strict'));
    assert.equal(blocked.windowCount, 0);

    const trusted = tracker.record('group@g.us', ['next-person'], 11_000);
    assert.deepEqual(trusted.allowed, ['next-person']);
});

test('configured group-watch limits are explicit and time-bounded', () => {
    assert.equal(groupWatchLimits.windowMs, 15_000);
    assert.equal(groupWatchLimits.groupThreshold, 12);
    assert.equal(groupWatchLimits.actorThreshold, 8);
    assert.equal(groupWatchLimits.addWindowMs, 60_000);
    assert.equal(groupWatchLimits.maxAddPerBatch, 5);
    assert.equal(groupWatchLimits.maxAddsPerWindow, 5);
    assert.equal(groupWatchLimits.minAddIntervalMs, 10_000);
});
