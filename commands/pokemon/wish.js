/**
 * Wish / gacha - simplified Radiant Banner pulls
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  ensureAccount,
  getAccount,
  deductRadiantCrystals,
  addInventoryItem,
  getRadiantCrystals
} from '../../systems/economy/economyStore.js';
import docStore from '../../systems/database/docStore.js';
import { COLLECTION_NAME } from '../../systems/pokemon/constants.js';
import { getStaticData, getDexId } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';

const COST_PER_WISH = 160; // crystals
const PITY_HARD = 90;

async function loadBanner() {
  try {
    const { default: b } = await import('../../data/pokemon_gacha_banner.json');
    return b;
  } catch {
    return {
      name: 'NEO Radiant Banner',
      featured5Star: 25, // Pikachu fallback dex-ish
      pool4Star: [6, 3, 133],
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
  // soft pity from 74
  let rate5 = 0.006;
  if (pity >= 74) rate5 += (pity - 73) * 0.06;
  if (pity >= PITY_HARD - 1) rate5 = 1;
  const r = Math.random();
  if (r < rate5) return 5;
  if (r < rate5 + 0.051) return 4;
  return 3;
}

export default {
  name: 'wish',
  aliases: ['gacha', 'radiant', 'pull'],
  category: 'games',
  description: 'Wish on the Radiant Banner. Usage: .wish [1-10] | .wish info',
  usage: '[1-10]|info',
  scope: 'both',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const wallet = getAccount(who) || {};
    const banner = await loadBanner();

    const sub = (args[0] || '1').toLowerCase();
    if (sub === 'info' || sub === 'help') {
      return message.reply(box('RADIANT BANNER', [
        `🌠 *${banner.name}*`,
        `💎 Cost: *${COST_PER_WISH}* crystals / wish`,
        `🎯 Soft pity 74 · Hard pity ${PITY_HARD}`,
        '⭐⭐⭐⭐⭐ Featured / ⭐⭐⭐⭐ pool / ⭐⭐⭐ items',
        '',
        `Your crystals: *${wallet.radiantCrystals || 0}*`,
        `Pity: *${wallet.wishPity || 0}*`,
        '',
        `\`${ctx.prefix}wish 10\` for a 10-pull`
      ]));
    }

    let count = parseInt(sub, 10);
    if (isNaN(count) || count < 1) count = 1;
    if (count > 10) count = 10;

    const cost = COST_PER_WISH * count;
    const crystals = wallet.radiantCrystals || 0;
    if (crystals < cost) {
      return message.reply(box('Not Enough Crystals', [
        `Need *${cost}*, have *${crystals}*.`,
        '_Catch Legendaries/Mythicals or win raids to earn crystals._'
      ]));
    }

    const ded = await deductRadiantCrystals(userKey, cost);
    if (!ded.success) {
      return message.reply(box('Wish Failed', ['❌ Could not deduct crystals.']));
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
        // Featured / random legendary-ish by dex id
        const dexId = banner.featured5Star;
        let name = `Featured#${dexId}`;
        const staticData = getStaticData(String(dexId)) || null;
        // try resolve by scanning - getStaticData expects name; fallback name
        const entryName = staticData?.name || name;
        const level = 100;
        collection[userKey].entries.push({
          name: entryName,
          level,
          dexId: staticData?.id || dexId,
          caughtAt: new Date().toISOString(),
          prestigeStamp: wallet.prestigeLevel || 0,
          fromGacha: true
        });
        results.push({ rarity: 5, text: `⭐⭐⭐⭐⭐ *${entryName}* (Lv.100)` });
      } else if (rarity === 4) {
        const pool = banner.pool4Star || [25];
        const dexId = pool[Math.floor(Math.random() * pool.length)];
        const entryName = `4★#${dexId}`;
        collection[userKey].entries.push({
          name: entryName,
          level: 70,
          dexId,
          caughtAt: new Date().toISOString(),
          prestigeStamp: wallet.prestigeLevel || 0,
          fromGacha: true
        });
        results.push({ rarity: 4, text: `⭐⭐⭐⭐ *${entryName}* (Lv.70)` });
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
        results.push({ rarity: 3, text: `⭐⭐⭐ ${itemName} ×1` });
      }
    }

    wallet.wishPity = pity;
    docStore.touch('economy');
    docStore.touch(COLLECTION_NAME);

    const lines = [
      `🌠 *${count} Wish${count > 1 ? 'es' : ''}* (−${cost} 💎)`,
      `Pity now: *${pity}*`,
      '',
      ...results.map((r, i) => `${i + 1}. ${r.text}`)
    ];

    await message.reply(box('WISH RESULTS', lines));
  }
};
