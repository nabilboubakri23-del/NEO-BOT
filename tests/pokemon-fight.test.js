import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend } from './helpers.js';
import docStore from '../systems/database/docStore.js';
import * as pokemon from '../systems/pokemon/pokemonStore.js';
import { battleManager } from '../systems/pokemon/battleManager.js';
import fightCommand from '../commands/pokemon/fight.js';

const challenger = '212600001111';
const target = '212600002222';
const group = 'test-fight-identity@g.us';

before(async () => {
  await docStore.init(new MemoryBackend());
  await pokemon.loadPokemonData();
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[challenger] = { entries: [{ name: 'Pikachu', level: 20, dexId: 25 }] };
  collection[target] = { entries: [{ name: 'Eevee', level: 18, dexId: 133 }] };
  docStore.touch(pokemon.COLLECTION_NAME);
  battleManager.setBattleMessageSender(async () => {});
});

after(() => battleManager.deleteBattle(group));

const makeMessage = (number, mention, pushName) => ({
  chat: group,
  senderNumber: number,
  senderLid: '',
  senderJid: `${number}@s.whatsapp.net`,
  sender: `${number}@s.whatsapp.net`,
  mentions: mention ? [mention] : [],
  pushName,
  reply: async () => undefined
});

test('fight challenge mention resolves the target and the target can accept it', async () => {
  const targetLid = '3300000001';
  const sock = { signalRepository: { lidMapping: {
    getPNForLID: async () => `${target}@s.whatsapp.net`
  } } };
  const ctx = { command: 'fight', prefix: '.' };
  const replies = [];
  const challengeMessage = makeMessage(challenger, `${targetLid}@lid`, 'Challenger');
  challengeMessage.reply = async (text) => replies.push(String(text));
  await fightCommand.execute(sock, challengeMessage, ['@Target', 'Pikachu'], ctx);
  const acceptedMessage = makeMessage(target, `${challenger}@s.whatsapp.net`, 'Target');
  acceptedMessage.reply = async (text) => replies.push(String(text));
  await fightCommand.execute(sock, acceptedMessage, ['accept', '@Challenger', 'Eevee'], ctx);
  const battle = battleManager.getBattle(group);
  assert.ok(battle, replies.join('\n'));
  assert.equal(battle.fighter1.userId, challenger);
  assert.equal(battle.fighter2.userId, target);
});
