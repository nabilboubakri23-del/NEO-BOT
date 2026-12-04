/**
 * Shop / PokéMart - browse and buy items
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  buyItem,
  getMarketCatalog,
  getOmegaMarketCatalog,
  ensureAccount,
  ensureMarketReady,
  getAccount
} from '../../systems/economy/economyStore.js';
import { box, usage } from '../../utils/formatter.js';

function resolveItemKey(itemName, catalog) {
  const q = itemName.toLowerCase().trim();
  if (!q) return null;

  for (const [id, details] of Object.entries(catalog)) {
    if (id === q) return id;
    if (details.displayName?.toLowerCase() === q) return id;
    if ((details.aliases || []).some((a) => String(a).toLowerCase() === q)) return id;
  }

  const matches = new Set();
  for (const [id, details] of Object.entries(catalog)) {
    const names = [id, details.displayName, ...(details.aliases || [])]
      .filter(Boolean).map((value) => String(value).toLowerCase());
    if (names.some((name) => name.startsWith(q) || q.startsWith(name))) matches.add(id);
  }
  return matches.size === 1 ? [...matches][0] : null;
}

export default {
  name: 'shop',
  aliases: ['pokemart', 'mart', 'store', 'market'],
  category: 'games',
  description: 'PokéMart. Usage: .shop | .shop buy <item> [qty] | .shop help',
  usage: '[buy <item> [qty]|help]',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const wallet = getAccount(who) || {};
    await ensureMarketReady();

    const sub = (args[0] || '').toLowerCase();

    if (sub === 'help') {
      return message.reply(box('SHOP HELP', [
        `\`${ctx.prefix}shop\` — browse catalog`,
        `\`${ctx.prefix}shop buy <item> [qty]\` — purchase`,
        '',
        'Examples:',
        `• \`${ctx.prefix}shop buy pokeball 5\``,
        `• \`${ctx.prefix}shop buy great ball\``,
        `• \`${ctx.prefix}shop buy ultra ball\``,
        `• \`${ctx.prefix}shop buy net ball\``,
        `• \`${ctx.prefix}shop buy rare candy\``,
        `• \`${ctx.prefix}shop buy level orb\``,
        `• \`${ctx.prefix}shop buy raid pass 2\``,
        '',
        '_Tax 18% is added at checkout._'
      ]));
    }

    if (sub === 'buy' || sub === 'purchase') {
      const itemQuery = args.slice(1).join(' ').trim();
      if (!itemQuery) {
        return message.reply(usage(this, ctx.prefix, 'Specify an item. Example: .shop buy pokeball 5'));
      }

      let qty = 1;
      const parts = itemQuery.split(/\s+/);
      const last = parts[parts.length - 1];
      let itemName = itemQuery;
      if (parts.length > 1 && /^\d+$/.test(last)) {
        qty = Math.max(1, Math.min(100, parseInt(last, 10)));
        itemName = parts.slice(0, -1).join(' ');
      }

      const catalog = { ...getMarketCatalog(), ...getOmegaMarketCatalog() };
      if (!Object.keys(catalog).length) {
        return message.reply(box('Shop Empty', [
          '❌ Market data failed to load.',
          'Check that `data/pokemon_items.json` exists on the server.'
        ]));
      }

      const itemKey = resolveItemKey(itemName, catalog);
      if (!itemKey) {
        const suggestions = Object.values(catalog)
          .map((it) => it.displayName)
          .slice(0, 8)
          .join(', ');
        return message.reply(box('Not Found', [
          `❌ Item *"${itemName}"* not found.`,
          suggestions ? `Available: ${suggestions}` : '',
          `Browse: \`${ctx.prefix}shop\``
        ].filter(Boolean)));
      }

      const result = await buyItem(userKey, itemKey, qty);
      if (!result.success) {
        if (result.reason === 'insufficient_coins') {
          return message.reply(box('Not Enough Coins', [
            `Need *${(result.needed || 0).toLocaleString()}* coins (incl. tax).`,
            `You have *${(result.have || 0).toLocaleString()}*.`,
            `Try \`${ctx.prefix}daily\` for free coins.`
          ]));
        }
        if (result.reason === 'prestige_required') {
          return message.reply(box('Prestige Required', [
            `❌ Omega items need Prestige *${result.need}*+.`,
            `Yours: *${result.have}*`
          ]));
        }
        return message.reply(box('Purchase Failed', [`❌ Could not buy item (${result.reason}).`]));
      }

      return message.reply(box('PURCHASE', [
        `✅ Bought *${result.item}* ×${result.quantity}`,
        `💰 Spent: ${(result.spent || 0).toLocaleString()} (tax ${(result.taxAmount || 0).toLocaleString()})`,
        `💵 Balance: ${(result.newBalance || 0).toLocaleString()} coins`,
        `View bag: \`${ctx.prefix}inventory\``
      ]));
    }

    const market = getMarketCatalog();
    const omega = getOmegaMarketCatalog();

    const lines = [
      `🛒 *PokéMart*`,
      `💰 Your coins: *${(wallet.coins || 0).toLocaleString()}*`,
      ''
    ];

    if (Object.keys(market).length) {
      lines.push('📦 *Standard*');
      for (const [id, it] of Object.entries(market)) {
        lines.push(`${it.emoji || '•'} *${it.displayName}* — ${Number(it.price).toLocaleString()} 🪙`);
        lines.push(`   id: \`${id}\``);
      }
      lines.push('');
    }

    if (Object.keys(omega).length) {
      lines.push('✨ *Omega* (Prestige 1+)');
      for (const [id, it] of Object.entries(omega)) {
        lines.push(`${it.emoji || '•'} *${it.displayName}* — ${Number(it.price).toLocaleString()} 🪙`);
        lines.push(`   id: \`${id}\``);
      }
      lines.push('');
    }

    if (!Object.keys(market).length && !Object.keys(omega).length) {
      lines.push('_Shop data not loaded (missing item JSON files)._');
    } else {
      lines.push(`Buy: \`${ctx.prefix}shop buy <item> [qty]\``);
      lines.push(`Help: \`${ctx.prefix}shop help\``);
    }

    await message.reply(box('SHOP', lines));
  }
};
