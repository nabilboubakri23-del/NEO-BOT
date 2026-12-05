import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend } from './helpers.js';
import docStore from '../systems/database/docStore.js';
import leaderboard from '../commands/pokemon/pokeboard.js';
import { clearGroups } from '../systems/groups/groupCache.js';

const GROUP = 'pokeboard-test@g.us';
const A = '212600000001';
const B = '212600000002';
const OUTSIDER = '212600000003';

const seedCollection = async () => {
  await docStore.init(new MemoryBackend());
  const collection = await docStore.open('pokemon_collections', () => ({}));
  collection[A] = { entries: [
    { name: 'Pikachu', level: 10, dexId: 25 },
    { name: 'Eevee', level: 20, dexId: 133 }
  ] };
  collection[B] = { entries: [{ name: 'Bulbasaur', level: 5, dexId: 1 }] };
  collection[OUTSIDER] = { entries: [
    { name: 'Pidgey', level: 99, dexId: 16 },
    { name: 'Pidgey', level: 99, dexId: 16 },
    { name: 'Pidgey', level: 99, dexId: 16 }
  ] };
  const economy = await docStore.open('economy', () => ({}));
  economy[A] = { number: A, lid: '312600000001', name: 'Trainer A' };
  economy[B] = { number: B, lid: '312600000002', name: 'Trainer B' };
};

const makeMessage = (chat) => ({
  chat,
  raw: { key: { remoteJid: chat } },
  pokemonLocale: 'en',
  reply: async () => undefined
});

const makeSock = () => {
  const sent = [];
  return {
    sent,
    groupMetadata: async (jid) => ({
      id: jid,
      participants: [
        { id: 'lid-a@lid', phoneNumber: `${A}@s.whatsapp.net` },
        { id: 'lid-b@lid', phoneNumber: `${B}@s.whatsapp.net` }
      ]
    }),
    sendMessage: async (jid, content) => { sent.push({ jid, content }); }
  };
};

test('global Pokémon leaderboard lists top ten in score order with actual JID mentions', async () => {
  await seedCollection();
  const sock = makeSock();
  await leaderboard.execute(sock, makeMessage('pokeboard-global@s.whatsapp.net'), [], { prefix: '.' });

  const { content } = sock.sent[0];
  assert.deepEqual(content.mentions, [
    `${OUTSIDER}@s.whatsapp.net`,
    `${A}@s.whatsapp.net`,
    `${B}@s.whatsapp.net`
  ]);
  assert.match(content.text, /🥇 \*#1\*\s+@212600000003[\s\S]*?\*1344 points\*/);
  assert.match(content.text, /🥈 \*#2\*\s+@212600000001[\s\S]*?\*585 points\*/);
  assert.match(content.text, /🥉 \*#3\*\s+@212600000002[\s\S]*?\*240 points\*/);
});

test('group Pokémon leaderboard includes only members, preserving score order and mentions', async () => {
  await seedCollection();
  clearGroups();
  const sock = makeSock();
  await leaderboard.execute(sock, makeMessage(GROUP), ['group'], { prefix: '.' });

  const { content } = sock.sent[0];
  assert.deepEqual(content.mentions, [`${A}@s.whatsapp.net`, `${B}@s.whatsapp.net`]);
  assert.match(content.text, /GROUP TRAINER BOARD/);
  assert.match(content.text, /🥇 \*#1\*\s+@212600000001[\s\S]*?\*585 points\*/);
  assert.match(content.text, /🥈 \*#2\*\s+@212600000002[\s\S]*?\*240 points\*/);
  assert.doesNotMatch(content.text, new RegExp(OUTSIDER));
});
