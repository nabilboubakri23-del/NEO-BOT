/**
 * Shop / PokéMart - browse and buy items
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  buyItem,
  getMarketCatalog,
  getOmegaMarketCatalog,
  ensureAccount
} from '../../systems/economy/economyStore.js';
import { box, usage } from '../../utils/formatter.js';

export default {
  name: 'shop',
  aliases: ['pokemart', 'mart', 'store'],
  category: 'games',
  description: 'PokéMart. Usage: .shop | .shop buy <item> [qty]',
  usage: '[buy <item> [qty]]',
  scope: 'both',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);

    const sub = (args[0] || '').toLowerCase();

    if (sub === 'buy' || sub === 'purchase') {
      const itemQuery = args.slice(1).join(' ').trim();
      if (!itemQuery) {
        return message.reply(usage(this, ctx.prefix, 'Specify an item to buy.'));
      }

      // Optional qty at the end
      let qty = 1;
      const parts = itemQuery.split(/\s+/);
      const last = parts[parts.length - 1];
      let itemName = itemQuery;
      if (parts.length > 1 && !isNaN(parseInt(last, 10))) {
        qty = Math.max(1, parseInt(last, 10));
        itemName = parts.slice(0, -1).join(' ');
      }

      // Resolve catalog key
      const catalog = { ...getMarketCatalog(), ...getOmegaMarketCatalog() };
      let itemKey = null;
      const q = itemName.toLowerCase();
      for (const [id, details] of Object.entries(catalog)) {
        if (id === q || details.displayName?.toLowerCase() === q) {
          itemKey = id;
          break;
        }
        if ((details.aliases || []).some((a) => a.toLowerCase() === q)) {
          itemKey = id;
          break;
        }
      }

      if (!itemKey) {
        return message.reply(box('Not Found', [
          `❌ Item *"${itemName}"* not found.`,
          `Browse with \`${ctx.prefix}shop\``
        ]));
      }

      const result = await buyItem(userKey, itemKey, qty);
      if (!result.success) {
        if (result.reason === 'insufficient_coins') {
          return message.reply(box('Not Enough Coins', [
            `Need *${result.needed?.toLocaleString()}* coins.`,
            `You have *${result.have?.toLocaleString()}*.`
          ]));
        }
        return message.reply(box('Purchase Failed', [`❌ Could not buy item (${result.reason}).`]));
      }

      return message.reply(box('PURCHASE', [
        `✅ Bought *${result.item}* ×${result.quantity}`,
        `💰 Spent: ${result.spent?.toLocaleString()} (tax included)`,
        `💵 Balance: ${result.newBalance?.toLocaleString()} coins`
      ]));
    }

    // Catalog view
    const market = getMarketCatalog();
    const omega = getOmegaMarketCatalog();

    const lines = ['🛒 *PokéMart Catalog*', ''];

    if (Object.keys(market).length) {
      lines.push('📦 *Standard*');
      for (const [id, it] of Object.entries(market)) {
        lines.push(`${it.emoji || '•'} *${it.displayName}* — ${it.price.toLocaleString()} 🪙`);
        lines.push(`   _${it.description?.slice(0, 80) || id}_`);
      }
      lines.push('');
    }

    if (Object.keys(omega).length) {
      lines.push('✨ *Omega Shop* (Prestige 1+)');
      for (const [id, it] of Object.entries(omega)) {
        lines.push(`${it.emoji || '•'} *${it.displayName}* — ${it.price.toLocaleString()} 🪙`);
      }
      lines.push('');
    }

    if (lines.length <= 2) {
      lines.push('_Shop data not loaded yet (missing data/pokemon_items.json)._');
    } else {
      lines.push(`Buy: \`${ctx.prefix}shop buy <item> [qty]\``);
      lines.push(`Example: \`${ctx.prefix}shop buy pokeball 5\``);
    }

    await message.reply(box('SHOP', lines));
  }
};
