/**
 * Prestige command
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount, getAccount } from '../../systems/economy/economyStore.js';
import { checkPrestigeEligibility, performPrestige } from '../../systems/pokemon/progression.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'prestige',
  aliases: ['pokeprestige'],
  category: 'games',
  description: 'Check or perform Prestige. Usage: .prestige | .prestige confirm',
  usage: '[confirm]',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const sub = (args[0] || '').toLowerCase();

    const check = await checkPrestigeEligibility(userKey);
    const reqs = check.requirements || {};

    if (sub === 'confirm' || sub === 'do') {
      if (!check.eligible) {
        return message.reply(box('Prestige Locked', [
          `❌ Not eligible: ${check.reason || 'requirements not met'}`,
          `Need ${reqs.minDex}+ dex, ${reqs.minLeveledPokemon}+ leveled, ${(reqs.minCoins || 0).toLocaleString()} coins`
        ]));
      }
      const result = await performPrestige(userKey);
      if (!result.success) {
        return message.reply(box('Prestige Failed', [`❌ ${result.reason}`]));
      }
      return message.reply(box('PRESTIGE!', [
        `⭐ New Prestige level: *${result.prestigeLevel}*`,
        `Level cap raised. Keep catching!`
      ]));
    }

    const wallet = getAccount(who) || {};
    const lines = [
      `⭐ *Current Prestige:* ${wallet.prestigeLevel || 0}`,
      '',
      '*Requirements:*',
      `• Dex species ≥ ${reqs.minDex ?? '?'}`,
      `• Leveled Pokémon ≥ ${reqs.minLeveledPokemon ?? '?'}`,
      `• Min Pokémon level ≥ ${reqs.minPokemonLevel ?? '?'}`,
      `• Coins ≥ ${(reqs.minCoins || 0).toLocaleString()}`,
      '',
      check.eligible
        ? `✅ Eligible! Run \`${ctx.prefix}prestige confirm\``
        : `❌ Not yet: ${check.reason || 'keep training'}`
    ];
    await message.reply(box('PRESTIGE STATUS', lines));
  }
};
