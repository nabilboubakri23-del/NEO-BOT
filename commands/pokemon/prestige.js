/**
 * Prestige command
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount, getAccount } from '../../systems/economy/economyStore.js';
import { checkPrestigeEligibility, performPrestige } from '../../systems/pokemon/progression.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'prestige',
  aliases: ['pokeprestige'],
  category: 'games',
  description: 'Check or perform Prestige. Usage: .prestige | .prestige confirm',
  usage: '[confirm]',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const sub = (args[0] || '').toLowerCase();

    const check = await checkPrestigeEligibility(userKey);
    const reqs = check.requirements || {};

    if (sub === 'confirm' || sub === 'do') {
      if (!check.eligible) {
        return message.reply(box(t('pokemon.progress.prestige_locked.title'), [t('pokemon.progress.prestige_locked.body', { reason: t('pokemon.progress.requirements_not_met'), dex: reqs.minDex ?? '?', leveled: reqs.minLeveledPokemon ?? '?', coins: (reqs.minCoins || 0).toLocaleString() })]));
      }
      const result = await performPrestige(userKey);
      if (!result.success) {
        return message.reply(box(t('pokemon.progress.prestige_failed.title'), [t('pokemon.progress.generic_failed')]));
      }
      return message.reply(box(t('pokemon.progress.prestige_success.title'), [t('pokemon.progress.prestige_success.body', { level: result.prestigeLevel })]));
    }

    const wallet = getAccount(who) || {};
    const lines = [
      t('pokemon.progress.prestige_current', { level: wallet.prestigeLevel || 0 }),
      '',
      t('pokemon.progress.requirements'),
      t('pokemon.progress.dex', { count: reqs.minDex ?? '?' }),
      t('pokemon.progress.leveled', { count: reqs.minLeveledPokemon ?? '?' }),
      t('pokemon.progress.min_level', { level: reqs.minPokemonLevel ?? '?' }),
      t('pokemon.progress.coins', { amount: (reqs.minCoins || 0).toLocaleString() }),
      '',
      check.eligible
        ? t('pokemon.progress.eligible', { command: `${ctx.prefix}prestige confirm` })
        : t('pokemon.progress.not_yet', { reason: t('pokemon.progress.requirements_not_met') })
    ];
    await message.reply(box(t('pokemon.progress.prestige_status.title'), lines));
  }
};
