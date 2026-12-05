/**
 * Balance - coins / pokeballs / crystals shortcut
 */
import { senderOf, personKey } from '../../utils/targets.js';
import { ensureAccount, getInventory } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'balance',
  aliases: ['bal', 'pokebal', 'wallet'],
  category: 'games',
  description: 'Show your PokéCoins, Poké Balls and Radiant Crystals.',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const inv = await getInventory(personKey(who));

    await message.reply(box(t('pokemon.balance.title'), [
      `💰 *${t('pokemon.balance.coins')}:* ${(inv.pokecoins || 0).toLocaleString()}`,
      `🔴 *${t('pokemon.balance.balls')}:* ${(inv.pokeballs || 0).toLocaleString()}`,
      `💎 *${t('pokemon.balance.crystals')}:* ${(inv.radiantCrystals || 0).toLocaleString()}`
    ]));
  }
};
