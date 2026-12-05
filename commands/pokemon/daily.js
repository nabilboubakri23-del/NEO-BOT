/**
 * Daily Pokémon reward - coins + pokeballs
 * Name is pokedaily (not daily) to avoid clash with economy .daily
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimDaily, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'pokedaily',
  aliases: ['pdaily', 'pday'],
  category: 'games',
  description: 'Claim your daily Pokémon reward (coins + Poké Balls).',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimDaily(personKey(who));

    if (!result.success) {
      if (result.reason === 'cooldown') {
        return message.reply(box(t('pokemon.reward.daily.title'), [t('pokemon.reward.cooldown', { time: `${result.hours}h ${result.minutes}m` })]));
      }
      return message.reply(box(t('pokemon.reward.daily.title'), [t('pokemon.reward.failed')]));
    }

    await message.reply(box(t('pokemon.reward.daily.title'), [
      t('pokemon.reward.claimed'),
      `💰 +${result.coinsAwarded.toLocaleString()} ${t('pokemon.balance.coins')}`,
      `🔴 +${result.ballsAwarded} ${t('pokemon.balance.balls')}`,
      '',
      t('pokemon.reward.total', { amount: result.totalCoins.toLocaleString() }),
      `🔴 ${t('pokemon.balance.balls')}: ${result.totalBalls}`
    ]));
  }
};
