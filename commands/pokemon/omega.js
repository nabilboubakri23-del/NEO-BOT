/**
 * Omega prestige command
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount, getAccount } from '../../systems/economy/economyStore.js';
import { checkOmegaEligibility, performOmega } from '../../systems/pokemon/progression.js';
import { box, usage } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'omega',
  aliases: ['omegaprestige'],
  category: 'games',
  description: 'Check or perform Omega prestige. Usage: .omega | .omega confirm',
  usage: '[confirm]',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const sub = (args[0] || '').toLowerCase();

    const check = await checkOmegaEligibility(userKey);
    const reqs = check.requirements || {};

    if (sub === 'confirm' || sub === 'do') {
      if (!check.eligible) {
        return message.reply(box(t('pokemon.progress.omega_locked.title'), [t('pokemon.progress.omega_locked.body', { reason: t('pokemon.progress.requirements_not_met'), prestige: reqs.minPrestige ?? '?', coins: (reqs.minCoins || 0).toLocaleString() })]));
      }
      const result = await performOmega(userKey);
      if (!result.success) {
        return message.reply(box(t('pokemon.progress.omega_failed.title'), [t('pokemon.progress.generic_failed')]));
      }
      return message.reply(box(t('pokemon.progress.omega_success.title'), [t('pokemon.progress.omega_success.body', { level: result.newOmega })]));
    }

    const wallet = getAccount(who) || {};
    const lines = [
      t('pokemon.progress.omega_current', { level: wallet.omegaLevel || 0 }),
      t('pokemon.progress.prestige', { level: wallet.prestigeLevel || 0 }),
      '',
      t('pokemon.progress.requirements'),
      t('pokemon.progress.prestige_required', { level: reqs.minPrestige ?? '?' }),
      t('pokemon.progress.coins', { amount: (reqs.minCoins || 0).toLocaleString() }),
      t('pokemon.progress.omega_leveled', { count: reqs.minLeveledPokemon ?? '?' }),
      t('pokemon.progress.omega_total', { count: reqs.minTotalPokemon ?? '?' }),
      '',
      check.eligible
        ? t('pokemon.progress.eligible', { command: `${ctx.prefix}omega confirm` })
        : t('pokemon.progress.not_yet', { reason: t('pokemon.progress.requirements_not_met') })
    ];
    await message.reply(box(t('pokemon.progress.omega_status.title'), lines));
  }
};
