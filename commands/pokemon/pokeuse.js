/**
 * Use inventory items on Pokémon / self / others
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  getMarketCatalog,
  getOmegaMarketCatalog,
  getInventory,
  ensureAccount,
  checkSummonCooldown,
  recordSummonUsage,
  removeInventoryItem,
  addInventoryItem
} from '../../systems/economy/economyStore.js';
import {
  applyLevelOrb,
  applyEnchantedStardust,
  applyDirtyDiaper,
  applyLiterallyKaren,
  applyEnchantedWand,
  getSummonedSpawn,
  summonPokemon
} from '../../systems/pokemon/actions.js';
import { getStaticData } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import config from '../../config/config.js';

function matchItem(argStr) {
  const lower = argStr.toLowerCase().trim();
  const catalog = { ...getMarketCatalog(), ...getOmegaMarketCatalog() };
  let best = null;
  let bestLen = 0;
  let target = '';

  for (const [id, details] of Object.entries(catalog)) {
    const candidates = [id, details.displayName, ...(details.aliases || [])]
      .filter(Boolean)
      .map((c) => String(c).toLowerCase());
    for (const cand of candidates) {
      if (lower === cand && cand.length > bestLen) {
        bestLen = cand.length;
        best = { id, ...details };
        target = '';
      } else if (lower.startsWith(cand + ' ') && cand.length > bestLen) {
        bestLen = cand.length;
        best = { id, ...details };
        target = argStr.slice(cand.length).trim();
      }
    }
  }
  return { item: best, target };
}

export default {
  name: 'pokeuse',
  aliases: ['useitem', 'baguse', 'itemuse'],
  category: 'games',
  description: 'Use an inventory item. Usage: .pokeuse <item> [target]',
  usage: '<item> [pokemon|@user]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const name = message.pushName || 'Trainer';
    const argStr = args.join(' ').trim();

    if (!argStr) {
      return message.reply(box('POKEUSE', [
        `📝 Usage: \`${ctx.prefix}pokeuse <item> [target]\``,
        '',
        'Examples:',
        `• \`${ctx.prefix}pokeuse level orb Pikachu\``,
        `• \`${ctx.prefix}pokeuse summoning candle Mewtwo\``,
        `• \`${ctx.prefix}pokeuse dirty diaper\``
      ]));
    }

    const { item, target } = matchItem(argStr);
    if (!item) {
      return message.reply(box('Unknown Item', [
        '❌ Could not match that item.',
        `See \`${ctx.prefix}shop\` or \`${ctx.prefix}inventory\``
      ]));
    }

    const id = item.id;
    const noTarget = ['literally karen', 'dirty diaper'];

    if (!target && !noTarget.includes(id)) {
      if (item.guide) return message.reply(item.guide);
      return message.reply(usage(this, ctx.prefix, `Specify a target for *${item.displayName}*.`));
    }

    // --- Level Orb ---
    if (id === 'level orb') {
      const result = await applyLevelOrb(userKey, target);
      if (result.success) {
        return message.reply(box('LEVEL ORB', [
          '🔮 *Success!*',
          `🏷️ ${result.pokemonName}`,
          `📊 ${result.oldLevel} → *${result.newLevel}* ${result.badge || ''}`,
          `⬆️ +${result.levelsGained} levels`
        ]));
      }
      const msgs = {
        no_orbs: '❌ You have no Level Orbs.',
        no_pokemon: `❌ You don't own "${target}".`,
        max_level: `✅ Already at max level (*${result.cap}*).`,
        failed: `💔 Orb shattered on *${result.pokemonName}* (Lv.${result.level}). Consumed.`
      };
      return message.reply(box('LEVEL ORB', [msgs[result.reason] || '❌ Failed.']));
    }

    // --- Enchanted Stardust ---
    if (id === 'enchanted stardust') {
      const result = await applyEnchantedStardust(userKey, target);
      if (result.success) {
        return message.reply(box('STARDUST', [
          '✨ *Guaranteed boost!*',
          `🏷️ ${result.pokemonName}`,
          `📊 ${result.oldLevel} → *${result.newLevel}*`,
          `⬆️ +${result.levelsGained}`
        ]));
      }
      const msgs = {
        no_stardust: '❌ No Enchanted Stardust.',
        no_pokemon: `❌ You don't own "${target}".`,
        too_close_to_cap: `❌ Too close to cap (Lv.${result.level}/${result.cap}). Need 10+ room.`
      };
      return message.reply(box('STARDUST', [msgs[result.reason] || '❌ Failed.']));
    }

    // --- Summoning Candle ---
    if (id === 'summoning candle') {
      const groupId = message.chat;
      if (getSummonedSpawn(groupId)) {
        return message.reply(box('Summon Active', ['❌ A summoned Pokémon is already active here.']));
      }
      const inv = await getInventory(userKey);
      const has = (inv.items || []).find((i) => i.itemName === 'Summoning Candle' && i.quantity > 0);
      if (!has) {
        return message.reply(box('No Candle', [
          '❌ No Summoning Candle.',
          `Buy: \`${ctx.prefix}shop buy summoning candle\``
        ]));
      }
      const cd = await checkSummonCooldown(userKey);
      if (!cd.allowed) {
        return message.reply(box('Summon Cooldown', [
          `⏳ Wait *${cd.hours}h ${cd.minutes}m* before summoning again.`
        ]));
      }
      if (!getStaticData(target)) {
        return message.reply(box('Invalid Name', [`❌ "${target}" is not a valid Pokémon.`]));
      }
      const removed = await removeInventoryItem(userKey, 'Summoning Candle', 1);
      if (!removed) return message.reply('❌ Failed to consume candle.');

      const summon = summonPokemon(groupId, userKey, target);
      if (!summon) {
        await addInventoryItem(userKey, 'Summoning Candle', 1);
        return message.reply('❌ Summon failed — candle refunded.');
      }
      await recordSummonUsage(userKey);

      const text =
        `🕯️ *SUMMONING CANDLE LIT!*\n\n` +
        `👤 Summoner: *${name}*\n` +
        `🏷️ *${summon.name}* | Lv.${summon.level}\n` +
        `🎯 Tries: 3 | 🔒 Only you can catch it\n\n` +
        `Type \`${config.bot.prefix}catch ${summon.name}\` to capture!`;

      try {
        if (summon.cardImage) {
          await sock.sendMessage(groupId, { image: { url: summon.cardImage }, caption: text });
        } else {
          await message.reply(text);
        }
      } catch {
        await message.reply(text);
      }
      return;
    }

    // --- Dirty Diaper ---
    if (id === 'dirty diaper') {
      const result = await applyDirtyDiaper(userKey);
      if (!result.success) {
        return message.reply(box('Diaper', ['❌ No Dirty Diaper in inventory.']));
      }
      return message.reply(box('DIAPER MODE', [
        '💩 Activated!',
        `Charges: *${result.totalCharges}*`,
        `_Catch without typing the full name (coming with catch integration)._`
      ]));
    }

    // --- Literally Karen ---
    if (id === 'literally karen') {
      const result = await applyLiterallyKaren(userKey);
      if (!result.success) {
        return message.reply(box('Karen', ['❌ No Literally Karen item.']));
      }
      return message.reply(box('KAREN MODE', [
        '💅 Cooldown bypass for *30 minutes*!'
      ]));
    }

    // --- Enchanted Wand ---
    if (id === 'enchanted wand') {
      if (!message.mentions?.length) {
        return message.reply(usage(this, ctx.prefix, 'Mention a user to hex.'));
      }
      const tJid = message.mentions[0];
      const tNum = String(tJid).split('@')[0].split(':')[0];
      const targetKey = personKey({ number: tNum.includes('-') ? '' : tNum, lid: tNum });
      const result = await applyEnchantedWand(userKey, targetKey);
      if (!result.success) {
        const msgs = {
          no_wand: '❌ No Enchanted Wand.',
          invalid_target: '❌ Cannot hex yourself.'
        };
        return message.reply(box('Wand', [msgs[result.reason] || '❌ Failed.']));
      }
      if (result.backfired) {
        return message.reply(box('WAND BACKFIRE', [
          '🪄 Spell backfired!',
          'You are blocked for the next *5* spawns.'
        ]));
      }
      return message.reply(box('HEX SUCCESS', [
        '🪄 Target blocked for the next *5* spawns.'
      ]));
    }

    return message.reply(box('Unsupported', [`❌ *${item.displayName}* cannot be used this way yet.`]));
  }
};
