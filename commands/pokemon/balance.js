/**
 * Quick Pokémon wallet balance
 */
import { senderOf } from '../../utils/targets.js';
import { ensureAccount, getAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'pokebal',
  aliases: ['pbal', 'pokeballs', 'crystals'],
  category: 'games',
  description: 'Quick view of PokéCoins, Poké Balls and Radiant Crystals.',
  scope: 'both',
  async execute(sock, message) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const a = getAccount(who) || {};

    await message.reply(box('POKÉ WALLET', [
      `💰 *PokéCoins:* ${(a.coins || 0).toLocaleString()}`,
      `🔴 *Poké Balls:* ${a.pokeballs ?? 0}`,
      `💎 *Radiant Crystals:* ${a.radiantCrystals || 0}`
    ]));
  }
};
