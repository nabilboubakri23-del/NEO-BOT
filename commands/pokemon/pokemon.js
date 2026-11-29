/**
 * Main Pokemon command - list, details, sell, buy
 * Ported from Kitsune's commands/pokemon/pokemon.js
 */

import { personKey } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { typeEmoji, getLevelBadge, RARITY_BADGES } from '../../systems/pokemon/constants.js';
import { OWNER_NAME } from '../../config/config.js';

export default {
  name: 'pokemon',
  aliases: ['pkmn', 'pk'],
  category: 'pokemon',
  description: 'Pokemon commands. Usage: .pokemon list | .pokemon details <name> [@user] | .pokemon sell <cost> <name> | .pokemon buy @user <name>',
  usage: 'list|details|sell|buy [args...]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const groupId = message.chat;
    const userKey = personKey(message);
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

  let list = `\n    📖 *${senderName.toUpperCase()}'S POKÉDEX* 📖 ૮ ˶ᵔ ᵕ ᵔ˶ ა\n`;
  list += `\n\n`;
  list += `🏆 *Total Caught:* ${stats.total} | *Unique:* ${stats.unique} 🎀\n`;
  if (tag) {
    list += `🔍 *Filter:* "${tag}" (Matches: ${filteredDex.length}) ᡣ𐭩\n`;
  }
  list += `━━━━━━━━━━━━━━━━━━━━━━\n`;

  for (let i = 0; i < pageItems.length; i++) {
    const p = pageItems[i];
    const rank = startIdx + i + 1;
    const lvlBadge = getLevelBadge(p.bestLevel);
    list += `${lvlBadge} *#${rank}* │ *${p.name}* — Lv.${p.bestLevel} (×${p.count}) 🫧\n`;
  }

  list += `━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  if (totalPages > 1) {
    const nextPrompt = page < totalPages ? ` — \`.pokemon list ${tag ? tag + ' ' : ''}${page + 1}\`` : '';
    list += `📄 _Page ${page}/${totalPages}_${nextPrompt} ੈ✩‧₊˚\n`;
  }
  list += `💡 _Use_ \`.pokemon details <name>\` _for card info._ 🎧ྀི\n`;
  list += `_~Gotta catch 'em all!~_ ✨ 𓆩♡𓆪`;

  await message.reply(list);
}

