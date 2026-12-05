import test from 'node:test';
import assert from 'node:assert/strict';
import command, { calculateBaseStatTotal, getRankedPokemonCatalog } from '../commands/pokemon/pokerank.js';

test('power ranking covers spawnable Pokémon and sorts measured base stats ascending', async () => {
  const catalog = await getRankedPokemonCatalog();
  assert.ok(catalog.length > 0);
  assert.ok(catalog.every((pokemon) => pokemon.isSpawnable !== false));
  const unknown = catalog.filter((pokemon) => pokemon.baseStatTotal === null);
  const measured = catalog.filter((pokemon) => pokemon.baseStatTotal !== null);
  assert.ok(unknown.every((pokemon) => !pokemon.baseStats || !['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'].every((key) => Number.isFinite(Number(pokemon.baseStats[key])))));
  for (let i = 1; i < measured.length; i++) {
    assert.ok(measured[i - 1].baseStatTotal <= measured[i].baseStatTotal);
  }
  assert.equal(calculateBaseStatTotal({ baseStats: { hp: 45, atk: 49, def: 49, spAtk: 65, spDef: 65, speed: 45 } }), 318);
  assert.equal(calculateBaseStatTotal({ baseStats: { hp: 45 } }), null);
});

test('power ranking command returns the requested page and usage for invalid pages', async () => {
  let response = '';
  const message = { reply: async (text) => { response = text; return text; } };
  await command.execute(null, message, ['1']);
  const readable = response.replace(/[\u2066-\u2069]/g, '');
  assert.match(readable, /1\/\d+/);
  assert.match(response, /Wishiwashi/);
  assert.match(response, /مجموع الإحصاءات/);
  await command.execute(null, message, ['nope']);
  assert.match(response, /\.pokepower/);
});
