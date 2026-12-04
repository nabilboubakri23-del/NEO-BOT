/**
 * Trainer profile (Pokémon)
 * Name is pokeprofile (not profile) to avoid clash with economy .profile
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount, getAccount, getInventory, getLevelCap } from '../../systems/economy/economyStore.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'pokeprofile',
  aliases: ['trainer', 'tprofile'],
  category: 'games',
  description: 'View your Pokémon trainer profile.',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const wallet = getAccount(who) || {};
    const inv = await getInventory(userKey);
    const stats = await pokemonStore.getUserStats(userKey);
    const levelCap = getLevelCap(wallet);

    await message.reply(box('TRAINER PROFILE', [
      `👤 *${message.pushName || 'Trainer'}*`,
      `⭐ Prestige: *${wallet.prestigeLevel || 0}* · Omega: *${wallet.omegaLevel || 0}*`,
      `📈 Level cap: *${levelCap}*`,
      '',
      `📖 Pokédex: *${stats.unique || 0}* species · *${stats.total || 0}* caught`,
      `💰 ${(inv.pokecoins || 0).toLocaleString()} coins · 🔴 ${inv.pokeballs || 0} balls · 💎 ${inv.radiantCrystals || 0}`,
      wallet.customTitle ? `🏷️ Title: ${wallet.titleEmoji || ''} ${wallet.customTitle}` : null
    ].filter(Boolean)));
  }
};
