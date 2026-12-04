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
  assert.ok(sent.some((text) => /block the next attack/i.test(text)));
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
  assert.ok(sent.some((text) => /forfeited/i.test(text)));
});
