/**
 * Weekly Pokémon reward
 * Name is pokeweekly (not weekly) — economy .daily owns alias "weekly"
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimWeekly, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'pokeweekly',
  aliases: ['pweekly', 'pweek'],
  category: 'games',
  description: 'Claim your weekly Pokémon reward.',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimWeekly(personKey(who));

    if (!result.success) {
      if (result.reason === 'cooldown') {
        return message.reply(box(t('pokemon.reward.weekly.title'), [t('pokemon.reward.cooldown', { time: `${result.days}d ${result.hours}h ${result.minutes}m` })]));
      }
      return message.reply(box(t('pokemon.reward.weekly.title'), [t('pokemon.reward.failed')]));
    }

    await message.reply(box(t('pokemon.reward.weekly.title'), [
      t('pokemon.reward.claimed'),
      `💰 +${result.coinsAwarded.toLocaleString()} ${t('pokemon.balance.coins')}`,
      `🔴 +${result.ballsAwarded} ${t('pokemon.balance.balls')}`,
      `🔮 +${result.orbsAwarded} Level Orbs`,
      '',
      t('pokemon.reward.total', { amount: result.totalCoins.toLocaleString() })
    ]));
  }
};
