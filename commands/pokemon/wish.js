/**
 * Wish / gacha - Radiant Banner pulls with real Pokémon names
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  ensureAccount,
  getAccount,
  deductRadiantCrystals,
  addInventoryItem
} from '../../systems/economy/economyStore.js';
import docStore from '../../systems/database/docStore.js';
import { COLLECTION_NAME } from '../../systems/pokemon/constants.js';
import { getPokemonByDexId, ensurePokemonData } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

const COST_PER_WISH = 160;
const PITY_HARD = 90;

async function loadBanner() {
  try {
    const { default: b } = await import('../../data/pokemon_gacha_banner.json', { with: { type: 'json' } });
    return b;
  } catch {
    return {
      name: 'NEO Radiant Banner',
      featured5Star: 483,
      pool4Star: [3, 700, 197],
      pool3StarPool: [
        { itemName: 'Level Orb', chance: 50 },
        { itemName: 'Raid Pass', chance: 30 },
        { itemName: 'Enchanted Stardust', chance: 19 },
        { itemName: 'Dirty Diaper', chance: 1 }
      ]
    };
  }
}

function rollRarity(pity) {
  let rate5 = 0.006;
  if (pity >= 74) rate5 += (pity - 73) * 0.06;
  if (pity >= PITY_HARD - 1) rate5 = 1;
  const r = Math.random();
  if (r < rate5) return 5;
  if (r < rate5 + 0.051) return 4;
  return 3;
}

function resolveDex(dexId) {
  const p = getPokemonByDexId(dexId);
  if (p) return { name: p.name, dexId: p.id, cardImage: p.cardImage };
  return { name: `Dex#${dexId}`, dexId, cardImage: null };
}

export default {
  name: 'wish',
  aliases: ['gacha', 'radiant', 'pull'],
  category: 'games',
  description: 'Wish on the Radiant Banner. Usage: .wish [1-10] | .wish info',
  usage: '[1-10]|info',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    try {
      await ensurePokemonData();
    } catch (_) {}

    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const wallet = getAccount(who) || {};
    const banner = await loadBanner();

    const sub = (args[0] || '1').toLowerCase();
    if (sub === 'info' || sub === 'help') {
      const featured = resolveDex(banner.featured5Star);
      return message.reply(box(t('pokemon.wish.title'), [
        `🌠 *${banner.name}*`,
        t('pokemon.wish.featured', { name: featured.name }),
        t('pokemon.wish.cost', { cost: COST_PER_WISH }),
        t('pokemon.wish.pity', { limit: PITY_HARD }),
        '',
        t('pokemon.wish.crystals', { count: wallet.radiantCrystals || 0 }),
        t('pokemon.wish.pity_now', { count: wallet.wishPity || 0 }),
        '',
        t('pokemon.wish.ten', { prefix: ctx.prefix })
      ]));
    }

    let count = parseInt(sub, 10);
    if (isNaN(count) || count < 1) count = 1;
    if (count > 10) count = 10;

    const cost = COST_PER_WISH * count;
    const crystals = wallet.radiantCrystals || 0;
    if (crystals < cost) {
      return message.reply(box(t('pokemon.wish.not_enough.title'), [t('pokemon.wish.not_enough.body', { needed: cost, have: crystals })]));
    }

    const ded = await deductRadiantCrystals(userKey, cost);
    if (typeof ded === 'object' && ded.success === false) {
      return message.reply(box(t('pokemon.wish.failed.title'), [t('pokemon.wish.failed')]));
    }

    let pity = wallet.wishPity || 0;
    const results = [];
    const collection = await docStore.open(COLLECTION_NAME, () => ({}));
    if (!collection[userKey]) collection[userKey] = { entries: [] };

    for (let i = 0; i < count; i++) {
      pity += 1;
      const rarity = rollRarity(pity);
      if (rarity === 5) {
        pity = 0;
        const resolved = resolveDex(banner.featured5Star);
        collection[userKey].entries.push({
          name: resolved.name,
          level: 100,
          dexId: resolved.dexId,
          caughtAt: new Date().toISOString(),
          prestigeStamp: wallet.prestigeLevel || 0,
          fromGacha: true
        });
        results.push({ rarity: 5, text: `⭐⭐⭐⭐⭐ *${resolved.name}* (Lv.100)` });
      } else if (rarity === 4) {
        const pool = banner.pool4Star || [25];
        const dexId = pool[Math.floor(Math.random() * pool.length)];
        const resolved = resolveDex(dexId);
        collection[userKey].entries.push({
          name: resolved.name,
          level: 70,
          dexId: resolved.dexId,
          caughtAt: new Date().toISOString(),
          prestigeStamp: wallet.prestigeLevel || 0,
          fromGacha: true
        });
        results.push({ rarity: 4, text: `⭐⭐⭐⭐ *${resolved.name}* (Lv.70)` });
      } else {
        const pool = banner.pool3StarPool || [{ itemName: 'Level Orb', chance: 100 }];
        const total = pool.reduce((s, x) => s + (x.chance || 1), 0);
        let r = Math.random() * total;
        let itemName = 'Level Orb';
        for (const p of pool) {
          r -= p.chance || 1;
          if (r <= 0) {
            itemName = p.itemName;
            break;
          }
        }
        await addInventoryItem(userKey, itemName, 1);
        const itemKey = ({ 'Level Orb': 'level_orb', 'Raid Pass': 'raid_pass', 'Enchanted Stardust': 'stardust', 'Dirty Diaper': 'diaper' })[itemName];
        const displayItem = itemKey ? t(`pokemon.wish.item.${itemKey}`) : itemName;
        results.push({ rarity: 3, text: `⭐⭐⭐ ${displayItem} ×1` });
      }
    }

    wallet.wishPity = pity;
    docStore.touch('economy');
    docStore.touch(COLLECTION_NAME);

    await message.reply(box(t('pokemon.wish.results.title'), [
      t('pokemon.wish.pull', { count, cost }),
      t('pokemon.wish.pity_result', { count: pity }),
      '',
      ...results.map((r, i) => `${i + 1}. ${r.text}`)
    ]));
  }
};
