/**
 * Balance - coins / pokeballs / crystals shortcut
 */
import { senderOf, personKey } from '../../utils/targets.js';
import { ensureAccount, getInventory } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'balance',
  aliases: ['bal', 'pokebal', 'wallet'],
  category: 'games',
  description: 'Show your PokéCoins, Poké Balls and Radiant Crystals.',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const inv = await getInventory(personKey(who));

    await message.reply(box('BALANCE', [
      `💰 *PokéCoins:* ${(inv.pokecoins || 0).toLocaleString()}`,
      `🔴 *Poké Balls:* ${(inv.pokeballs || 0).toLocaleString()}`,
      `💎 *Radiant Crystals:* ${(inv.radiantCrystals || 0).toLocaleString()}`
    ]));
  }
};
