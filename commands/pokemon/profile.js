/**
 * Trainer profile (Pokémon)
 * Name is pokeprofile (not profile) to avoid clash with economy .profile
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount, getAccount, getInventory, getLevelCap } from '../../systems/economy/economyStore.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'pokeprofile',
  aliases: ['trainer', 'tprofile'],
  category: 'games',
  description: 'View your Pokémon trainer profile.',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const wallet = getAccount(who) || {};
    const inv = await getInventory(userKey);
    const stats = await pokemonStore.getUserStats(userKey);
    const levelCap = getLevelCap(wallet);

    await message.reply(box(t('pokemon.profile.title'), [
      `👤 *${message.pushName || 'Trainer'}*`,
      t('pokemon.profile.prestige', { prestige: wallet.prestigeLevel || 0, omega: wallet.omegaLevel || 0 }),
      t('pokemon.profile.level_cap', { level: levelCap }),
      '',
      t('pokemon.profile.pokedex', { unique: stats.unique || 0, total: stats.total || 0 }),
      `💰 ${(inv.pokecoins || 0).toLocaleString()} ${t('pokemon.balance.coins')} · 🔴 ${inv.pokeballs || 0} ${t('pokemon.balance.balls')} · 💎 ${inv.radiantCrystals || 0}`,
      wallet.customTitle ? t('pokemon.profile.title_label', { title: `${wallet.titleEmoji || ''} ${wallet.customTitle}` }) : null
    ].filter(Boolean)));
  }
};
