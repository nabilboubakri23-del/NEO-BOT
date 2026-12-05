import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend } from './helpers.js';
import docStore from '../systems/database/docStore.js';
import * as pokemon from '../systems/pokemon/pokemonStore.js';
import { battleManager } from '../systems/pokemon/battleManager.js';
import { loadEconomy, getAccount, ensureAccount } from '../systems/economy/economyStore.js';
import { loadXp } from '../systems/xp/xpStore.js';
import fightCommand from '../commands/pokemon/fight.js';

const challenger = '212600001111';
const target = '212600002222';
const group = 'test-fight-identity@g.us';

before(async () => {
  await docStore.init(new MemoryBackend());
  await pokemon.loadPokemonData();
  await loadEconomy();
  await loadXp();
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
  assert.equal(battle.rewardEligible, true);

  const originalRandom = Math.random;
  try {
    Math.random = () => 0;
    const winner = battle.turn === 1 ? battle.fighter1 : battle.fighter2;
    const loser = battle.turn === 1 ? battle.fighter2 : battle.fighter1;
    loser.hp = 1;
    const move = pokemon.getStaticData(winner.pokemonName).attacks.find((entry) => entry.power > 0);
    const result = await battleManager.processBattleTurn(group, { type: 'attack', moveName: move.name });
    assert.equal(result.reason, 'knockout');

    const winnerAccount = getAccount({ number: winner.userId, lid: winner.userId });
    const loserAccount = getAccount({ number: loser.userId, lid: loser.userId });
    assert.ok(winnerAccount.coins > 0);
    assert.equal(winnerAccount.wins, 1);
    assert.ok(winnerAccount.inventory.some((item) => /rare candy/i.test(item.itemName) && item.quantity === 1));
    assert.equal(loserAccount?.coins || 0, 0);
    assert.equal(loserAccount?.inventory?.length || 0, 0);
  } finally {
    Math.random = originalRandom;
  }
});

test('a trainer below level 10 cannot accept a challenge from a trainer above level 20', async () => {
  const beginner = '212600003333';
  const veteran = '212600004444';
  const beginnerGroup = 'test-fight-beginner-protection@g.us';
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[beginner] = { entries: [{ name: 'Charmander', level: 30, dexId: 4 }] };
  collection[veteran] = { entries: [{ name: 'Snorlax', level: 30, dexId: 143 }] };
  docStore.touch(pokemon.COLLECTION_NAME);
  ensureAccount({ number: beginner, lid: beginner }).xp = 500;
  ensureAccount({ number: veteran, lid: veteran }).xp = 25000;

  const sock = { signalRepository: { lidMapping: {
    getPNForLID: async () => `${veteran}@s.whatsapp.net`
  } } };
  const ctx = { command: 'fight', prefix: '.' };
  const replies = [];
  const challengeMessage = makeMessage(beginner, `${veteran}@lid`, 'Beginner');
  challengeMessage.chat = beginnerGroup;
  challengeMessage.reply = async (text) => replies.push(String(text));
  await fightCommand.execute(sock, challengeMessage, ['@Veteran', 'Charmander'], ctx);

  const acceptedMessage = makeMessage(veteran, `${beginner}@s.whatsapp.net`, 'Veteran');
  acceptedMessage.chat = beginnerGroup;
  acceptedMessage.reply = async (text) => replies.push(String(text));
  await fightCommand.execute(sock, acceptedMessage, ['accept', '@Beginner', 'Snorlax'], ctx);

  assert.match(replies.join('\n'), /حماية المبتدئ|Beginner Protection/);
  assert.equal(battleManager.getBattle(beginnerGroup), null);
});
