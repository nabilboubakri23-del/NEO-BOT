/**
 * Omega — high-tier prestige path
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount } from '../../systems/economy/economyStore.js';
import { checkOmegaEligibility, performOmega } from '../../systems/pokemon/progression.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'omega',
  aliases: ['pokeomega'],
  category: 'games',
  description: 'Omega ascension for elite trainers. Usage: .omega [confirm]',
  usage: '[confirm]',
  scope: 'both',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const name = message.pushName || 'Trainer';

    const eligibility = await checkOmegaEligibility(userKey);
    const reqs = eligibility.requirements || {};

    if (!eligibility.eligible) {
      const detail = {
        insufficient_prestige: `⭐ Prestige: *${eligibility.have}/${reqs.minPrestige || '?'}*`,
        insufficient_dex: `📖 Pokémon: *${eligibility.have}/${reqs.minDex || '?'}*`,
        insufficient_coins: `💰 Coins: *${(eligibility.have || 0).toLocaleString()}/${(reqs.minCoins || 0).toLocaleString()}*`
      }[eligibility.reason] || eligibility.reason;

      return message.reply(box('OMEGA — NOT ELIGIBLE', [
        `👤 ${name}`,
        detail,
        '',
        '📋 Typical requirements:',
        `• Prestige ${reqs.minPrestige ?? 5}+`,
        `• ${reqs.minDex ?? 500}+ Pokémon`,
        `• ${(reqs.minCoins ?? 2000000).toLocaleString()} coins`
      ]));
    }

    if ((args[0] || '').toLowerCase() !== 'confirm') {
      const next = (eligibility.wallet?.omegaLevel || 0) + 1;
      return message.reply(box('OMEGA — CONFIRM', [
        `👤 ${name}`,
        `Next Omega level: *${next}*`,
        `Cost: *${(reqs.minCoins || 0).toLocaleString()}* coins`,
        '',
        `Type \`${ctx.prefix}omega confirm\` to ascend.`
      ]));
    }

    const result = await performOmega(userKey);
    if (!result.success) {
      return message.reply(box('Omega Failed', [`❌ ${result.reason}`]));
    }

    await message.reply(box('OMEGA COMPLETE', [
      '🌌 *Omega ascension!*',
      `👤 ${name}`,
      `⭐ Omega: *${result.newOmega}*`,
      `🔓 Level cap: *${result.newLevelCap}*`,
      `💰 Spent: ${(result.coinsDeducted || 0).toLocaleString()}`
    ]));
  }
};