async function handleDetails(sock, message, args, userKey, ctx) {
  // Check for mentions (target user)
  const mentions = message.mentionedJid || [];
  let targetKey = userKey;
  let targetName = message.pushName || 'Trainer';

  if (mentions.length > 0) {
    const targetJid = mentions[0];
    targetKey = personKey({ key: targetJid.split('@')[0] }) || targetJid;
    // We can't easily get pushName from mention, use JID
    targetName = targetJid.split('@')[0];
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

  const typeStr = details.types.map(t => `${typeEmoji(t)} ${t}`).join(' | ');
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

  // Special cards
  const nameLower = details.name.toLowerCase();
  if (nameLower === '30th celebration zorua' || nameLower === '30th celebration hisuian zorua') {
    cardText = `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  👑  *:･ﾟ✧*:･ﾟ✧\n` +
      `⠀⠀⠀ *${details.name.toUpperCase()}*\n` +
      `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  💎  *:･ﾟ✧*:･ﾟ✧\n\n` +
      `ꕥ 𝗧𝗥𝗔𝗜𝗡𝗘𝗥 »  *${targetName}*\n` +
      `ꕥ 𝗥𝗔𝗥𝗜𝗧𝗬  »  ${rarityBadge}\n` +
      `ꕥ 𝗟𝗘𝗩𝗘𝗟   »  *${details.bestLevel}* 🌟\n\n` +
      `⠀⠀ ✦ ━━━ 𝗘𝗫𝗖𝗟𝗨𝗦𝗜𝗩𝗘 𝗥𝗘𝗟𝗜𝗖 ━━━ ✦\n` +
      `_"An endgame phenomenon existing outside of space and time. This unobtainable trinket is a divine gift, directly awarded by ${OWNER_NAME} himself."_\n` +
      `⠀⠀ ✦ ━━━━━━━━━━━━━━━━━━━ ✦\n\n` +
      `⠀⠀⠀⠀ ⚜️ _Celestia Masterpiece_ ⚜️`;
  } else if (nameLower === 'sabrina carpenter') {
    cardText = `🎤 ✧･ﾟ: *✧･ﾟ:*  ⭐  *:･ﾟ✧*:･ﾟ✧ 🎤\n` +
      `      *${details.name.toUpperCase()}*\n` +
      `🎤 ✧･ﾟ: *✧･ﾟ:*  ⭐  *:･ﾟ✧*:･ﾟ✧ 🎤\n\n` +
      `🎵 𝗙𝗔𝗡    » *${targetName}*\n` +
      `✨ 𝗥𝗔𝗥𝗜𝗧𝗬 » 💿 *PLATINUM RECORD* 💿\n` +
      `📈 𝗟𝗘𝗩𝗘𝗟  » *${details.bestLevel}* 🌟\n\n` +
      `🎼 ━━━ 𝗩𝗜𝗣 𝗣𝗔𝗦𝗦 ━━━ 🎼\n` +
      `_"A rising pop sensation. Her voice alone can paralyze the audience with awe."_\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n\n` + statsBlock;
    if (details.attacks && details.attacks.length > 0) {
      cardText += `\n🎶 *PERFORMANCES:*\n`;
      for (const atk of details.attacks) {
        cardText += `  ▸ *${atk.name}*\n    _Power: ${atk.power || '--'} | Acc: ${atk.accuracy || '--'}_\n    _${atk.flavorText || ''}_\n`;
      }
      cardText += `\n`;
    }
    cardText += `    📻 _Chart Topper_ 📻`;
  } else if (nameLower === 'ai hoshino') {
    cardText = `🐰 ⋆⁺₊⋆ ☀︎ ⋆⁺₊⋆ 💖 ⋆⁺₊⋆ ☀︎ ⋆⁺₊⋆ 🐰\n` +
      `       *${details.name.toUpperCase()}*\n` +
      `🐰 ⋆⁺₊⋆ ☀︎ ⋆⁺₊⋆ 💖 ⋆⁺₊⋆ ☀︎ ⋆⁺₊⋆ 🐰\n\n` +
      `💌 𝗠𝗔𝗡𝗔𝗚𝗘𝗥 » *${targetName}*\n` +
      `🎀 𝗥𝗔𝗥𝗜𝗧𝗬  » 🌟 *PERFECT IDOL* 🌟\n` +
      `💖 𝗟𝗘𝗩𝗘𝗟   » *${details.bestLevel}* 🌟\n\n` +
      `🎭 ━━━ 𝗦𝗧𝗔𝗥𝗟𝗜𝗚𝗛𝗧 ━━━ 🎭\n` +
      `_"The ultimate idol. Her lies are her weapon, but her love for her fans is true."_\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n\n` + statsBlock;
    if (details.attacks && details.attacks.length > 0) {
      cardText += `\n🌟 *ABILITIES:*\n`;
      for (const atk of details.attacks) {
        cardText += `  ✨ *${atk.name}*\n    _Power: ${atk.power || '--'} | Acc: ${atk.accuracy || '--'}_\n    _${atk.flavorText || ''}_\n`;
      }
      cardText += `\n`;
    }
    cardText += `    🎤 _B-Komachi Center_ 🎤`;
  } else if (nameLower === 'ai hoshino ex') {
    cardText = `🌌 ☄. *. ⋆ 👑 ⋆. .* .☄ 🌌\n` +
      `     *${details.name.toUpperCase()}*\n` +
      `🌌 ☄. *. ⋆ 👑 ⋆. .* .☄ 🌌\n\n` +
      `💖 𝗠𝗔𝗡𝗔𝗚𝗘𝗥 » *${targetName}*\n` +
      `🌠 𝗥𝗔𝗥𝗜𝗧𝗬  » 🏆 *LEGENDARY IDOL EX* 🏆\n` +
      `📈 𝗟𝗘𝗩𝗘𝗟   » *${details.bestLevel}* 🌟\n\n` +
      `✨ ━━━ 𝗘𝗧𝗘𝗥𝗡𝗔𝗟 𝗦𝗧𝗔𝗥 ━━━ ✨\n` +
      `_"An existence that surpasses the sky. Her starlight will shine on forever."_\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n\n` + statsBlock;
    if (details.attacks && details.attacks.length > 0) {
      cardText += `\n🌠 *ULTIMATE MOVES:*\n`;
      for (const atk of details.attacks) {
        cardText += `  🌟 *${atk.name}*\n    _Power: ${atk.power || '--'} | Acc: ${atk.accuracy || '--'}_\n    _${atk.flavorText || ''}_\n`;
      }
      cardText += `\n`;
    }
    cardText += `    👑 _The Eternal Center_ 👑`;
  } else if (details.rarity === 'easter egg') {
    cardText = `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  💎  *:･ﾟ✧*:･ﾟ✧\n` +
      `⠀⠀⠀ *${details.name.toUpperCase()}*\n` +
      `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  💎  *:･ﾟ✧*:･ﾟ✧\n\n` +
      `ꕥ 𝗧𝗥𝗔𝗜𝗡𝗘𝗥 »  *${targetName}*\n` +
      `ꕥ 𝗥𝗔𝗥𝗜𝗧𝗬  »  🚨 *EASTER EGG* 🚨\n` +
      `ꕥ 𝗟𝗘𝗩𝗘𝗟   »  *${details.bestLevel}* 🌟\n\n` +
      `⠀⠀ ✦ ━━━ 𝗠𝗬𝗦𝗧𝗜𝗖 𝗔𝗥𝗧𝗜𝗙𝗔𝗖𝗧 ━━━ ✦\n` +
      `_"${details.description || 'A mysterious easter egg card.'}"_\n` +
      `⠀⠀ ✦ ━━━━━━━━━━━━━━━━━━━ ✦\n\n` + statsBlock;
    if (details.attacks && details.attacks.length > 0) {
      cardText += `\n⚔️ *ATTACKS:*\n`;
      for (const atk of details.attacks) {
        cardText += `  ▸ *${atk.name}* [${atk.type}]\n    _Power: ${atk.power || '--'} | Acc: ${atk.accuracy || '--'}_\n    _${atk.flavorText || ''}_\n`;
      }
      cardText += `\n`;
    }
    cardText += `⠀⠀⠀⠀ ⚜️ _Celestia Collectibles_ ⚜️`;
  } else {
    const genusStr = details.genus ? `│ 🏷️ _${details.genus}_` : '';
    const weightStr = details.weight ? `│ ⚖️ ${details.weight} kg` : '';
    const heightStr = details.height ? `│ 📏 ${details.height} m` : '';

    cardText = `\n    🔎 *POKÉDEX DETAILS: ${details.name.toUpperCase()}* 🔎 ૮꒰ ˶• ༝ •˶꒱ა ♡\n` +
      `\n\n` +
      `👤 *Trainer:* ${targetName} 🎀\n` +
      `🆔 *National Dex:* #${details.dexId} ᡣ𐭩\n` +
      `⭐ *Rarity:* ${rarityBadge} ੈ✩‧₊˚\n` +
      `🔖 *Type:* ${typeStr} 🫧\n` +
      `📈 *Pokedex Rank:* Level ${details.bestLevel} Best ୨୧\n` +
      `📦 *Copies Owned:* ×${details.count} 🎧ྀི\n` +
      `🧬 *Biology:* ${genusStr.replace('│ ', '')} ${weightStr} ${heightStr} ⋆.˚\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━\n` + statsBlock;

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
      cardText += `⚔️ *RPG MOVESET${prestigeMult > 1 ? ' (PRESTIGE BOOSTED)' : ' (BATTLE OFFENSIVE)'}:*\n`;
      for (const atk of damagingAttacks.slice(0, 4)) {
        const accStr = atk.accuracy ? ` │ ACC: ${atk.accuracy}%` : '';
        cardText += `  ▸ *${atk.name}* (${atk.type}) │ PWR: ${atk.power}${accStr}\n`;
        if (atk.flavorText || atk.effect) {
          cardText += `    _${atk.flavorText || atk.effect}_\n`;
        }
      }
      cardText += `\n`;
    }

    cardText += `📜 *Pokédex Entry:*\n_"${details.description}"_\n\n`;

    if (details.entries && details.entries.length > 1) {
      cardText += `📋 *All Owned Copies:*\n`;
      const levels = details.entries.slice(0, 10).map(e => {
        const lvlBadge = getLevelBadge(e.level);
        return `${lvlBadge} Lv.${e.level}`;
      });
      cardText += `  ` + levels.join(', ');
      if (details.entries.length > 10) {
        cardText += ` ...and ${details.entries.length - 10} more`;
      }
      cardText += `\n\n`;
    }

    cardText += `━━━━━━━━━━━━━━━━━━━━━━━━━\n` + `_~Kitsune Pokédex System~_ ✨ 𓆩♡𓆪`;
  }

  // Send card image
  if (details.cardImage) {
    try {
      const axios = (await import('axios')).default;
      const { MessageMedia } = await import('../../utils/baileysCompat.js');

      const response = await axios.get(details.cardImage, {
        responseType: 'arraybuffer',
        timeout: 15000
      });
      const base64 = Buffer.from(response.data).toString('base64');
      const media = new MessageMedia('image/png', base64, `${details.name}.png`);

      await sock.sendMessage(message.chat, { media });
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
      '❌ *Invalid Price!* ❌',
      '━━━━━━━━━━━━━━━━━━━━━━',
      '📝 *Usage:* `.pokemon sell <cost> <pokemon name>`',
      '💡 *Example:* `.pokemon sell 5000 Charizard`',
      '',
      '⚠️ _The cost must be a positive number._'
    ]));
  }

  let pokemonName = args.slice(1).join(' ').trim();
  if (pokemonName.startsWith('"') && pokemonName.endsWith('"')) {
    pokemonName = pokemonName.slice(1, -1).trim();
  } else if (pokemonName.startsWith("'") && pokemonName.endsWith("'")) {
    pokemonName = pokemonName.slice(1, -1).trim();
  }

  if (!pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Please specify a Pokemon name.'));
  }

  const result = await pokemonStore.sellPokemon(userKey, cost, pokemonName);

  if (!result.success) {
    const reasonMessages = {
      not_owned: `❌ *Error:* You do not own a *${pokemonName}*!`,
      invalid_price: `❌ *Error:* The listing price must be a positive amount!`
    };
    return message.reply(box('Sell Failed', [reasonMessages[result.reason] || `❌ *Error:* Could not list the Pokémon for sale.`]));
  }

  const taxOnListing = Math.ceil(result.price * 0.18);
  return message.reply(box('MARKETPLACE LISTING', [
    `✅ Successfully listed *${result.pokemonName}* (Lv.${result.level}) for sale!`,
    `💰 *Your Price:* ${result.price.toLocaleString()} PokéCoins`,
    `🏛️ *Buyer's Tax (18%):* +${taxOnListing.toLocaleString()} PokéCoins`,
    `💲 *Buyer's Total:* ${(result.price + taxOnListing).toLocaleString()} PokéCoins`,
    `📢 _Other players can now buy it using:_`,
    `\`.pokemon buy @${message.key?.remoteJid?.split('@')[0] || 'user'} ${result.pokemonName}\``
  ]));
}

