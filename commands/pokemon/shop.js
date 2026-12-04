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

const CATEGORY_LABELS = {
  catching: ['🔴 كرات الصيد', 'كرات وأدوات التقاط Pokémon'],
  training: ['📈 التدريب', 'عناصر رفع المستوى والتطوير'],
  summoning: ['🕯️ الاستدعاء', 'استدعاء Pokémon محدد'],
  raid: ['🎟️ الغارات', 'أدوات دخول الغارات'],
  gacha: ['🧭 أمنيات', 'عناصر نظام الأمنيات'],
  special: ['✨ عناصر خاصة', 'عناصر ومكافآت مميزة'],
  pvp: ['⚔️ PvP', 'أدوات التحديات بين اللاعبين'],
  buff: ['🧪 التعزيزات', 'تأثيرات وتعزيزات خاصة'],
  utility: ['🛠️ أدوات مساعدة', 'أدوات وخدمات إضافية']
};
const TAX_RATE = 0.18;

function categorySlug(category) {
  return String(category || 'other').trim().toLowerCase().replace(/\s+/g, '_');
}

export function buildShopCategories(market = {}, omega = {}) {
  const result = [];
  for (const [source, catalog] of [['standard', market], ['omega', omega]]) {
    const groups = new Map();
    for (const [id, item] of Object.entries(catalog)) {
      const category = item.category || 'Other';
      const slug = categorySlug(category);
      if (!groups.has(slug)) groups.set(slug, { source, category, slug, items: [] });
      groups.get(slug).items.push({ id, ...item });
    }
    for (const group of groups.values()) {
      const presentation = CATEGORY_LABELS[group.category.toLowerCase()] || ['📦 أخرى', 'عناصر المتجر'];
      group.title = source === 'omega' ? `✨ Omega · ${presentation[0]}` : presentation[0];
      group.description = `${group.items.length} عنصر · ${source === 'omega' ? 'Prestige 1+' : presentation[1]}`;
      result.push(group);
    }
  }
  return result;
}

function plainCategoryList(prefix, categories, wallet) {
  return box('🛍️ POKÉMART', [
    `💰 رصيدك: *${(wallet.coins || 0).toLocaleString()} PokéCoins*`,
    'اختر فئة من القائمة التفاعلية أو استخدم أمر الفئة أدناه:',
    '',
    ...categories.map((group) => `• ${group.title} (${group.items.length}) — \`${prefix}shop category ${group.source} ${group.slug}\``),
    '',
    'تُضاف ضريبة 18% عند الشراء. تصفح المتجر لا يخصم أي رصيد.'
  ]);
}

async function showShopHome(sock, message, ctx) {
  await ensureMarketReady();
  const categories = buildShopCategories(getMarketCatalog(), getOmegaMarketCatalog());
  const wallet = getAccount(senderOf(message)) || {};
  if (!categories.length) return message.reply(box('🛍️ POKÉMART', ['تعذر تحميل كتالوج المتجر حالياً.']));
  const sections = ['standard', 'omega'].map((source) => ({
    title: source === 'omega' ? '✨ OMEGA · Prestige 1+' : '🛒 العناصر الأساسية',
    rows: categories.filter((group) => group.source === source).map((group) => ({
      id: `shop:category:${group.source}:${group.slug}`,
      title: group.title,
      description: group.description
    }))
  })).filter((section) => section.rows.length);
  return sendListMenu(sock, message.chat, {
    title: '🛍️ POKÉMART',
    body: `💰 رصيدك: ${(wallet.coins || 0).toLocaleString()} PokéCoins\nاختر الفئة لعرض العناصر والأسعار.`,
    footer: 'التصفح مجاني · ضريبة الشراء 18%',
    buttonText: 'اختر الفئة',
    sections
  }, { quoted: message.raw, fallbackText: plainCategoryList(ctx.prefix, categories, wallet) });
}

