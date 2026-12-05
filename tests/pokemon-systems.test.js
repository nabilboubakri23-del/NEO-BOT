import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPokemonData, getStaticData, getPokemonByDexId, getDexId } from '../systems/pokemon/pokemonStore.js';
import { battleManager, pendingInputs } from '../systems/pokemon/battleManager.js';

const fighter = (userId, pokemonName) => ({
  userId, name: pokemonName, pokemonName, level: 25, types: ['Normal'],
  baseStats: { hp: 60 }, attacks: [], maxHp: 100
});

test('pokemon dataset loads once and exposes indexed name/id lookup', async () => {
  const [a, b] = await Promise.all([loadPokemonData(), loadPokemonData()]);
  assert.equal(a, b);
  const pikachu = getStaticData('pikachu');
  assert.ok(pikachu?.id);
  assert.equal(getPokemonByDexId(pikachu.id), pikachu);
  assert.equal(await getDexId('Pikachu'), pikachu.id);
  assert.equal(await getDexId('not-a-pokemon'), 0);
});

test('battle manager starts a prompt, filters users, applies defense, and clears on forfeit', async () => {
  const sent = [];
  battleManager.setBattleMessageSender(async (_group, text) => sent.push(text));
  const battle = battleManager.createBattle('test-pokemon-battle', fighter('player-a', 'Pikachu'), fighter('player-b', 'Eevee'));
  await battleManager.startBattle(battle);
  assert.ok(pendingInputs.has(battle.groupId));
  const currentId = (battle.turn === 1 ? battle.fighter1 : battle.fighter2).userId;
  assert.equal(battleManager.handleBattleInput(battle.groupId, 'stranger', '.defence').handled, false);
  assert.equal(battleManager.handleBattleInput(battle.groupId, currentId, '.defence').handled, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(sent.some((text) => /لصد الهجوم التالي/.test(text)));
  assert.ok(pendingInputs.has(battle.groupId));
  battleManager.deleteBattle(battle.groupId);
  assert.equal(pendingInputs.has(battle.groupId), false);
  assert.equal(battleManager.getBattle(battle.groupId), null);
});

test('battle timeout is a forfeit, not a free turn', async () => {
  const sent = [];
  battleManager.setBattleMessageSender(async (_group, text) => sent.push(text));
  const battle = battleManager.createBattle('test-timeout-battle', fighter('a', 'Pikachu'), fighter('b', 'Eevee'));
  const active = battle.turn === 1 ? battle.fighter1 : battle.fighter2;
  const result = await battleManager.processBattleTurn(battle.groupId, { type: 'timeout' });
  assert.equal(result.ended, true);
  assert.equal(result.reason, 'timeout');
  assert.equal(result.loser.userId, active.userId);
  assert.equal(battleManager.getBattle(battle.groupId), null);
  assert.ok(sent.some((text) => /انسحب/.test(text)));
});


test('prefixed battle controls are routed before ordinary command handling', async () => {
  const { dispatchBattleControl } = await import('../systems/pokemon/battleInput.js');
  const calls = [];
  const manager = { handleBattleInput: (...args) => { calls.push(args); return { handled: true }; } };
  const message = {
    isGroup: true, chat: 'group@g.us', sender: '212600000123@s.whatsapp.net',
    senderJid: '212600000123@s.whatsapp.net', senderNumber: '212600000123',
    text: '.attack Thunderbolt'
  };
  assert.deepEqual(dispatchBattleControl(message, manager), { handled: true });
  assert.deepEqual(calls, [['group@g.us', '212600000123', '.attack Thunderbolt']]);
  assert.deepEqual(dispatchBattleControl({ ...message, personKey: '', senderNumber: '', senderLid: '3300000001', identity: { lid: '3300000001' } }, manager), { handled: true });
  assert.deepEqual(calls[1], ['group@g.us', '3300000001', '.attack Thunderbolt']);
  assert.deepEqual(dispatchBattleControl({ ...message, isGroup: false }, manager), { handled: false });
  assert.equal(calls.length, 2);
});


test('the routed .attack advances the battle turn through Battle Manager', async () => {
  const { dispatchBattleControl } = await import('../systems/pokemon/battleInput.js');
  const battle = battleManager.createBattle('test-routed-attack', fighter('212600000201', 'Pikachu'), fighter('212600000202', 'Eevee'));
  // This test covers input routing and turn advancement, not damage or knockouts.
  battle.fighter1.maxHp = battle.fighter1.hp = 1_000_000;
  battle.fighter2.maxHp = battle.fighter2.hp = 1_000_000;
  await battleManager.startBattle(battle);
  const current = battle.turn === 1 ? battle.fighter1 : battle.fighter2;
  const move = getStaticData(current.pokemonName || current.name).attacks.find((candidate) => candidate.power > 0);
  assert.ok(move);
  const result = dispatchBattleControl({
    isGroup: true, chat: battle.groupId, sender: `${current.userId}@s.whatsapp.net`,
    senderNumber: current.userId, text: `.attack ${move.name}`
  }, battleManager);
  assert.equal(result.handled, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(battleManager.getBattle(battle.groupId).round, 2);
  battleManager.deleteBattle(battle.groupId);
});

test('the routed .defence applies protection and advances the turn', async () => {
  const { dispatchBattleControl } = await import('../systems/pokemon/battleInput.js');
  const battle = battleManager.createBattle('test-routed-defence', fighter('212600000301', 'Pikachu'), fighter('212600000302', 'Eevee'));
  await battleManager.startBattle(battle);
  const turn = battle.turn;
  const current = turn === 1 ? battle.fighter1 : battle.fighter2;
  const result = dispatchBattleControl({
    isGroup: true, chat: battle.groupId, sender: `${current.userId}@s.whatsapp.net`,
    senderNumber: current.userId, text: '.defence'
  }, battleManager);
  assert.equal(result.handled, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(battle.defending[turn], true);
  assert.equal(battleManager.getBattle(battle.groupId).turn, turn === 1 ? 2 : 1);
  battleManager.deleteBattle(battle.groupId);
});

test('a damaging move ends the battle when the opponent HP reaches zero', async () => {
  const groupId = 'test-battle-hp-zero';
  const battle = battleManager.createBattle(groupId, fighter('hp-a', 'Pikachu'), fighter('hp-b', 'Eevee'));
  battle.turn = 1;
  battle.fighter2.hp = 1;
  const move = getStaticData('Pikachu').attacks.find((candidate) => candidate.power > 0);
  const oldRandom = Math.random;
  Math.random = () => 0.5;
  try {
    const result = await battleManager.processBattleTurn(groupId, { type: 'attack', moveName: move.name });
    assert.equal(result.ended, true);
    assert.equal(result.loser.hp, 0);
    assert.equal(battleManager.getBattle(groupId), null);
  } finally {
    Math.random = oldRandom;
    battleManager.deleteBattle(groupId);
  }
});
