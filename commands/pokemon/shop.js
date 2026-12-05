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
import { sendButtons, sendListMenu } from '../../systems/menus/interactiveMenu.js';
import { box, usage } from '../../utils/formatter.js';
import { getPokemonLocale, pokemonItemDescription, pokemonItemName, translate, translatorFor } from '../../systems/pokemon/i18n.js';

const CATEGORY_KEYS = ['catching', 'training', 'summoning', 'raid', 'gacha', 'special', 'pvp', 'buff', 'utility'];
const TAX_RATE = 0.18;

function categorySlug(category) {
  return String(category || 'other').trim().toLowerCase().replace(/\s+/g, '_');
}

export function buildShopCategories(market = {}, omega = {}, locale = 'ar') {
  const result = [];
  for (const [source, catalog] of [['standard', market], ['omega', omega]]) {
    const groups = new Map();
    for (const [id, item] of Object.entries(catalog)) {
      const category = item.category || 'Other';
      const slug = categorySlug(category);
      if (!groups.has(slug)) groups.set(slug, { source, category, slug, items: [] });
      groups.get(slug).items.push({ id, ...item, displayName: pokemonItemName(id, locale) });
    }
    for (const group of groups.values()) {
      const categoryKey = CATEGORY_KEYS.includes(group.category.toLowerCase()) ? group.category.toLowerCase() : 'other';
      const presentation = [
        translate(`pokemon.shop.category.${categoryKey}`, {}, locale),
        translate(`pokemon.shop.category.${categoryKey}_desc`, {}, locale)
      ];
      group.title = source === 'omega'
        ? translate('pokemon.shop.group.omega_title', { category: presentation[0] }, locale)
        : presentation[0];
      group.description = `${translate('pokemon.shop.item_count', { count: group.items.length }, locale)} · ${source === 'omega' ? translate('pokemon.shop.omega_requirement', {}, locale) : presentation[1]}`;
      result.push(group);
    }
  }
  return result;
}

function plainCategoryList(prefix, categories, wallet) {
  const t = (key, values = {}) => translate(key, values);
  return box(t('pokemon.shop.title'), [
    t('pokemon.shop.balance', { coins: (wallet.coins || 0).toLocaleString() }),
    t('pokemon.shop.choose_category'),
    '',
    ...categories.map((group) => `• ${group.title} (${group.items.length}) — \`${prefix}shop category ${group.source} ${group.slug}\``),
    '',
    t('pokemon.shop.footer')
  ]);
}

async function showShopHome(sock, message, ctx) {
  const t = translatorFor(message);
  const locale = getPokemonLocale(message);
  await ensureMarketReady();
  const categories = buildShopCategories(getMarketCatalog(), getOmegaMarketCatalog(), locale);
  const wallet = getAccount(senderOf(message)) || {};
  if (!categories.length) return message.reply(box(t('pokemon.shop.title'), [t('pokemon.common.error')]));
  const sections = ['standard', 'omega'].map((source) => ({
    title: translate(source === 'omega' ? 'pokemon.shop.title.omega' : 'pokemon.shop.title.standard', {}, locale),
    rows: categories.filter((group) => group.source === source).map((group) => ({
      id: `shop:category:${group.source}:${group.slug}`,
      title: group.title,
      description: group.description
    }))
  })).filter((section) => section.rows.length);
  return sendListMenu(sock, message.chat, {
    title: t('pokemon.shop.title'),
    body: `${t('pokemon.shop.balance', { coins: (wallet.coins || 0).toLocaleString() })}\n${t('pokemon.shop.choose_category')}`,
    footer: t('pokemon.shop.footer'),
    buttonText: t('pokemon.shop.choose_category_button'),
    sections
  }, { quoted: message.raw, fallbackText: plainCategoryList(ctx.prefix, categories, wallet) });
}

