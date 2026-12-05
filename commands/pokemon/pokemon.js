/**
 * Main Pokemon command - list, details, sell, buy
 * Ported from Kitsune's commands/pokemon/pokemon.js
 */

import { personKey, senderOf } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { typeEmoji, getLevelBadge } from '../../systems/pokemon/constants.js';
import { getPokemonLocale, pokemonDescription, translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'pokemon',
  aliases: ['pkmn', 'pk'],
  category: 'games',
  description: 'Pokemon commands. Usage: .pokemon list | .pokemon details <name> [@user] | .pokemon sell <cost> <name> | .pokemon buy @user <name>',
  usage: 'list|details|sell|buy [args...]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const userKey = personKey(senderOf(message));
    const subcommand = (args[0] || '').toLowerCase();

    if (subcommand === 'list') {
      return handleList(sock, message, args.slice(1), userKey, ctx, t);
    } else if (subcommand === 'details' || subcommand === 'detail' || subcommand === 'info') {
      return handleDetails(sock, message, args.slice(1), userKey, ctx, t);
    } else if (subcommand === 'sell') {
      return handleSell(sock, message, args.slice(1), userKey, ctx, t);
    } else if (subcommand === 'buy') {
      return handleBuy(sock, message, args.slice(1), userKey, ctx, t);
    } else {
      return message.reply(box(t('pokemon.main.title'), [t('pokemon.main.help', { prefix: ctx.prefix })]));
    }
  }
};

