import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend } from './helpers.js';
const docStore = (await import('../systems/database/docStore.js')).default;
const economy = await import('../systems/economy/economyStore.js');
const pokemon = await import('../systems/pokemon/pokemonStore.js');
const { applyRareCandy } = await import('../systems/pokemon/actions.js');

before(async () => {
  await docStore.init(new MemoryBackend());
  await economy.loadEconomy();
});

test('Great Ball is consumed and its boost permits the seeded capture', async () => {
  const user = '212600009991';
  const wallet = economy.ensureAccount({ number: user, lid: user });
  wallet.pokeballs = 20;
  await economy.addInventoryItem(user, 'Great Ball', 1);
  await economy.addInventoryItem(user, 'Shiny Charm', 1);
  const spawn = await pokemon.forceSpawnPokemon('test-great-ball', 'Pikachu');
  assert.ok(spawn);
  spawn.announcedAt = Date.now() - 6_000;
  const oldRandom = Math.random;
  const rolls = [0.001, 0.005]; // catch succeeds; charm's 1/100 shiny roll succeeds
  Math.random = () => rolls.shift() ?? 0.5;
  try {
    const result = await pokemon.attemptCatch('test-great-ball', user, spawn.name, { ball: 'great' });
    assert.equal(result.success, true);
    assert.equal(result.ballName, 'Great Ball');
    assert.equal(result.remainingSelectedBalls, 0);
    assert.equal(result.pokemon.isShiny, true);
    assert.equal(wallet.pokeballs, 20);
    assert.equal((await economy.getInventory(user)).items.some((item) => item.itemName === 'Great Ball'), false);
  } finally {
    Math.random = oldRandom;
    pokemon.activeSpawns.delete('test-great-ball');
  }
});

test('Rare Candy increases one level and cannot be used on a listed Pokemon', async () => {
  const user = '212600009992';
  economy.ensureAccount({ number: user, lid: user });
  await economy.addInventoryItem(user, 'Rare Candy', 1);
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[user] = { entries: [{ name: 'Pikachu', level: 7, dexId: 25, userId: 'marketplace_listed' }] };
  docStore.touch(pokemon.COLLECTION_NAME);
  assert.deepEqual(await applyRareCandy(user, 'Pikachu'), { success: false, reason: 'no_pokemon' });
  collection[user].entries[0].userId = undefined;
  assert.equal((await applyRareCandy(user, 'Pikachu')).newLevel, 8);
  assert.equal((await economy.getInventory(user)).items.some((item) => item.itemName === 'Rare Candy'), false);
});

test('Net Ball receives its type bonus only for Water or Bug Pokémon', async () => {
  const user = '212600009993';
  const wallet = economy.ensureAccount({ number: user, lid: user });
  await economy.addInventoryItem(user, 'Net Ball', 1);
  const spawn = await pokemon.forceSpawnPokemon('test-net-ball', 'Squirtle');
  spawn.announcedAt = Date.now() - 6_000;
  const oldRandom = Math.random;
  const rolls = [0.99, 0.5];
  Math.random = () => rolls.shift() ?? 0.5;
  try {
    const result = await pokemon.attemptCatch('test-net-ball', user, spawn.name, { ball: 'net' });
    assert.equal(result.success, true);
    assert.equal(result.ballName, 'Net Ball');
  } finally {
    Math.random = oldRandom;
    pokemon.activeSpawns.delete('test-net-ball');
  }
});
