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


test('an active spawn cannot be replaced by ordinary counting or a forced spawn', async () => {
  const group = 'test-active-spawn-protection';
  const spawn = await pokemon.forceSpawnPokemon(group, 'Pikachu');
  assert.ok(spawn);
  assert.equal(await pokemon.forceSpawnPokemon(group, 'Eevee'), null);
  for (let i = 0; i < 25; i++) await pokemon.countMessage(group);
  assert.equal(pokemon.getActiveSpawn(group), spawn);
  pokemon.activeSpawns.delete(group);
});

test('an unannounced restored spawn rejects capture without applying Pokelock', async () => {
  const group = 'test-unannounced-spawn';
  const user = '212600009994';
  economy.ensureAccount({ number: user, lid: user }).pokeballs = 2;
  const spawn = await pokemon.forceSpawnPokemon(group, 'Pikachu');
  assert.ok(spawn);
  assert.equal(spawn.announcedAt, null);
  const result = await pokemon.attemptCatch(group, user, spawn.name);
  assert.equal(result.reason, 'spawn_not_announced');
  assert.equal(pokemon.isPokelocked(user), false);
  pokemon.activeSpawns.delete(group);
});

test('two simultaneous catches for one spawn yield at most one Pokémon and reward', async () => {
  const group = 'test-concurrent-catches';
  const userA = '212600009995';
  const userB = '212600009996';
  const walletA = economy.ensureAccount({ number: userA, lid: userA });
  const walletB = economy.ensureAccount({ number: userB, lid: userB });
  walletA.pokeballs = 1;
  walletB.pokeballs = 1;
  const spawn = await pokemon.forceSpawnPokemon(group, 'Pikachu');
  assert.ok(spawn);
  spawn.announcedAt = Date.now() - 10_000;
  const oldRandom = Math.random;
  Math.random = () => 0;
  try {
    const results = await Promise.all([
      pokemon.attemptCatch(group, userA, spawn.name),
      pokemon.attemptCatch(group, userB, spawn.name)
    ]);
    assert.equal(results.filter((result) => result.success).length, 1);
    const winner = results[0].success ? userA : userB;
    assert.equal((await pokemon.getPokemonDetails(winner, 'Pikachu')).entries.length, 1);
    assert.equal(results.filter((result) => result.reason === 'no_spawn').length, 1);
  } finally {
    Math.random = oldRandom;
    pokemon.activeSpawns.delete(group);
  }
});

test('simultaneous marketplace purchases transfer one listing only once', async () => {
  const seller = '212600009997';
  const buyerA = '212600009998';
  const buyerB = '212600009999';
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[seller] = { entries: [{ name: 'Eevee', level: 12, dexId: 133 }] };
  docStore.touch(pokemon.COLLECTION_NAME);
  economy.ensureAccount({ number: buyerA, lid: buyerA }).coins = 5000;
  economy.ensureAccount({ number: buyerB, lid: buyerB }).coins = 5000;
  economy.ensureAccount({ number: seller, lid: seller }).coins = 0;
  const listing = await pokemon.sellPokemon(seller, 1000, 'Eevee');
  assert.equal(listing.success, true);
  const results = await Promise.all([
    pokemon.buyPokemon(buyerA, seller, 'Eevee'),
    pokemon.buyPokemon(buyerB, seller, 'Eevee')
  ]);
  assert.equal(results.filter((result) => result.success).length, 1);
  const finalCollection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  assert.equal(finalCollection[seller].entries.length, 0);
  const winner = results[0].success ? buyerA : buyerB;
  assert.equal((await pokemon.getPokemonDetails(winner, 'Eevee')).entries.length, 1);
  assert.equal(economy.ensureAccount({ number: seller, lid: seller }).coins, 1000);
  const listings = await docStore.open(pokemon.LISTINGS_NAME, () => ({}));
  assert.equal(listings[listing.listingId], undefined);
});

test('an underfunded marketplace buyer leaves the Pokémon listed and keeps their balance', async () => {
  const seller = '2126000099100';
  const buyer = '2126000099101';
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[seller] = { entries: [{ name: 'Meowth', level: 4, dexId: 52 }] };
  docStore.touch(pokemon.COLLECTION_NAME);
  economy.ensureAccount({ number: seller, lid: seller }).coins = 0;
  const wallet = economy.ensureAccount({ number: buyer, lid: buyer });
  wallet.coins = 1179;
  const listing = await pokemon.sellPokemon(seller, 1000, 'Meowth');
  const result = await pokemon.buyPokemon(buyer, seller, 'Meowth');
  assert.equal(result.reason, 'insufficient_coins');
  assert.equal(wallet.coins, 1179);
  const finalCollection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  assert.equal(finalCollection[seller].entries[0].userId, 'marketplace_listed');
  const listings = await docStore.open(pokemon.LISTINGS_NAME, () => ({}));
  assert.ok(listings[listing.listingId]);
});


test('concurrent Prestige requests revalidate requirements and spend only once', async () => {
  const user = '2126000099102';
  const wallet = economy.ensureAccount({ number: user, lid: user });
  wallet.prestigeLevel = 0;
  wallet.coins = economy.getPrestigeRequirements(0).minCoins;
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[user] = { entries: Array.from({ length: 100 }, (_, index) => ({
    name: index % 2 ? 'Pikachu' : 'Eevee', level: index < 20 ? 100 : 1, dexId: index + 1
  })) };
  docStore.touch(pokemon.COLLECTION_NAME);
  const { performPrestige } = await import('../systems/pokemon/actions.js');
  const results = await Promise.all([performPrestige(user), performPrestige(user)]);
  assert.equal(results.filter((result) => result.success).length, 1);
  assert.equal(wallet.prestigeLevel, 1);
  assert.equal(wallet.coins, 0);
});