async function handleBuy(sock, message, args, userKey, ctx) {
  const mentions = message.mentionedJid || [];
  const cleanedArgs = args.filter(a => !a.startsWith('@'));

  let pokemonName = cleanedArgs.join(' ').trim();
  if (pokemonName.startsWith('"') && pokemonName.endsWith('"')) {
    pokemonName = pokemonName.slice(1, -1).trim();
  } else if (pokemonName.startsWith("'") && pokemonName.endsWith("'")) {
    pokemonName = pokemonName.slice(1, -1).trim();
  }

  if (mentions.length === 0 || !pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Usage: .pokemon buy @user <pokemon name>'));
  }

  const sellerJid = mentions[0];
  const sellerKey = personKey({ key: sellerJid.split('@')[0] }) || sellerJid;
  const sellerName = sellerJid.split('@')[0];

  const result = await pokemonStore.buyPokemon(userKey, sellerKey, pokemonName);

  if (!result.success) {
    const reasonMessages = {
      buy_self: '❌ *Error:* You cannot buy your own Pokémon!',
      listing_not_found: `❌ *Error:* *${sellerName}* does not have a listing for *${pokemonName}*!`,
      insufficient_coins: `❌ *Error:* Insufficient PokéCoins!\n💰 *Listing Price:* ${result.basePrice.toLocaleString()} PokéCoins\n${result.taxAmount > 0 ? `🏛️ *Tax (18%):* +${result.taxAmount.toLocaleString()} PokéCoins\n` : ''}💰 *Total Cost:* ${result.needed.toLocaleString()} PokéCoins\n👛 *You Have:* ${result.have.toLocaleString()} PokéCoins`,
      pokemon_not_found: '❌ *Error:* The Pokémon entry is no longer available.'
    };
    return message.reply(box('Purchase Failed', [reasonMessages[result.reason] || `❌ *Error:* Transaction failed.`]));
  }

  const taxLine = result.taxAmount > 0 ? `🏛️ *Tax (18%):* +${result.taxAmount.toLocaleString()} PokéCoins\n` : '';
  return message.reply(box('MARKETPLACE PURCHASE', [
    `🎉 Successfully bought *${result.pokemonName}* (Lv.${result.level}) from *${sellerName}*!`,
    `💰 *Listing Price:* ${result.basePrice.toLocaleString()} PokéCoins`,
    taxLine.trim(),
    `💰 *Total Paid:* ${result.totalCost.toLocaleString()} PokéCoins`,
    `✨ _It has been added to your collection!_`
  ]));
}