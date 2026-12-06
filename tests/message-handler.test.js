import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serializeEdit, serializeMessage } from '../core/messages/serialize.js';
import { resolveMessageIdentity } from '../core/messages/identity.js';
import { shouldProcessUpsert } from '../core/messages/filters.js';
import { handleUpsert } from '../core/messageHandler.js';
import events from '../core/events.js';

const GROUP = '120363000000000000@g.us';
const PN = '212612345678@s.whatsapp.net';
const LID = '987654321012345@lid';

const socket = () => ({
  sendMessage: async () => ({}),
  signalRepository: {
    lidMapping: {
      getPNForLID: async (jid) => jid === LID ? PN : null,
      getLIDForPN: async (jid) => jid === PN ? LID : null
    }
  }
});

const rawMessage = (id, message, extra = {}) => ({
  key: { id, remoteJid: GROUP, participant: LID, participantAlt: PN, ...extra },
  message,
  messageTimestamp: Math.floor(Date.now() / 1000),
  pushName: 'Trainer'
});

test('serializer extracts trimmed text, extra document text, quote, and media metadata', () => {
  const raw = rawMessage('serialize-doc', {
    documentMessage: {
      caption: '  details  ',
      fileName: 'guide.pdf',
      mimetype: 'application/pdf',
      contextInfo: {
        mentionedJid: [PN],
        stanzaId: 'quoted-id',
        participant: PN,
        quotedMessage: { conversation: 'quoted text' }
      }
    }
  });
  const message = serializeMessage(socket(), raw);
  assert.equal(message.text, 'details');
  assert.equal(message.extraText, 'guide.pdf');
  assert.equal(message.mediaType, 'document');
  assert.deepEqual(message.mentions, [PN]);
  assert.equal(message.isGroup, true);
  assert.equal(message.sender, LID);
  assert.equal(message.quoted.id, 'quoted-id');
  assert.equal(message.quoted.text, 'quoted text');
});

test('serializer parses native-flow, list and button selections defensively', () => {
  const native = serializeMessage(socket(), rawMessage('native-selection', {
    interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: '{"id":"menu:cat:games"}' } }
  }));
  assert.equal(native.selectionId, 'menu:cat:games');

  const list = serializeMessage(socket(), rawMessage('list-selection', {
    listResponseMessage: { singleSelectReply: { selectedRowId: 'list:row' } }
  }));
  assert.equal(list.selectionId, 'list:row');

  const malformed = serializeMessage(socket(), rawMessage('bad-selection', {
    interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: '{bad json' } }
  }));
  assert.equal(malformed.selectionId, null);
});

test('edited message is serialized using the original key and marked as an edit', () => {
  const edit = serializeEdit(socket(), rawMessage('edit-envelope', {
    protocolMessage: {
      type: 14,
      key: { id: 'original-message', fromMe: false },
      editedMessage: { conversation: '  corrected text  ' }
    }
  }));
  assert.equal(edit.id, 'original-message');
  assert.equal(edit.text, 'corrected text');
  assert.equal(edit.isEdit, true);
});

test('identity enrichment preserves canonical PN and LID fields from the resolver', async () => {
  const message = serializeMessage(socket(), rawMessage('identity', { conversation: 'hello' }));
  await resolveMessageIdentity(socket(), message);
  assert.equal(message.identity.number, PN.split('@')[0]);
  assert.equal(message.identity.lid, LID.split('@')[0]);
  assert.equal(message.personKey, PN.split('@')[0]);
  assert.equal(message.senderJid, PN);
  assert.equal((await message.resolveTarget(PN.split('@')[0])).jid, PN);
});

test('upsert ingress filters duplicates and expired messages without rejecting fresh input', () => {
  const first = rawMessage('duplicate-filter', { conversation: 'hello' });
  assert.equal(shouldProcessUpsert(first), true);
  assert.equal(shouldProcessUpsert(first), false);

  const expired = rawMessage('expired-filter', { conversation: 'old' });
  expired.messageTimestamp = 1;
  assert.equal(shouldProcessUpsert(expired), false);
});

test('upsert routes ordinary messages through the message barrier and edits through the edit barrier only', async () => {
  const seen = [];
  const removeMessage = events.on('message', ({ message }) => {
    seen.push(`message:${message.text}`);
    return false;
  });
  const removeEdit = events.on('message:edit', ({ message }) => {
    seen.push(`edit:${message.text}`);
    return true;
  });
  const sock = socket();
  try {
    await handleUpsert(sock, {
      type: 'notify',
      messages: [rawMessage('handler-ordinary', { conversation: 'hello' })]
    });
    await handleUpsert(sock, {
      type: 'notify',
      messages: [rawMessage('handler-edit-envelope', {
        protocolMessage: {
          type: 14,
          key: { id: 'handler-original' },
          editedMessage: { conversation: 'corrected' }
        }
      })]
    });
    await handleUpsert(sock, {
      type: 'append',
      messages: [rawMessage('handler-append', { conversation: 'ignored' })]
    });
  } finally {
    removeMessage();
    removeEdit();
  }
  assert.deepEqual(seen, ['message:hello', 'edit:corrected']);
});

test('upsert emits new status updates separately and never routes them as chat messages', async () => {
  const seen = [];
  const removeStatus = events.on('status:update', ({ raw, type }) => seen.push(`${type}:${raw.key.id}`));
  const removeMessage = events.on('message', ({ message }) => seen.push(`message:${message.text}`));
  try {
    await handleUpsert(socket(), {
      type: 'notify',
      messages: [{
        key: { id: 'status-new', remoteJid: 'status@broadcast', participant: PN },
        message: { imageMessage: { caption: 'new status' } },
        messageTimestamp: Math.floor(Date.now() / 1000)
      }]
    });
  } finally {
    removeStatus();
    removeMessage();
  }
  assert.deepEqual(seen, ['notify:status-new']);
});

test('upsert preserves message order within one chat while dispatching through the queue', async () => {
  const seen = [];
  const remove = events.on('message', async ({ message }) => {
    if (message.text === 'first') await new Promise((resolve) => setTimeout(resolve, 10));
    seen.push(message.text);
    return false;
  });
  try {
    await handleUpsert(socket(), {
      type: 'notify',
      messages: [
        rawMessage('handler-order-first', { conversation: 'first' }),
        rawMessage('handler-order-second', { conversation: 'second' })
      ]
    });
  } finally {
    remove();
  }
  assert.deepEqual(seen, ['first', 'second']);
});
