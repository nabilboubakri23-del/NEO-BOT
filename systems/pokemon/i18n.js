import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { getAccount } from '../economy/economyStore.js';
import { personKey, senderOf } from '../../utils/targets.js';

const localeDirectory = new URL('./locales/', import.meta.url);
const supportedLocales = new Set(['ar', 'en']);
const loadLocale = (locale) => JSON.parse(readFileSync(fileURLToPath(new URL(`${locale}.json`, localeDirectory)), 'utf8'));
const locales = Object.freeze({ ar: loadLocale('ar'), en: loadLocale('en') });
const defaultLocale = supportedLocales.has(String(process.env.POKEMON_LANGUAGE || '').toLowerCase())
  ? String(process.env.POKEMON_LANGUAGE).toLowerCase()
  : 'ar';

export function getPokemonLocale(message = null) {
  try {
    const sender = message ? senderOf(message) : null;
    const account = sender && personKey(sender) ? getAccount(sender) : null;
    const preferred = String(account?.pokemonLocale || message?.pokemonLocale || defaultLocale).toLowerCase();
    return supportedLocales.has(preferred) ? preferred : defaultLocale;
  } catch {
    return defaultLocale;
  }
}

export function translate(key, values = {}, locale = defaultLocale) {
  const selected = supportedLocales.has(String(locale).toLowerCase()) ? String(locale).toLowerCase() : defaultLocale;
  const template = locales[selected][key] ?? locales.en[key] ?? key;
  const source = String(template);
  return source.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, name, offset) => {
    const value = name.split('.').reduce((current, part) => current?.[part], values);
    if (value == null) return match;
    const rendered = String(value);
    const inCode = (source.slice(0, offset).match(/`/g) || []).length % 2 === 1;
    return selected === 'ar' && !inCode && /[A-Za-z0-9]/.test(rendered)
      ? `\u2068${rendered}\u2069`
      : rendered;
  });
}

export function translatorFor(message) {
  const locale = getPokemonLocale(message);
  return (key, values = {}) => translate(key, values, locale);
}

export function pokemonTypeName(type, locale = defaultLocale) {
  const key = `pokemon.type.${String(type || '').toLowerCase()}`;
  const translated = translate(key, {}, locale);
  return translated === key ? String(type || '') : translated;
}

export function pokemonItemName(item, locale = defaultLocale) {
  const raw = typeof item === 'object' && item !== null
    ? (item.id || item.itemName || item.displayName || item.name)
    : item;
  const id = String(raw || '').trim().toLowerCase();
  const key = `pokemon.item.display.${id.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
  const translated = translate(key, {}, locale);
  if (translated !== key) return translated;
  return typeof item === 'object' && item !== null ? (item.displayName || item.itemName || item.name || id) : String(raw || id);
}

export function pokemonItemDescription(item, locale = defaultLocale) {
  const raw = typeof item === 'object' && item !== null
    ? (item.id || item.itemName || item.displayName || item.name)
    : item;
  const id = String(raw || '').trim().toLowerCase();
  const key = `pokemon.item.description.${id.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
  const translated = translate(key, {}, locale);
  if (translated !== key) return translated;
  return typeof item === 'object' && item !== null ? (item.description || '') : '';
}

export function pokemonDescription(description, locale = defaultLocale) {
  const source = String(description || '').trim();
  if (!source) return '';
  const digest = createHash('sha256').update(source).digest('hex').slice(0, 16);
  const key = `pokemon.description.${digest}`;
  const translated = translate(key, {}, locale);
  return translated === key ? source : translated;
}

export function getDefaultPokemonLocale() {
  return defaultLocale;
}

export function getLocaleCatalog(locale) {
  return locales[ supportedLocales.has(locale) ? locale : defaultLocale ];
}