async function handleList(sock, message, args, userKey, ctx, t) {
  const senderName = message.pushName || t('pokemon.main.trainer.fallback');
  const dex = await pokemonStore.getUserPokedex(userKey);
  const stats = await pokemonStore.getUserStats(userKey);

  if (dex.length === 0) {
    return message.reply(box(t('pokemon.main.empty.title'), [t('pokemon.main.empty', { name: senderName, prefix: ctx.prefix })]));
  }

  let page = 1;
  let tag = '';
  if (args.length > 0) {
    const lastArg = args[args.length - 1];
    if (!isNaN(parseInt(lastArg))) {
      page = parseInt(lastArg) || 1;
      tag = args.slice(0, args.length - 1).join(' ').trim();
    } else {
      tag = args.join(' ').trim();
    }
  }

  let filteredDex = dex;
  if (tag) {
    const tagLower = tag.toLowerCase();
    if (tagLower === 'legendary') {
      filteredDex = dex.filter(p => {
        const meta = pokemonStore.pokemonMetaMap?.[p.name.toLowerCase()];
        return meta?.isLeg;
      });
    } else if (tagLower === 'mythical' || tagLower === 'mythiccal') {
      filteredDex = dex.filter(p => {
        const meta = pokemonStore.pokemonMetaMap?.[p.name.toLowerCase()];
        return meta?.isMyth;
      });
    } else {
      filteredDex = dex.filter(p => p.name.toLowerCase().includes(tagLower));
    }
  }

  if (filteredDex.length === 0) {
    return message.reply(box(t('pokemon.main.no_matches.title'), [t('pokemon.main.no_matches', { name: senderName, tag })]));
  }

  const perPage = 15;
  const totalPages = Math.ceil(filteredDex.length / perPage);
  if (page < 1) page = 1;
  if (page > totalPages) page = totalPages;

  const startIdx = (page - 1) * perPage;
  const pageItems = filteredDex.slice(startIdx, startIdx + perPage);

  let list = `\n    ${t('pokemon.main.list.title', { name: senderName })}\n`;
  list += `\n\n`;
  list += `${t('pokemon.main.list.summary', { total: stats.total, unique: stats.unique })}\n`;
  if (tag) {
    list += `${t('pokemon.main.list.filter', { tag, count: filteredDex.length })}\n`;
  }
  list += `━━━━━━━━━━━━━━━━━━━━━━\n`;

  for (let i = 0; i < pageItems.length; i++) {
    const p = pageItems[i];
    const rank = startIdx + i + 1;
    const lvlBadge = getLevelBadge(p.bestLevel);
    list += `${t('pokemon.main.list.row', { badge: lvlBadge, rank, name: p.name, level: p.bestLevel, count: p.count })}\n`;
  }

  list += `━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  if (totalPages > 1) {
    const nextPrompt = page < totalPages ? t('pokemon.main.list.next', { prefix: ctx.prefix, tag: tag ? `${tag} ` : '', page: page + 1 }) : '';
    list += `${t('pokemon.main.list.page', { page, pages: totalPages })}${nextPrompt}\n`;
  }
  list += `${t('pokemon.main.list.details', { prefix: ctx.prefix })}\n`;
  list += t('pokemon.main.motto');

  await message.reply(list);
}

async function handleDetails(sock, message, args, userKey, ctx, t) {
  const mentions = message.mentions || [];
  let targetKey = userKey;
  let targetName = message.pushName || t('pokemon.main.trainer.fallback');

  if (mentions.length > 0) {
    const targetJid = mentions[0];
    const num = String(targetJid).split('@')[0].split(':')[0];
    targetKey = personKey({ number: num.includes('-') ? '' : num, lid: num });
    targetName = num;
    args = args.filter(a => !a.startsWith('@'));
  }

  const pokemonName = args.join(' ').trim();
  if (!pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, t('pokemon.main.details.usage', { prefix: ctx.prefix })));
  }

  const details = await pokemonStore.getPokemonDetails(targetKey, pokemonName);
  if (!details) {
    return message.reply(box(t('pokemon.main.details.not_found.title'), [t('pokemon.main.details.not_found', { trainer: targetName, pokemon: pokemonName })]));
  }

  const typeStr = (details.types || []).map(type => `${typeEmoji(type)} ${t(`pokemon.type.${String(type).toLowerCase()}`)}`).join(' | ');
  const prestigeMult = details.prestigeMultiplier || 1;
  const inheritedPrestige = details.inheritedPrestige || 0;
  const isInherited = inheritedPrestige > 0 && prestigeMult > 1;
  const prestigeLabel = isInherited ? t('pokemon.main.label.inherited') : t('pokemon.main.label.prestige');
  const prestigeStr = prestigeMult > 1 ? `\n  🌟 *${prestigeLabel}:* ×${prestigeMult}\n` : '';

  let bst = 0;
  let statsBlock = '';
  if (details.baseStats) {
    const bs = details.baseStats;
    bst = (bs.hp || 0) + (bs.atk || 0) + (bs.def || 0) + (bs.spAtk || 0) + (bs.spDef || 0) + (bs.speed || 0);
    statsBlock = `📊 *${t(prestigeMult > 1 ? 'pokemon.main.label.boosted_stats' : 'pokemon.main.label.stats')}:*${prestigeStr}` +
      `${t('pokemon.main.stats.row_one', { hp: bs.hp ?? '??', atk: bs.atk ?? '??' })}\n` +
      `${t('pokemon.main.stats.row_two', { def: bs.def ?? '??', spAtk: bs.spAtk ?? '??' })}\n` +
      `${t('pokemon.main.stats.row_three', { spDef: bs.spDef ?? '??', speed: bs.speed ?? '??' })}\n` +
      `${t('pokemon.main.stats.total', { total: `${bst}${prestigeMult > 1 ? ` (×${prestigeMult})` : ''}` })}\n\n`;
  }

  let rarityBadge = t(`pokemon.main.rarity.${details.rarity?.toLowerCase()}`);
  if (rarityBadge.startsWith('pokemon.main.rarity.')) rarityBadge = t('pokemon.main.label.common');
  if (details.isLegendary) rarityBadge = t('pokemon.main.label.legendary');
  else if (details.isMythical) rarityBadge = t('pokemon.main.label.mythical');

  let cardText = '';
  const nameLower = details.name.toLowerCase();

  if (details.rarity === 'easter egg') {
    cardText = `💎 *${details.name}*\n\n` +
      `${t('pokemon.main.label.trainer')}: *${targetName}*\n` +
      `${t('pokemon.main.label.rarity')}: ${t('pokemon.main.label.egg')}\n` +
      `${t('pokemon.main.label.level')}: *${details.bestLevel}*\n\n` + statsBlock;
  } else {
    cardText = `${t('pokemon.main.card.title', { name: details.name })}\n\n` +
      `👤 ${t('pokemon.main.label.trainer')}: ${targetName}\n` +
      `🆔 ${t('pokemon.main.label.dex')}: #${details.dexId}\n` +
      `⭐ ${t('pokemon.main.label.rarity')}: ${rarityBadge}\n` +
      `🔖 ${t('pokemon.main.label.type')}: ${typeStr}\n` +
      `📈 ${t('pokemon.main.label.level')}: ${details.bestLevel}\n` +
      `📦 ${t('pokemon.main.label.copies')}: ×${details.count}\n\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` + statsBlock;

    if (details.abilities && details.abilities.length > 0) {
      cardText += `✨ *${t('pokemon.main.label.abilities')}:*\n`;
      for (const ab of details.abilities) {
        const hiddenBadge = ab.isHidden ? ` _(${t('pokemon.main.label.hidden')})_` : '';
        cardText += `  ▸ *${ab.name}*${hiddenBadge}\n    _${ab.effect || ab.shortEffect || t('pokemon.main.label.no_details')}_\n`;
      }
      cardText += `\n`;
    }

    const damagingAttacks = (details.attacks || []).filter(a => a && typeof a.power === 'number' && a.power > 0);
    if (damagingAttacks.length > 0) {
      cardText += `⚔️ *${t('pokemon.main.label.moves')}:*\n`;
      for (const atk of damagingAttacks.slice(0, 4)) {
        const accuracy = atk.accuracy ? ` · ${t('pokemon.main.move.accuracy', { accuracy: atk.accuracy })}` : '';
        cardText += `  ▸ *${atk.name}* (${t(`pokemon.type.${String(atk.type).toLowerCase()}`)}) — ${t('pokemon.main.move.power', { power: atk.power })}${accuracy}\n`;
      }
      cardText += `\n`;
    }

    if (details.description) {
      cardText += `📜 *${t('pokemon.main.label.entry')}:*\n_"${pokemonDescription(details.description, getPokemonLocale(message))}"_\n\n`;
    }

    cardText += `━━━━━━━━━━━━━━━━━━━━\n${t('pokemon.main.card.footer')}`;
  }

  // Send card image via native Baileys
  if (details.cardImage) {
    try {
      await sock.sendMessage(message.chat, {
        image: { url: details.cardImage },
        caption: cardText
      });
      return;
    } catch (err) {
      console.warn('[Pokemon] Card image send failed:', err.message);
    }
  }

  await message.reply(cardText);
}

