/**
 * Main Pokemon command - list, details, sell, buy
 * Ported from Kitsune's commands/pokemon/pokemon.js
 */

import { personKey, senderOf } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { typeEmoji, getLevelBadge, RARITY_BADGES } from '../../systems/pokemon/constants.js';
import { OWNER_NAME } from '../../config/config.js';

export default {
  name: 'pokemon',
  aliases: ['pkmn', 'pk'],
  category: 'games',
  description: 'Pokemon commands. Usage: .pokemon list | .pokemon details <name> [@user] | .pokemon sell <cost> <name> | .pokemon buy @user <name>',
  usage: 'list|details|sell|buy [args...]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const userKey = personKey(senderOf(message));
    const subcommand = (args[0] || '').toLowerCase();

    if (subcommand === 'list') {
      return handleList(sock, message, args.slice(1), userKey, ctx);
    } else if (subcommand === 'details' || subcommand === 'detail' || subcommand === 'info') {
      return handleDetails(sock, message, args.slice(1), userKey, ctx);
    } else if (subcommand === 'sell') {
      return handleSell(sock, message, args.slice(1), userKey, ctx);
    } else if (subcommand === 'buy') {
      return handleBuy(sock, message, args.slice(1), userKey, ctx);
    } else {
      return message.reply(box('POKÉMON COMMAND SYSTEM', [
        '📝 *Usages & Descriptions:*',
        '',
        '  ▸ `.pokemon list [tag] [page]`',
        '    _View your caught Pokémon. Filter by \'legendary\', \'mythical\', or name._',
        '',
        '  ▸ `.pokemon details <name> [@user]`',
        '    _View RPG stats, types, moves, abilities, and card image._',
        '',
        '  ▸ `.pokepower [page]`',
        '    _Browse all spawnable Pokémon from weakest to strongest._',
        '',
        '  ▸ `.pokemon sell <cost> <pokemon name>`',
        '    _List a Pokémon for sale in the marketplace._',
        '',
        '  ▸ `.pokemon buy @user <pokemon name>`',
        '    _Buy another trainer\'s listed Pokémon._',
        '',
        '  ▸ `.pokedex inspect @user [tag] [page]`',
        '    _Inspect another trainer\'s Pokémon collection._',
        '',
        '━━━━━━━━━━━━━━━━━━━━━━',
        '_~Gotta catch \'em all!~_ ✨'
      ]));
    }
  }
};

async function handleList(sock, message, args, userKey, ctx) {
  const senderName = message.pushName || 'Trainer';
  const dex = await pokemonStore.getUserPokedex(userKey);
  const stats = await pokemonStore.getUserStats(userKey);

  if (dex.length === 0) {
    return message.reply(box('Empty Pokédex', [
      `📭 *${senderName}*, your Pokédex is empty!`,
      '',
      '_Wild Pokémon spawn every 25 messages._',
      '_When one appears, type:_',
      '`.catch <pokémon name>`',
      '',
      '_~Start your journey, trainer!~_ ✨'
    ]));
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
    return message.reply(box('No Matches', [
      `🔍 *${senderName}*, no Pokémon matching *"${tag}"* found in your Pokédex!`,
      '💡 _Try checking your spelling or filtering by legendary or mythical._'
    ]));
  }

  const perPage = 15;
  const totalPages = Math.ceil(filteredDex.length / perPage);
  if (page < 1) page = 1;
  if (page > totalPages) page = totalPages;

  const startIdx = (page - 1) * perPage;
  const pageItems = filteredDex.slice(startIdx, startIdx + perPage);

  let list = `\n    📖 *${senderName.toUpperCase()}'S POKÉDEX* 📖\n`;
  list += `\n\n`;
  list += `🏆 *Total Caught:* ${stats.total} | *Unique:* ${stats.unique}\n`;
  if (tag) {
    list += `🔍 *Filter:* "${tag}" (Matches: ${filteredDex.length})\n`;
  }
  list += `━━━━━━━━━━━━━━━━━━━━━━\n`;

  for (let i = 0; i < pageItems.length; i++) {
    const p = pageItems[i];
    const rank = startIdx + i + 1;
    const lvlBadge = getLevelBadge(p.bestLevel);
    list += `${lvlBadge} *#${rank}* │ *${p.name}* — Lv.${p.bestLevel} (×${p.count})\n`;
  }

  list += `━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  if (totalPages > 1) {
    const nextPrompt = page < totalPages ? ` — \`.pokemon list ${tag ? tag + ' ' : ''}${page + 1}\`` : '';
    list += `📄 _Page ${page}/${totalPages}_${nextPrompt}\n`;
  }
  list += `💡 _Use_ \`.pokemon details <name>\` _for card info._\n`;
  list += `_~Gotta catch 'em all!~_ ✨`;

  await message.reply(list);
}

