/**
 * Spawn command - Force spawn a Pokemon (admin/creator only)
 * Ported from Kitsune's commands/pokemon/spawn.js
 */

import { isOwner } from '../../systems/owners/ownerStore.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';
import config, { OWNER_NAME } from '../../config/config.js';

export default {
  name: 'spawn',
  aliases: ['forcespawn'],
  category: 'games',
  description: 'Force spawn a specific Pokémon in the current group. (Owner only)',
  usage: '<pokemon name>',
  minArgs: 1,
  scope: 'group',
  permission: 'owner',
  async execute(sock, message, args, ctx) {
    // Check if user is owner (bot owner)
    if (!ctx.access.isCreator && !await isOwner(message)) {
      return message.reply(box('ACCESS DENIED', [
        `❌ *ACCESS DENIED* ❌`,
        '',
        `_Only ${OWNER_NAME} can use this command!_ 👑`
      ]));
    }

    const pokemonName = args.join(' ').trim();
    const groupId = message.chat;

    // Check if there's already an active spawn
    if (pokemonStore.getActiveSpawn(groupId)) {
      return message.reply(box('Spawn Exists', [
        '⚠️ _There is already an active spawn in this group!_',
        '_Catch it or wait for it to expire._'
      ]));
    }

    const spawn = pokemonStore.forceSpawnPokemon(groupId, pokemonName);
    if (!spawn) {
      return message.reply(box('Not Found', [
        `❌ _Could not find a Pokémon named "${pokemonName}"._`
      ]));
    }

    pokemonStore.tickCatchCooldowns(groupId);

    let spawnText = `🌿 *A wild ${spawn.name} appeared by ${OWNER_NAME}'s decree!* 🌿\n\n` +
      `Type \`${config.bot.prefix}catch ${spawn.name}\` to catch it!\n\n` +
      `⏳ _Hurry! It will flee in 2 minutes!_`;

    if (spawn.rarity === 'easter egg') {
      spawnText = `\n` +
        `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  👑  *:･ﾟ✧*:･ﾟ✧\n` +
        `⠀⠀⠀⠀ *MYSTERIOUS ANOMALY*\n` +
        `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  💎  *:･ﾟ✧*:･ﾟ✧\n\n` +
        `ꕥ 𝗘𝗡𝗧𝗜𝗧𝗬 »  *${spawn.name.toUpperCase()}*\n` +
        `ꕥ 𝗥𝗔𝗥𝗜𝗧𝗬 »  🌟 EASTER EGG 🌟\n\n` +
        `> _Type \`${config.bot.prefix}catch ${spawn.name}\` to claim this divine artifact!_\n\n` +
        `⏳ _Hurry before it vanishes into the void!_`;
    }

    // Send card image via native Baileys (url) with caption; fallback to text
    try {
      if (spawn.cardImage) {
        await sock.sendMessage(groupId, {
          image: { url: spawn.cardImage },
          caption: spawnText
        });
      } else {
        await message.reply(spawnText);
      }
    } catch (imgErr) {
      console.warn(`[Pokemon] Force spawn image failed for ${groupId}:`, imgErr.message);
      await message.reply(spawnText);
    }

    pokemonStore.markSpawnSent(groupId);
  }
};