async function showCategory(sock, message, ctx, source, slug) {
  const t = translatorFor(message);
  const locale = getPokemonLocale(message);
  await ensureMarketReady();
  const market = getMarketCatalog();
  const omega = getOmegaMarketCatalog();
  const groups = buildShopCategories(market, omega, locale);
  const group = groups.find((entry) => entry.source === source && entry.slug === slug);
  if (!group) return message.reply(box(t('pokemon.shop.category.missing'), [t('pokemon.shop.category.missing.body', { prefix: ctx.prefix })]));
  const wallet = getAccount(senderOf(message)) || {};
  const rows = group.items.map((item) => ({
    id: `shop:item:${source}:${slug}:${encodeURIComponent(item.id)}`,
    title: `${item.emoji || '📦'} ${item.displayName} · ${Number(item.price).toLocaleString()} 🪙`,
      description: `${item.requiresPrestige ? `${translate('pokemon.shop.category.prestige_level', { level: item.requiresPrestige }, locale)} · ` : ''}${String(pokemonItemDescription(item, locale) || t('pokemon.shop.item.description')).replace(/\s+/g, ' ').slice(0, 65)}`
  }));
  const fallback = box(group.title, [
    t('pokemon.shop.balance', { coins: (wallet.coins || 0).toLocaleString() }),
    t('pokemon.shop.category.select_item'),
    '',
    ...group.items.map((item) => t('pokemon.shop.category.item_line', {
      item: `${item.emoji || '📦'} ${item.displayName}`, price: Number(item.price).toLocaleString(),
      tax: t('pokemon.shop.item.tax'), description: pokemonItemDescription(item, locale) || t('pokemon.shop.item.description'),
      command: `${ctx.prefix}shop buy ${item.id}`
    })),
    '',
    t('pokemon.shop.category.back_line', { command: `${ctx.prefix}shop` })
  ]);
  return sendListMenu(sock, message.chat, {
    title: `🛍️ ${group.title}`,
    body: `${t('pokemon.shop.balance', { coins: (wallet.coins || 0).toLocaleString() })}\n${t('pokemon.shop.category.checkout_hint')}`,
    footer: source === 'omega' ? t('pokemon.shop.category.prestige_hint') : t('pokemon.shop.choose_category'),
    buttonText: t('pokemon.shop.show_items_button'),
    sections: [{ title: group.title, rows }, { title: t('pokemon.shop.navigation'), rows: [{ id: 'shop:home', title: t('pokemon.shop.back_categories'), description: t('pokemon.shop.all_categories') }] }]
  }, { quoted: message.raw, fallbackText: fallback });
}

async function confirmItem(sock, message, ctx, source, slug, encodedId) {
  const t = translatorFor(message);
  const locale = getPokemonLocale(message);
  await ensureMarketReady();
  let itemId;
  try { itemId = decodeURIComponent(encodedId); } catch { itemId = ''; }
  const market = getMarketCatalog();
  const omega = getOmegaMarketCatalog();
  const catalog = source === 'omega' ? omega : source === 'standard' ? market : {};
  const item = catalog[itemId];
  const group = buildShopCategories(market, omega, locale).find((entry) => entry.source === source && entry.slug === slug);
  if (!item || !group || !group.items.some((entry) => entry.id === itemId)) {
    return message.reply(box(t('pokemon.shop.item.unavailable'), [t('pokemon.shop.item.unavailable.body', { prefix: ctx.prefix })]));
  }
  const wallet = getAccount(senderOf(message)) || {};
  const displayName = pokemonItemName(itemId, locale);
  const basePrice = wallet.customTitle ? Math.floor(Number(item.price) * 0.85) : Number(item.price);
  const tax = Math.ceil(basePrice * TAX_RATE);
  const body = box(`${t('pokemon.shop.confirm.title')}: ${displayName}`, [
    `${item.emoji || '📦'} *${displayName}*`, pokemonItemDescription({ ...item, id: itemId }, locale) || t('pokemon.shop.item.description'), '',
    t('pokemon.shop.confirm.price', { amount: basePrice.toLocaleString() }),
    t('pokemon.shop.confirm.tax', { amount: tax.toLocaleString() }),
    t('pokemon.shop.confirm.total', { amount: (basePrice + tax).toLocaleString() }),
    t('pokemon.shop.confirm.balance', { amount: (wallet.coins || 0).toLocaleString() }),
    item.requiresPrestige ? t('pokemon.shop.confirm.prestige', { level: item.requiresPrestige }) : '',
    '', t('pokemon.shop.confirm.no_charge')
  ].filter(Boolean));
  const buyCommand = `${ctx.prefix}shop buy ${itemId}`;
  const fallback = `${body}\n\n${t('pokemon.shop.confirm.prompt', { command: buyCommand })}\n${t('pokemon.shop.confirm.cancel_prompt', { command: `${ctx.prefix}shop` })}`;
  return sendButtons(sock, message.chat, {
    title: t('pokemon.shop.confirm.title'), body, footer: t('pokemon.shop.confirm.footer'),
    buttons: [
      { type: 'reply', text: t('pokemon.shop.confirm.buy_button', { name: displayName }), id: buyCommand },
      { type: 'reply', text: t('pokemon.shop.confirm.back_button'), id: `shop:category:${source}:${slug}` }
    ]
  }, { quoted: message.raw, fallbackText: fallback });
}

