/**
 * Trainer profile
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { ensureAccount, getAccount, getLevelCap } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'profile',
  aliases: ['trainer', 'pprofile', 'pokeprofile'],
  category: 'games',
  description: 'View your trainer profile (stats, prestige, wallet).',
  scope: 'both',
  async execute(sock, message, args, ctx) {
    let who = senderOf(message);
    let name = message.pushName || 'Trainer';

    if (message.mentions?.length) {
      const jid = message.mentions[0];
      const num = String(jid).split('@')[0].split(':')[0];
      who = { number: num.includes('-') ? '' : num, lid: num, jid };
      name = num;
    }

    ensureAccount(who, name);
    const key = personKey(who);
    const account = getAccount(who) || {};
    const stats = await pokemonStore.getUserStats(key);
    const levelCap = getLevelCap(account);

    await message.reply(box('TRAINER PROFILE', [
      `👤 *${name}*`,
      account.customTitle ? `🏷️ Title: ${account.titleEmoji || '⚜️'} ${account.customTitle}` : null,
      '',
      `📖 Caught: *${stats.total}* | Unique: *${stats.unique}*`,
      `⭐ Prestige: *${account.prestigeLevel || 0}* | Omega: *${account.omegaLevel || 0}*`,
      `📈 Level Cap: *${levelCap}*`,
      '',
      `💰 Coins: *${(account.coins || 0).toLocaleString()}*`,
      `🔴 Poké Balls: *${account.pokeballs ?? 0}*`,
      `💎 Crystals: *${account.radiantCrystals || 0}*`,
      '',
      `💡 \`${ctx.prefix}pokedex\` · \`${ctx.prefix}inventory\` · \`${ctx.prefix}pokeboard\``
    ]));
  }
};