test('concurrent Omega requests revalidate currency and progress under the user lock', async () => {
  const user = '2126000099103';
  const wallet = economy.ensureAccount({ number: user, lid: user });
  wallet.prestigeLevel = 50;
  wallet.omegaLevel = 0;
  wallet.coins = economy.getOmegaRequirements(0).minCoins;
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[user] = { entries: Array.from({ length: 1200 }, (_, index) => ({
    name: index % 2 ? 'Pikachu' : 'Eevee', level: 1100, dexId: index + 1
  })) };
  docStore.touch(pokemon.COLLECTION_NAME);
  const { performOmega } = await import('../systems/pokemon/progression.js');
  const results = await Promise.all([performOmega(user), performOmega(user)]);
  assert.equal(results.filter((result) => result.success).length, 1);
  assert.equal(wallet.omegaLevel, 1);
  assert.equal(wallet.coins, 0);
});

test('Omega eligibility enforces the minimum count and level of owned Pokémon', async () => {
  const user = '2126000099108';
  const wallet = economy.ensureAccount({ number: user, lid: user });
  wallet.prestigeLevel = 50;
  wallet.omegaLevel = 0;
  wallet.coins = economy.getOmegaRequirements(0).minCoins;
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  const entries = Array.from({ length: 1200 }, (_, index) => ({
    name: index % 2 ? 'Pikachu' : 'Eevee', level: 1099, dexId: index + 1
  }));
  collection[user] = { entries };
  docStore.touch(pokemon.COLLECTION_NAME);
  const { checkOmegaEligibility } = await import('../systems/pokemon/progression.js');
  entries.pop();
  const underCount = await checkOmegaEligibility(user);
  assert.equal(underCount.eligible, false);
  assert.equal(underCount.reason, 'insufficient_total_pokemon');
  entries.push({ name: 'Bulbasaur', level: 1099, dexId: 1_000_001 });
  const underLevel = await checkOmegaEligibility(user);
  assert.equal(underLevel.eligible, false);
  assert.equal(underLevel.reason, 'insufficient_leveled');
  collection[user].entries[0].level = 1100;
  const eligible = await checkOmegaEligibility(user);
  assert.equal(eligible.eligible, false);
  assert.equal(eligible.reason, 'insufficient_leveled');
  for (const entry of collection[user].entries.slice(0, 50)) entry.level = 1100;
  const exact = await checkOmegaEligibility(user);
  assert.equal(exact.eligible, true);
});


test('a Pokémon gift moves exactly one owned entry to the recipient', async () => {
  const sender = '2126000099104';
  const recipient = '2126000099105';
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[sender] = { entries: [{ name: 'Vulpix', level: 9, dexId: 37 }] };
  docStore.touch(pokemon.COLLECTION_NAME);
  const result = await pokemon.giftPokemon(sender, recipient, 'Vulpix');
  assert.equal(result.success, true);
  assert.equal(collection[sender].entries.length, 0);
  assert.equal(collection[recipient].entries.length, 1);
  assert.equal(collection[recipient].entries[0].name, 'Vulpix');
});

test('concurrent Rare Candy use consumes one item and applies one level', async () => {
  const user = '2126000099106';
  economy.ensureAccount({ number: user, lid: user });
  await economy.addInventoryItem(user, 'Rare Candy', 1);
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[user] = { entries: [{ name: 'Psyduck', level: 10, dexId: 54 }] };
  docStore.touch(pokemon.COLLECTION_NAME);
  const results = await Promise.all([
    applyRareCandy(user, 'Psyduck'),
    applyRareCandy(user, 'Psyduck')
  ]);
  assert.equal(results.filter((result) => result.success).length, 1);
  assert.equal(collection[user].entries[0].level, 11);
  assert.equal((await economy.getInventory(user)).items.some((item) => item.itemName === 'Rare Candy'), false);
});


test('marketplace-listed Pokémon do not count toward Prestige eligibility', async () => {
  const user = '2126000099107';
  const wallet = economy.ensureAccount({ number: user, lid: user });
  wallet.prestigeLevel = 0;
  wallet.coins = 10_000_000;
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[user] = { entries: Array.from({ length: 100 }, () => ({
    name: 'Pikachu', level: 100, userId: 'marketplace_listed'
  })) };
  docStore.touch(pokemon.COLLECTION_NAME);
  const { checkPrestigeEligibility } = await import('../systems/pokemon/actions.js');
  const result = await checkPrestigeEligibility(user);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'insufficient_dex');
  assert.equal(result.have, 0);
});


test('Omega command reports the incremented level returned by the progression system', async () => {
  const user = '2126000099109';
  const wallet = economy.ensureAccount({ number: user, lid: user });
  wallet.prestigeLevel = 50;
  wallet.omegaLevel = 0;
  wallet.coins = economy.getOmegaRequirements(0).minCoins;
  const collection = await docStore.open(pokemon.COLLECTION_NAME, () => ({}));
  collection[user] = { entries: Array.from({ length: 1200 }, (_, index) => ({
    name: index % 2 ? 'Pikachu' : 'Eevee', level: index < 50 ? 1100 : 1, dexId: index + 1
  })) };
  docStore.touch(pokemon.COLLECTION_NAME);
  const omegaCommand = (await import('../commands/pokemon/omega.js')).default;
  let reply = '';
  await omegaCommand.execute({}, {
    senderNumber: user, senderLid: '', senderJid: `${user}@s.whatsapp.net`,
    pushName: 'Omega Tester', reply: async (text) => { reply = String(text); }
  }, ['confirm'], { prefix: '.', command: 'omega' });
  assert.match(reply.replace(/[\u2066-\u2069]/g, ''), /مستوى Omega: \*1\*/);
});
