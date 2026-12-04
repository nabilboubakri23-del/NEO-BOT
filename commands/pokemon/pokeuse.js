/**
 * Use inventory items on Pokémon / self
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  getMarketCatalog,
  getOmegaMarketCatalog,
  removeInventoryItem,
  checkSummonCooldown,
  recordSummonUsage,
  ensureAccount
} from '../../systems/economy/economyStore.js';
import {
  useLevelOrb,
  applyRareCandy,
  useEnchantedStardust,
  summonPokemon,
  getSummonedSpawn
} from '../../systems/pokemon/progression.js';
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
    const candidates = [id, details.displayName, ...(details.aliases || [])].map((c) => String(c).toLowerCase());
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
  description: 'Use items. Usage: .pokeuse <item> [target]',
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
        `• \`${ctx.prefix}pokeuse rare candy Pikachu\``,
        `• \`${ctx.prefix}pokeuse level orb Pikachu\``,
        `• \`${ctx.prefix}pokeuse summoning candle Mewtwo\``,
        `• \`${ctx.prefix}pokeuse enchanted stardust Charizard\``
      ]));
    }

    const { item, target } = matchItem(argStr);
    if (!item) {
      return message.reply(box('Unknown Item', [
        '❌ Could not match that item.',
        `See \`${ctx.prefix}shop\` and \`${ctx.prefix}inventory\``
      ]));
    }

    const selfItems = ['literally karen', 'dirty diaper'];
    if (!target && !selfItems.includes(item.id)) {
      if (item.guide) return message.reply(item.guide);
      return message.reply(usage(this, ctx.prefix, `Specify a target for *${item.displayName}*.`));
    }

    // —— Rare Candy ——
    if (item.id === 'rare candy') {
      const result = await applyRareCandy(userKey, target);
      if (result.success) {
        return message.reply(box('RARE CANDY', [
          `🍬 *${result.pokemonName}* grew stronger!`,
          `📊 ${result.oldLevel} → *${result.newLevel}* / ${result.cap}`
        ]));
      }
      const msgs = {
        no_candy: '❌ You have no Rare Candy. Buy one with `.shop buy rare candy`.',
        no_pokemon: `❌ You do not own *${target}*.`,
        max_level: `❌ *${target}* is already at the level cap (${result.cap}).`
      };
      return message.reply(box('RARE CANDY', [msgs[result.reason] || `❌ ${result.reason}`]));
    }

    // —— Level Orb ——
    if (item.id === 'level orb') {
      const result = await useLevelOrb(userKey, target);
      if (result.success) {
        return message.reply(box('LEVEL ORB', [
          '🔮 *Success!*',
          `🏷️ ${result.pokemonName}`,
          `📊 ${result.oldLevel} → *${result.newLevel}* ${result.badge || ''}`,
          `⬆️ +${result.levelsGained} levels`
        ]));
      }
      const msgs = {
        no_orbs: '❌ You have no Level Orbs. Buy with `.shop buy level orb`',
        no_pokemon: `❌ You don't own *${target}*.`,
        max_level: `✅ Already at max level (*${result.cap}*).`,
        failed: `💔 Orb shattered on *${result.pokemonName}* (Lv.${result.level}). Orb consumed.`
      };
      return message.reply(box('LEVEL ORB', [msgs[result.reason] || `❌ Failed: ${result.reason}`]));
    }

    // —— Enchanted Stardust ——
    if (item.id === 'enchanted stardust') {
      const result = await useEnchantedStardust(userKey, target);
      if (result.success) {
        return message.reply(box('STARDUST', [
          '✨ *Guaranteed boost!*',
          `🏷️ ${result.pokemonName}`,
          `📊 ${result.oldLevel} → *${result.newLevel}*`,
          `⬆️ +${result.levelsGained} levels`
        ]));
      }
      const msgs = {
        prestige_required: '❌ Requires Prestige 1+.',
        no_stardust: '❌ No Enchanted Stardust in inventory.',
        no_pokemon: `❌ You don't own *${target}*.`,
        too_close_to_cap: `❌ Within 10 of cap (Lv.${result.level}/${result.cap}).`
      };
      return message.reply(box('STARDUST', [msgs[result.reason] || `❌ ${result.reason}`]));
    }

    // —— Summoning Candle ——
    if (item.id === 'summoning candle') {
      if (getSummonedSpawn(message.chat)) {
        return message.reply(box('Summon Active', ['❌ A summoned Pokémon is already active here.']));
      }
      const cd = await checkSummonCooldown(userKey);
      if (!cd.allowed) {
        return message.reply(box('Summon Cooldown', [
          `⏳ Wait *${cd.hours}h ${cd.minutes}m* before summoning again.`
        ]));
      }
      if (!getStaticData(target)) {
        return message.reply(box('Invalid', [`❌ *${target}* is not a valid Pokémon name.`]));
      }
      const removed = await removeInventoryItem(userKey, 'Summoning Candle', 1);
      if (!removed) {
        return message.reply(box('No Candle', ['❌ You need a Summoning Candle.']));
      }
      const summon = summonPokemon(message.chat, userKey, target);
      if (!summon) {
        await addInventoryItemSafe(userKey, 'Summoning Candle', 1);
        return message.reply(box('Failed', ['❌ Summon failed — candle refunded.']));
      }
      await recordSummonUsage(userKey);

      const text =
        `🕯️ *SUMMONING CANDLE LIT!*\n\n` +
        `👤 Summoner: *${name}*\n` +
        `🏷️ *${summon.name}* | Lv.${summon.level}\n` +
        `🎯 Tries: 3 | 🔒 Only you can catch it\n\n` +
        `Type \`${config.bot.prefix}catch ${summon.name}\` to capture!`;

      if (summon.cardImage) {
        try {
          await sock.sendMessage(message.chat, { image: { url: summon.cardImage }, caption: text });
          return;
        } catch {}
      }
      return message.reply(text);
    }

    // —— Self buffs (simplified) ——
    if (item.id === 'dirty diaper') {
      const removed = await removeInventoryItem(userKey, 'Dirty Diaper', 1);
      if (!removed) return message.reply(box('No Item', ['❌ No Dirty Diaper.']));
      const w = ensureAccount(who);
      w.diaperModeSpawns = (w.diaperModeSpawns || 0) + 20;
      return message.reply(box('DIAPER MODE', [
        '💩 Activated!',
        `Charges: *${w.diaperModeSpawns}* (name-free catch support — coming with catch upgrade)`
      ]));
    }

    if (item.id === 'literally karen') {
      const removed = await removeInventoryItem(userKey, 'Literally Karen', 1);
      if (!removed) return message.reply(box('No Item', ['❌ No Literally Karen.']));
      const w = ensureAccount(who);
      w.karenExpiry = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      w.cdBypass = true;
      return message.reply(box('KAREN MODE', [
        '💅 Cooldown bypass for *30 minutes*!'
      ]));
    }

    return message.reply(box('Unsupported', [`❌ *${item.displayName}* cannot be used this way yet.`]));
  }
};

async function addInventoryItemSafe(userKey, name, qty) {
  try {
    const { addInventoryItem } = await import('../../systems/economy/economyStore.js');
    await addInventoryItem(userKey, name, qty);
  } catch {}
}