export function resolveItemKey(itemName, catalog, locale = 'ar') {
  const q = itemName.toLowerCase().trim();
  if (!q) return null;

  for (const [id, details] of Object.entries(catalog)) {
    if (id === q) return id;
    if (details.displayName?.toLowerCase() === q || [locale, 'ar', 'en'].some((language) => pokemonItemName(id, language).toLowerCase() === q)) return id;
    if ((details.aliases || []).some((a) => String(a).toLowerCase() === q)) return id;
  }

  const matches = new Set();
  for (const [id, details] of Object.entries(catalog)) {
    const names = [id, details.displayName, pokemonItemName(id, locale), pokemonItemName(id, 'ar'), pokemonItemName(id, 'en'), ...(details.aliases || [])]
      .filter(Boolean).map((value) => String(value).toLowerCase());
    if (names.some((name) => name.startsWith(q) || q.startsWith(name))) matches.add(id);
  }
  return matches.size === 1 ? [...matches][0] : null;
}

export default {
  name: 'shop',
  aliases: ['pokemart', 'mart', 'store', 'market'],
  category: 'games',
  description: 'تصفح متجر Pokémon حسب الفئة، مع تأكيد تفاعلي قبل الشراء.',
  usage: '[category <standard|omega> <category>|buy <item> [qty]|help]',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    await ensureMarketReady();

    const sub = (args[0] || '').toLowerCase();

    if (sub === 'help') {
      return message.reply(box(t('pokemon.shop.help.title'), [t('pokemon.shop.help.body', { prefix: ctx.prefix })]));
    }

    if (sub === 'buy' || sub === 'purchase') {
      const itemQuery = args.slice(1).join(' ').trim();
      if (!itemQuery) {
        return message.reply(usage(this, ctx.prefix, t('pokemon.shop.buy.usage', { prefix: ctx.prefix })));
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
        return message.reply(box(t('pokemon.shop.empty.title'), [t('pokemon.shop.empty.body')]));
      }

      const locale = getPokemonLocale(message);
      const itemKey = resolveItemKey(itemName, catalog, locale);
      if (!itemKey) {
        const suggestions = Object.keys(catalog)
          .map((id) => pokemonItemName(id, locale))
          .slice(0, 8)
          .join(', ');
        return message.reply(box(t('pokemon.shop.not_found.title'), [t('pokemon.shop.not_found.body', { item: itemName, suggestions: suggestions || t('pokemon.shop.no_items'), prefix: ctx.prefix })]));
      }

      const result = await buyItem(userKey, itemKey, qty);
      if (!result.success) {
        if (result.reason === 'insufficient_coins') {
          return message.reply(box(t('pokemon.shop.not_enough.title'), [t('pokemon.shop.not_enough.body', { needed: (result.needed || 0).toLocaleString(), have: (result.have || 0).toLocaleString(), prefix: ctx.prefix })]));
        }
        if (result.reason === 'prestige_required') {
          return message.reply(box(t('pokemon.shop.prestige_required.title'), [t('pokemon.shop.prestige_required.body', { needed: result.need, have: result.have })]));
        }
        return message.reply(box(t('pokemon.shop.purchase_failed.title'), [t('pokemon.shop.purchase_failed.body')]));
      }

      return message.reply(box(t('pokemon.shop.purchase.title'), [t('pokemon.shop.purchase.body', {
        item: pokemonItemName(itemKey, locale), quantity: result.quantity,
        spent: (result.spent || 0).toLocaleString(), tax: (result.taxAmount || 0).toLocaleString(),
        balance: (result.newBalance || 0).toLocaleString(), prefix: ctx.prefix
      })]));
    }

    if (sub === 'category') {
      const source = (args[1] || '').toLowerCase();
      const slug = (args[2] || '').toLowerCase();
      if (source && slug) return showCategory(sock, message, ctx, source, slug);
    }

    return showShopHome(sock, message, ctx);
  },
  async onSelect(sock, message, parts, ctx) {
    if (parts[0] === 'home') return showShopHome(sock, message, ctx);
    if (parts[0] === 'category' && parts.length >= 3) {
      return showCategory(sock, message, ctx, parts[1], parts[2]);
    }
    if (parts[0] === 'item' && parts.length >= 4) {
      return confirmItem(sock, message, ctx, parts[1], parts[2], parts.slice(3).join(':'));
    }
    return message.reply(box(translatorFor(message)('pokemon.shop.title'), [translatorFor(message)('pokemon.shop.open_again', { prefix: ctx.prefix })]));
  }
};
