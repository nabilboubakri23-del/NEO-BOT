/**
 * Omega prestige command
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount, getAccount } from '../../systems/economy/economyStore.js';
import { checkOmegaEligibility, performOmega } from '../../systems/pokemon/progression.js';
import { box, usage } from '../../utils/formatter.js';

export default {
  name: 'omega',
  aliases: ['omegaprestige'],
  category: 'games',
  description: 'Check or perform Omega prestige. Usage: .omega | .omega confirm',
  usage: '[confirm]',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const sub = (args[0] || '').toLowerCase();

    const check = await checkOmegaEligibility(userKey);
    const reqs = check.requirements || {};

    if (sub === 'confirm' || sub === 'do') {
      if (!check.eligible) {
        return message.reply(box('Omega Locked', [
          `❌ Not eligible: ${check.reason || 'requirements not met'}`,
          `Need Prestige ≥ ${reqs.minPrestige}, coins ≥ ${(reqs.minCoins || 0).toLocaleString()}`
        ]));
      }
      const result = await performOmega(userKey);
      if (!result.success) {
        return message.reply(box('Omega Failed', [`❌ ${result.reason}`]));
      }
      return message.reply(box('OMEGA!', [
        `🌌 Omega level: *${result.omegaLevel}*`,
        `_Your legend continues..._`
      ]));
    }

    const wallet = getAccount(who) || {};
    const lines = [
      `🌌 *Current Omega:* ${wallet.omegaLevel || 0}`,
      `⭐ Prestige: ${wallet.prestigeLevel || 0}`,
      '',
      '*Requirements:*',
      `• Prestige ≥ ${reqs.minPrestige ?? '?'}`,
      `• Coins ≥ ${(reqs.minCoins || 0).toLocaleString()}`,
      `• Leveled Pokémon ≥ ${reqs.minLeveledPokemon ?? '?'}`,
      `• Total Pokémon ≥ ${reqs.minTotalPokemon ?? '?'}`,
      '',
      check.eligible
        ? `✅ Eligible! Run \`${ctx.prefix}omega confirm\``
        : `❌ Not yet: ${check.reason || 'keep training'}`
    ];
    await message.reply(box('OMEGA STATUS', lines));
  }
};
