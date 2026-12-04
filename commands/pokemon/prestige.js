/**
 * Prestige — reset Pokémon levels, raise level cap
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount } from '../../systems/economy/economyStore.js';
import { checkPrestigeEligibility, performPrestige } from '../../systems/pokemon/progression.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'prestige',
  aliases: ['pokeprestige'],
  category: 'games',
  description: 'Prestige to reset Pokémon levels and raise the level cap. Usage: .prestige [confirm]',
  usage: '[confirm]',
  scope: 'both',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const name = message.pushName || 'Trainer';

    const eligibility = await checkPrestigeEligibility(userKey);
    const reqs = eligibility.requirements;

    if (!eligibility.eligible) {
      const detail = {
        insufficient_dex: `📖 Pokémon owned: *${eligibility.have}/${reqs.minDex}*`,
        insufficient_leveled: `📊 Lv.${reqs.minPokemonLevel}+ Pokémon: *${eligibility.have}/${reqs.minLeveledPokemon}*`,
        insufficient_coins: `💰 Coins: *${(eligibility.have || 0).toLocaleString()}/${reqs.minCoins.toLocaleString()}*`
      }[eligibility.reason] || eligibility.reason;

      return message.reply(box('PRESTIGE — NOT ELIGIBLE', [
        `👤 ${name}`,
        detail,
        '',
        '📋 *Requirements:*',
        `• ${reqs.minDex} total Pokémon`,
        `• ${reqs.minLeveledPokemon} at Lv.${reqs.minPokemonLevel}+`,
        `• ${reqs.minCoins.toLocaleString()} PokéCoins`
      ]));
    }

    if ((args[0] || '').toLowerCase() !== 'confirm') {
      const current = eligibility.wallet?.prestigeLevel || 0;
      const next = current + 1;
      return message.reply(box('PRESTIGE — CONFIRM', [
        `👤 ${name}`,
        '',
        '⚠️ This will:',
        '• Reset ALL Pokémon to Lv.1',
        `• Cost *${reqs.minCoins.toLocaleString()}* coins`,
        `• Raise prestige to *${next}* (stats ×${next * 5})`,
        `• Unlock level cap *${100 + next * 100}*`,
        '',
        `Type \`${ctx.prefix}prestige confirm\` to proceed.`,
        '_This cannot be undone._'
      ]));
    }

    const result = await performPrestige(userKey);
    if (!result.success) {
      return message.reply(box('Prestige Failed', [`❌ ${result.reason}`]));
    }

    await message.reply(box('PRESTIGE COMPLETE', [
      '✨ *A new chapter begins!*',
      `👤 ${name}`,
      `🌟 Prestige: *${result.newPrestige}*`,
      `🔓 Level cap: *${result.newLevelCap}*`,
      `💰 Spent: ${result.coinsDeducted.toLocaleString()}`,
      '📊 All Pokémon → Lv.1',
      `⚡ Stats multiplier: ×${result.newPrestige * 5}`
    ]));
  }
};