async function showCategory(sock, message, ctx, source, slug) {
  await ensureMarketReady();
  const market = getMarketCatalog();
  const omega = getOmegaMarketCatalog();
  const groups = buildShopCategories(market, omega);
  const group = groups.find((entry) => entry.source === source && entry.slug === slug);
  if (!group) return message.reply(box('فئة غير موجودة', [`استخدم \`${ctx.prefix}shop\` لعرض الفئات المتاحة.`]));
  const wallet = getAccount(senderOf(message)) || {};
  const rows = group.items.map((item) => ({
    id: `shop:item:${source}:${slug}:${encodeURIComponent(item.id)}`,
    title: `${item.emoji || '📦'} ${item.displayName} · ${Number(item.price).toLocaleString()} 🪙`,
    description: `${item.requiresPrestige ? `Prestige ${item.requiresPrestige}+ · ` : ''}${String(item.description || '').replace(/\s+/g, ' ').slice(0, 65)}`
  }));
  const fallback = box(group.title, [
    `💰 رصيدك: ${(wallet.coins || 0).toLocaleString()} PokéCoins`,
    'اختر منتجاً من القائمة لعرض تأكيد الشراء قبل الخصم.',
    '',
    ...group.items.map((item) => `${item.emoji || '📦'} *${item.displayName}* — ${Number(item.price).toLocaleString()} PokéCoins + ضريبة 18%\n${item.description || ''}\nللشراء: \`${ctx.prefix}shop buy ${item.id}\``),
    '',
    `العودة للفئات: \`${ctx.prefix}shop\``
  ]);
  return sendListMenu(sock, message.chat, {
    title: `🛍️ ${group.title}`,
    body: `💰 رصيدك: ${(wallet.coins || 0).toLocaleString()} PokéCoins\nاختر عنصراً لعرض صفحة التأكيد. سعر العنصر بالعملات وتُضاف ضريبة 18%.`,
    footer: source === 'omega' ? 'يتطلب Prestige المحدد للعنصر' : 'اختر منتجاً للمتابعة',
    buttonText: 'عرض العناصر',
    sections: [{ title: group.title, rows }, { title: 'التنقل', rows: [{ id: 'shop:home', title: '↩️ العودة إلى فئات المتجر', description: 'عرض جميع الفئات' }] }]
  }, { quoted: message.raw, fallbackText: fallback });
}

async function confirmItem(sock, message, ctx, source, slug, encodedId) {
  await ensureMarketReady();
  let itemId;
  try { itemId = decodeURIComponent(encodedId); } catch { itemId = ''; }
  const market = getMarketCatalog();
  const omega = getOmegaMarketCatalog();
  const catalog = source === 'omega' ? omega : source === 'standard' ? market : {};
  const item = catalog[itemId];
  const group = buildShopCategories(market, omega).find((entry) => entry.source === source && entry.slug === slug);
  if (!item || !group || !group.items.some((entry) => entry.id === itemId)) {
    return message.reply(box('عنصر غير متاح', [`ارجع إلى \`${ctx.prefix}shop\` واختر العنصر من جديد.`]));
  }
  const wallet = getAccount(senderOf(message)) || {};
  const basePrice = wallet.customTitle ? Math.floor(Number(item.price) * 0.85) : Number(item.price);
  const tax = Math.ceil(basePrice * TAX_RATE);
  const body = box(`تأكيد شراء ${item.displayName}`, [
    `${item.emoji || '📦'} *${item.displayName}*`, item.description || 'عنصر من متجر Pokémon.', '',
    `السعر بعد الخصم إن وجد: *${basePrice.toLocaleString()}* PokéCoins`,
    `الضريبة (18%): *${tax.toLocaleString()}* PokéCoins`,
    `الإجمالي: *${(basePrice + tax).toLocaleString()}* PokéCoins`,
    `رصيدك الحالي: *${(wallet.coins || 0).toLocaleString()}* PokéCoins`,
    item.requiresPrestige ? `يتطلب Prestige مستوى *${item.requiresPrestige}+*.` : '',
    '', 'لن يُخصم شيء حتى تضغط زر التأكيد.'
  ].filter(Boolean));
  const buyCommand = `${ctx.prefix}shop buy ${itemId}`;
  const fallback = `${body}\n\nللتأكيد اكتب: \`${buyCommand}\`\nللإلغاء: \`${ctx.prefix}shop\``;
  return sendButtons(sock, message.chat, {
    title: 'تأكيد الشراء', body, footer: 'راجع الإجمالي قبل التأكيد',
    buttons: [
      { type: 'reply', text: `✅ شراء ${item.displayName}`, id: buyCommand },
      { type: 'reply', text: '↩️ رجوع دون شراء', id: `shop:category:${source}:${slug}` }
    ]
  }, { quoted: message.raw, fallbackText: fallback });
}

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
  description: 'تصفح متجر Pokémon حسب الفئة، مع تأكيد تفاعلي قبل الشراء.',
  usage: '[category <standard|omega> <category>|buy <item> [qty]|help]',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    await ensureMarketReady();

    const sub = (args[0] || '').toLowerCase();

    if (sub === 'help') {
      return message.reply(box('SHOP HELP', [
        `\`${ctx.prefix}shop\` — افتح قائمة فئات المتجر`,
        `\`${ctx.prefix}shop category standard catching\` — افتح فئة مباشرة`,
        `\`${ctx.prefix}shop buy <item> [qty]\` — شراء مباشر`,
        '',
        'اختر فئة ثم منتجاً لمراجعة السعر والضريبة وتأكيد الشراء.',
        'تُضاف ضريبة 18%، وتتطلب عناصر Omega مستوى Prestige المناسب.',
        '',
        'أمثلة شراء مباشرة:',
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
    return message.reply(box('متجر Pokémon', [`استخدم \`${ctx.prefix}shop\` لفتح المتجر من جديد.`]));
  }
};
