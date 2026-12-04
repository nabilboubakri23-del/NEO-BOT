import { loadPokemonData } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';

const PAGE_SIZE = 10;
const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'];
let rankedCatalogCache = null;

export function calculateBaseStatTotal(pokemon) {
  const stats = pokemon?.baseStats;
  if (!stats || STAT_KEYS.some((key) => !Number.isFinite(Number(stats[key])))) return null;
  return STAT_KEYS.reduce((sum, key) => sum + Number(stats[key]), 0);
}

export async function getRankedPokemonCatalog() {
  if (rankedCatalogCache) return rankedCatalogCache;
  const data = await loadPokemonData();
  rankedCatalogCache = data
    .filter((pokemon) => pokemon.isSpawnable !== false)
    .map((pokemon) => ({ ...pokemon, baseStatTotal: calculateBaseStatTotal(pokemon) }))
    .sort((a, b) => {
      if (a.baseStatTotal === null && b.baseStatTotal !== null) return -1;
      if (a.baseStatTotal !== null && b.baseStatTotal === null) return 1;
      return (a.baseStatTotal ?? 0) - (b.baseStatTotal ?? 0) || a.name.localeCompare(b.name);
    });
  return rankedCatalogCache;
}

function shorten(text, maxLength = 100) {
  const clean = String(text || 'لا يتوفر وصف.').replace(/\s+/g, ' ').trim();
  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1).trimEnd()}…` : clean;
}

export default {
  name: 'pokepower',
  aliases: ['pokemonrank', 'pokerank'],
  category: 'games',
  description: 'عرض Pokémon المتاحة مرتبة من الأضعف إلى الأقوى حسب مجموع الإحصاءات الأساسية.',
  usage: '[رقم الصفحة]',
  async execute(sock, message, args) {
    const pageArg = args[0] || '1';
    if (!/^\d+$/.test(pageArg) || Number(pageArg) < 1) {
      return message.reply(box('ترتيب Pokémon', ['استخدم الأمر هكذا: `.pokepower [رقم الصفحة]`']));
    }

    const catalog = await getRankedPokemonCatalog();
    const pageSize = PAGE_SIZE;
    const totalPages = Math.ceil(catalog.length / pageSize);
    const page = Math.min(Number(pageArg), totalPages);
    const unrankedCount = catalog.filter((entry) => entry.baseStatTotal === null).length;
    const start = (page - 1) * pageSize;
    const entries = catalog.slice(start, start + pageSize);

    const lines = [
      `الصفحة *${page}/${totalPages}* · إجمالي المتاح: *${catalog.length}*`,
      'الترتيب حسب BST (مجموع HP والهجوم والدفاع والسرعة والإحصاءات الخاصة).',
      'التي لا تتوفر لها إحصاءات تظهر أولاً بعلامة (—) دون ترتيب قوة.',
      'BST مؤشر عام للقوة الأساسية ولا يضمن نتيجة المعركة؛ الأوصاف مأخوذة من بيانات اللعبة.',
      ''
    ];
    for (let i = 0; i < entries.length; i++) {
      const pokemon = entries[i];
      const rank = pokemon.baseStatTotal === null
        ? '—'
        : start + i - unrankedCount + 1;
      const score = pokemon.baseStatTotal === null ? 'غير متاح' : pokemon.baseStatTotal;
      const types = Array.isArray(pokemon.types) && pokemon.types.length ? ` · ${pokemon.types.join('/')}` : '';
      lines.push(`*${rank === '—' ? rank : `${rank}.`} ${pokemon.name}* — BST: *${score}*${types}`);
      lines.push(`_${shorten(pokemon.description)}_`);
      if (i < entries.length - 1) lines.push('');
    }
    lines.push('', `للمتابعة: .pokepower ${Math.min(page + 1, totalPages)}`);
    if (page > 1) lines.push(`للعودة: .pokepower ${page - 1}`);
    return message.reply(box('ترتيب Pokémon: الأضعف إلى الأقوى', lines));
  }
};
