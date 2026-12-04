/**
 * Prestige - reset levels, raise cap, boost stats
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount } from '../../systems/economy/economyStore.js';
import { checkPrestigeEligibility, performPrestige } from '../../systems/pokemon/actions.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'prestige',
  aliases: ['pokeprestige'],
  category: 'games',
  description: 'Prestige to reset Pokémon levels and raise your level cap.',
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
      let fail = '';
      if (eligibility.reason === 'insufficient_dex') {
        fail = `📖 Pokémon: *${eligibility.have}/${reqs.minDex}*`;
      } else if (eligibility.reason === 'insufficient_leveled') {
        fail = `📊 Lv.${reqs.minPokemonLevel}+ : *${eligibility.have}/${reqs.minLeveledPokemon}*`;
      } else if (eligibility.reason === 'insufficient_coins') {
        fail = `💰 Coins: *${(eligibility.have || 0).toLocaleString()}/${reqs.minCoins.toLocaleString()}*`;
      } else {
        fail = `Reason: ${eligibility.reason}`;
      }

      return message.reply(box('PRESTIGE — NOT ELIGIBLE', [
        `👤 ${name}`,
        fail,
        '',
        '*Requirements:*',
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
        `• Deduct ${reqs.minCoins.toLocaleString()} coins`,
        `• Prestige → *${next}* (stats ×${next * 5})`,
        `• Level cap → *${100 + next * 100}*`,
        '• Reset daily/weekly/monthly cooldowns',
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
      `✨ *${name}*`,
      `🌟 Prestige Level: *${result.newPrestige}*`,
      `🔓 Level Cap: *${result.newLevelCap}*`,
      `💰 Spent: ${result.coinsDeducted.toLocaleString()}`,
      '📊 All Pokémon → Lv.1',
      `⚡ Stats multiplier: ×${result.newPrestige * 5}`
    ]));
  }
};
