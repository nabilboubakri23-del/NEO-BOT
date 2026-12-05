import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultPokemonLocale,
  getLocaleCatalog,
  pokemonDescription,
  translate
} from '../systems/pokemon/i18n.js';
import pokemonCommand from '../commands/pokemon/pokemon.js';
import pokeuseCommand from '../commands/pokemon/pokeuse.js';
import { loadEconomy } from '../systems/economy/economyStore.js';

const placeholderNames = (value) => new Set(
  [...String(value).matchAll(/{{\s*([\w.]+)\s*}}/g)].map((match) => match[1])
);

test('Pokémon locale catalogs have matching keys and template variables', () => {
  const ar = getLocaleCatalog('ar');
  const en = getLocaleCatalog('en');
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    assert.deepEqual(placeholderNames(ar[key]), placeholderNames(en[key]), `placeholder mismatch: ${key}`);
  }
});

test('Prestige is bilingual in both locales while Omega keeps its original name', () => {
  const ar = getLocaleCatalog('ar');
  const en = getLocaleCatalog('en');
  assert.match(ar['pokemon.profile.prestige'], /الهيبة \(Prestige\)/);
  assert.match(en['pokemon.profile.prestige'], /Prestige \(الهيبة\)/);
  assert.match(ar['pokemon.shop.title.omega'], /OMEGA/);
  assert.match(en['pokemon.shop.title.omega'], /OMEGA/);
});

test('Arabic is the default Pokémon language unless explicitly configured otherwise', () => {
  const configured = String(process.env.POKEMON_LANGUAGE || '').toLowerCase();
  assert.equal(getDefaultPokemonLocale(), ['ar', 'en'].includes(configured) ? configured : 'ar');
});

test('spawn translations preserve template variables in Arabic and English', () => {
  const values = { name: 'Pikachu', prefix: '.' };
  const arabic = translate('pokemon.spawn.standard', values, 'ar');
  const english = translate('pokemon.spawn.standard', values, 'en');
  assert.match(arabic, /ظهر بوكيمون بري/);
  assert.match(arabic, /Pikachu/);
  assert.match(english, /wild Pikachu appeared/i);
  assert.match(arabic, /\.catch Pikachu/);
  assert.match(english, /\.catch Pikachu/);
});

test('Arabic translations isolate Latin names but keep command arguments copyable', () => {
  const arabic = translate('pokemon.main.details.not_found', { trainer: 'Alex', pokemon: 'Pikachu' }, 'ar');
  assert.match(arabic, /\u2068Alex\u2069/);
  assert.match(arabic, /\u2068Pikachu\u2069/);
  const spawn = translate('pokemon.spawn.standard', { name: 'Pikachu', prefix: '.' }, 'ar');
  assert.match(spawn, /`\.catch Pikachu`/);
  assert.doesNotMatch(spawn, /`\.catch \u2068Pikachu\u2069`/);
});

test('Pokédex descriptions are localized without changing the source text', () => {
  const source = 'While it is young, it uses the nutrients that are stored in the seed on its back in order to grow.';
  assert.match(pokemonDescription(source, 'ar'), /ما دام صغيرًا/);
  assert.equal(pokemonDescription(source, 'en'), source);
});

test('a missing Arabic entry falls back to the English catalog', () => {
  const ar = getLocaleCatalog('ar');
  const key = 'pokemon.language.current';
  const saved = ar[key];
  try {
    delete ar[key];
    assert.equal(translate(key, {}, 'ar'), getLocaleCatalog('en')[key]);
  } finally {
    ar[key] = saved;
  }
});

test('main Pokémon help follows the selected player language', async () => {
  let reply = '';
  const message = {
    pokemonLocale: 'ar',
    reply: async (text) => { reply = String(text); }
  };
  await pokemonCommand.execute(null, message, [], { prefix: '.', command: 'pokemon' });
  assert.match(reply, /الأوامر وطريقة استخدامها/);

  message.pokemonLocale = 'en';
  await pokemonCommand.execute(null, message, [], { prefix: '.', command: 'pokemon' });
  assert.match(reply, /Commands & how to use them/);
});

test('pokeuse accepts Arabic item display names without changing item identifiers', async () => {
  await loadEconomy();
  let reply = '';
  const testNumber = String(Date.now()).slice(-10);
  const message = {
    sender: `${testNumber}@s.whatsapp.net`,
    senderNumber: testNumber,
    chat: 'pokemon-i18n-test@g.us',
    pokemonLocale: 'ar',
    reply: async (text) => { reply = String(text); }
  };
  await pokeuseCommand.execute(null, message, ['جوهرة مستوى', 'Pikachu'], { prefix: '.' });
  assert.match(reply, /جوهرة مستوى/);
  assert.doesNotMatch(reply, /عنصر غير معروف/);

  message.pokemonLocale = 'en';
  await pokeuseCommand.execute(null, message, ['جوهرة مستوى', 'Pikachu'], { prefix: '.' });
  assert.match(reply, /LEVEL ORB/);
  assert.doesNotMatch(reply, /Unknown Item/);
});