async function handleDetails(sock, message, args, userKey, ctx) {
  const mentions = message.mentions || [];
  let targetKey = userKey;
  let targetName = message.pushName || 'Trainer';

  if (mentions.length > 0) {
    const targetJid = mentions[0];
    const num = String(targetJid).split('@')[0].split(':')[0];
    targetKey = personKey({ number: num.includes('-') ? '' : num, lid: num });
    targetName = num;
    args = args.filter(a => !a.startsWith('@'));
  }

  const pokemonName = args.join(' ').trim();
  if (!pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Please specify a Pokemon name. Usage: .pokemon details <name> [@user]'));
  }

  const details = await pokemonStore.getPokemonDetails(targetKey, pokemonName);
  if (!details) {
    return message.reply(box('Not Found', [
      `❌ *${targetName}* doesn't have a *${pokemonName}* in their Pokédex!`,
      '_Catch one first when it spawns!_ 🎯'
    ]));
  }

  const typeStr = (details.types || []).map(t => `${typeEmoji(t)} ${t}`).join(' | ');
  const prestigeMult = details.prestigeMultiplier || 1;
  const inheritedPrestige = details.inheritedPrestige || 0;
  const isInherited = inheritedPrestige > 0 && prestigeMult > 1;
  const prestigeLabel = isInherited ? 'INHERITED PRESTIGE BOOST' : 'PRESTIGE BOOST';
  const prestigeStr = prestigeMult > 1 ? `\n  🌟 *${prestigeLabel}:* ×${prestigeMult} applied to all stats!\n` : '';

  let bst = 0;
  let statsBlock = '';
  if (details.baseStats) {
    const bs = details.baseStats;
    bst = (bs.hp || 0) + (bs.atk || 0) + (bs.def || 0) + (bs.spAtk || 0) + (bs.spDef || 0) + (bs.speed || 0);
    statsBlock = `📊 *${prestigeMult > 1 ? 'BOOSTED ' : ''}STATS:*${prestigeStr}` +
      `  ❤️ *HP:* ${bs.hp || '??'}  │  ⚔️ *ATK:* ${bs.atk || '??'}  │  🛡️ *DEF:* ${bs.def || '??'}\n` +
      `  🔮 *SP.ATK:* ${bs.spAtk || '??'}  │  🛡️ *SP.DEF:* ${bs.spDef || '??'}  │  ⚡ *SPEED:* ${bs.speed || '??'}\n` +
      `  📈 *BST:* ${bst}${prestigeMult > 1 ? ` (×${prestigeMult})` : ''}\n\n`;
  }

  let rarityBadge = RARITY_BADGES[details.rarity?.toLowerCase()] || '⬜ Common';
  if (details.isLegendary) rarityBadge = '👑 *LEGENDARY*';
  else if (details.isMythical) rarityBadge = '✨ *MYTHICAL*';

  let cardText = '';
  const nameLower = details.name.toLowerCase();

  if (details.rarity === 'easter egg') {
    cardText = `💎 *${details.name.toUpperCase()}*\n\n` +
      `Trainer: *${targetName}*\n` +
      `Rarity: 🚨 EASTER EGG\n` +
      `Level: *${details.bestLevel}*\n\n` + statsBlock;
  } else {
    cardText = `🔎 *POKÉDEX: ${details.name.toUpperCase()}*\n\n` +
      `👤 Trainer: ${targetName}\n` +
      `🆔 Dex: #${details.dexId}\n` +
      `⭐ Rarity: ${rarityBadge}\n` +
      `🔖 Type: ${typeStr}\n` +
      `📈 Best Level: ${details.bestLevel}\n` +
      `📦 Copies: ×${details.count}\n\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` + statsBlock;

    if (details.abilities && details.abilities.length > 0) {
      cardText += `✨ *ABILITIES:*\n`;
      for (const ab of details.abilities) {
        const hiddenBadge = ab.isHidden ? ' _(Hidden)_' : '';
        cardText += `  ▸ *${ab.name}*${hiddenBadge}\n    _${ab.effect || ab.shortEffect || 'No details.'}_\n`;
      }
      cardText += `\n`;
    }

    const damagingAttacks = (details.attacks || []).filter(a => a && typeof a.power === 'number' && a.power > 0);
    if (damagingAttacks.length > 0) {
      cardText += `⚔️ *MOVES:*\n`;
      for (const atk of damagingAttacks.slice(0, 4)) {
        const accStr = atk.accuracy ? ` │ ACC: ${atk.accuracy}%` : '';
        cardText += `  ▸ *${atk.name}* (${atk.type}) │ PWR: ${atk.power}${accStr}\n`;
      }
      cardText += `\n`;
    }

    if (details.description) {
      cardText += `📜 *Entry:*\n_"${details.description}"_\n\n`;
    }

    cardText += `━━━━━━━━━━━━━━━━━━━━\n_~NEO Pokédex~_`;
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

async function handleSell(sock, message, args, userKey, ctx) {
  if (args.length < 2) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Usage: .pokemon sell <cost> <pokemon name>'));
  }

  const costStr = args[0];
  const cost = parseInt(costStr);
  if (isNaN(cost) || cost <= 0) {
    return message.reply(box('Invalid Price', [
      '❌ *Invalid Price!*',
      'Usage: `.pokemon sell <cost> <pokemon name>`',
      'Example: `.pokemon sell 5000 Charizard`'
    ]));
  }

  let pokemonName = args.slice(1).join(' ').trim();
  if ((pokemonName.startsWith('"') && pokemonName.endsWith('"')) || (pokemonName.startsWith("'") && pokemonName.endsWith("'"))) {
    pokemonName = pokemonName.slice(1, -1).trim();
  }

  if (!pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Please specify a Pokemon name.'));
  }

  const result = await pokemonStore.sellPokemon(userKey, cost, pokemonName);

  if (!result.success) {
    const reasonMessages = {
      not_owned: `❌ You do not own a *${pokemonName}*!`,
      invalid_price: `❌ Price must be positive.`
    };
    return message.reply(box('Sell Failed', [reasonMessages[result.reason] || '❌ Could not list.']));
  }

  const taxOnListing = Math.ceil(result.price * 0.18);
  return message.reply(box('MARKETPLACE LISTING', [
    `✅ Listed *${result.pokemonName}* (Lv.${result.level})`,
    `💰 Price: ${result.price.toLocaleString()}`,
    `🏛️ Buyer tax 18%: +${taxOnListing.toLocaleString()}`,
    `💲 Buyer pays: ${(result.price + taxOnListing).toLocaleString()}`,
    `_Buy with_ \`.pokemon buy @you ${result.pokemonName}\``
  ]));
}

async function handleBuy(sock, message, args, userKey, ctx) {
  const mentions = message.mentions || [];
  const cleanedArgs = args.filter(a => !a.startsWith('@'));

  let pokemonName = cleanedArgs.join(' ').trim();
  if ((pokemonName.startsWith('"') && pokemonName.endsWith('"')) || (pokemonName.startsWith("'") && pokemonName.endsWith("'"))) {
    pokemonName = pokemonName.slice(1, -1).trim();
  }

  if (mentions.length === 0 || !pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Usage: .pokemon buy @seller <pokemon name>'));
  }

  const sellerJid = mentions[0];
  const sellerNum = String(sellerJid).split('@')[0].split(':')[0];
  const sellerKey = personKey({ number: sellerNum.includes('-') ? '' : sellerNum, lid: sellerNum });

  const result = await pokemonStore.buyPokemon(userKey, sellerKey, pokemonName);
  if (!result.success) {
    const msgs = {
      not_listed: `❌ *${pokemonName}* is not listed by that trainer.`,
      insufficient_coins: `❌ Need more coins (have ${result.have}, need ${result.needed}).`,
      cannot_buy_own: '❌ Cannot buy your own listing.'
    };
    return message.reply(box('Buy Failed', [msgs[result.reason] || `❌ ${result.reason || 'Failed'}`]));
  }

  return message.reply(box('PURCHASE', [
    `✅ Bought *${result.pokemonName}* (Lv.${result.level})`,
    `💰 Paid: ${result.paid?.toLocaleString?.() || result.paid}`,
    '_Added to your Pokédex._'
  ]));
}
