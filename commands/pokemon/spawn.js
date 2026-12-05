/**
 * Spawn command - Force spawn a Pokemon (admin/creator only)
 */

import { isOwner } from '../../systems/owners/ownerStore.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';
import config, { OWNER_NAME } from '../../config/config.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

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
    const t = translatorFor(message);
    if (!ctx.access.isCreator && !await isOwner(message)) {
      return message.reply(box(t('pokemon.spawn.denied.title'), [t('pokemon.spawn.denied.body', { owner: OWNER_NAME })]));
    }

    const pokemonName = args.join(' ').trim();
    const groupId = message.chat;

    if (pokemonStore.getActiveSpawn(groupId)) {
      return message.reply(box(t('pokemon.spawn.exists.title'), [t('pokemon.spawn.exists.body')]));
    }

    const spawn = await pokemonStore.forceSpawnPokemon(groupId, pokemonName);
    if (!spawn) {
      return message.reply(box(t('pokemon.spawn.not_found.title'), [t('pokemon.spawn.not_found.body', { name: pokemonName })]));
    }

    pokemonStore.tickCatchCooldowns(groupId);

    const values = { name: spawn.name, owner: OWNER_NAME, prefix: config.bot.prefix };
    const spawnText = spawn.rarity === 'easter egg'
      ? t('pokemon.spawn.anomaly', values)
      : t('pokemon.spawn.force', values);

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
