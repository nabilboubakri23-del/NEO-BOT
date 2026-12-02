import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldRetryAuthHandshake } from '../core/connection.js';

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