async function handleSell(sock, message, args, userKey, ctx, t) {
  if (args.length < 2) {
    return message.reply(usage(ctx.command, ctx.prefix, t('pokemon.main.sell.usage', { prefix: ctx.prefix })));
  }

  const costStr = args[0];
  const cost = parseInt(costStr);
  if (isNaN(cost) || cost <= 0) {
    return message.reply(box(t('pokemon.main.sell.invalid.title'), [t('pokemon.main.sell.invalid', { prefix: ctx.prefix })]));
  }

  let pokemonName = args.slice(1).join(' ').trim();
  if ((pokemonName.startsWith('"') && pokemonName.endsWith('"')) || (pokemonName.startsWith("'") && pokemonName.endsWith("'"))) {
    pokemonName = pokemonName.slice(1, -1).trim();
  }

  if (!pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, t('pokemon.main.details.usage', { prefix: ctx.prefix })));
  }

  const result = await pokemonStore.sellPokemon(userKey, cost, pokemonName);

  if (!result.success) {
    const reasonKey = result.reason === 'not_owned' ? 'pokemon.main.sell.not_owned'
      : result.reason === 'invalid_price' ? 'pokemon.main.sell.invalid_price' : 'pokemon.main.sell.failed';
    return message.reply(box(t('pokemon.main.sell.failed.title'), [t(reasonKey, { pokemon: pokemonName })]));
  }

  const taxOnListing = Math.ceil(result.price * 0.18);
  return message.reply(box(t('pokemon.main.sell.success.title'), [t('pokemon.main.sell.success', {
    pokemon: result.pokemonName, level: result.level, price: result.price.toLocaleString(),
    tax: taxOnListing.toLocaleString(), total: (result.price + taxOnListing).toLocaleString(), prefix: ctx.prefix
  })]));
}

async function handleBuy(sock, message, args, userKey, ctx, t) {
  const mentions = message.mentions || [];
  const cleanedArgs = args.filter(a => !a.startsWith('@'));

  let pokemonName = cleanedArgs.join(' ').trim();
  if ((pokemonName.startsWith('"') && pokemonName.endsWith('"')) || (pokemonName.startsWith("'") && pokemonName.endsWith("'"))) {
    pokemonName = pokemonName.slice(1, -1).trim();
  }

  if (mentions.length === 0 || !pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, t('pokemon.main.buy.usage', { prefix: ctx.prefix })));
  }

  const sellerJid = mentions[0];
  const sellerNum = String(sellerJid).split('@')[0].split(':')[0];
  const sellerKey = personKey({ number: sellerNum.includes('-') ? '' : sellerNum, lid: sellerNum });

  const result = await pokemonStore.buyPokemon(userKey, sellerKey, pokemonName);
  if (!result.success) {
    const reasonKey = result.reason === 'not_listed' ? 'pokemon.main.buy.not_listed'
      : result.reason === 'insufficient_coins' ? 'pokemon.main.buy.funds'
      : result.reason === 'cannot_buy_own' ? 'pokemon.main.buy.own' : 'pokemon.main.buy.failed';
    return message.reply(box(t('pokemon.main.buy.failed.title'), [t(reasonKey, { pokemon: pokemonName, have: result.have, needed: result.needed })]));
  }

  return message.reply(box(t('pokemon.main.buy.success.title'), [t('pokemon.main.buy.success', {
    pokemon: result.pokemonName, level: result.level, paid: result.paid?.toLocaleString?.() || result.paid
  })]));
}
