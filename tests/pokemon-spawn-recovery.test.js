import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend } from './helpers.js';
import docStore from '../systems/database/docStore.js';
import * as pokemon from '../systems/pokemon/pokemonStore.js';

const group = 'test-restored-spawn@g.us';

test('a persisted active spawn is restored as unannounced for reconnect announcement', async () => {
  await docStore.init(new MemoryBackend());
  const states = await docStore.open('pokemon_active_spawns', () => ({}));
  states[group] = {
    name: 'Pikachu', level: 12, dexId: 25, createdAt: Date.now() - 30_000,
    announcedAt: Date.now() - 30_000, expiresAt: Date.now() + 60_000,
    cardImage: null, types: ['Electric']
  };
  docStore.touch('pokemon_active_spawns');
  await pokemon.loadPokemonData();
  const restored = pokemon.getActiveSpawn(group);
  assert.ok(restored);
  assert.equal(restored.announcedAt, null);
  assert.ok(pokemon.getUnannouncedSpawns().some(([groupId, spawn]) => groupId === group && spawn === restored));
  pokemon.activeSpawns.delete(group);
});
