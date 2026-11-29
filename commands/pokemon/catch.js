/**
 * Catch command - Catch a spawned Pokemon
 * Ported from Kitsune's pokemon catch logic
 */

import { personKey } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { typeEmoji, getLevelBadge } from '../../systems/pokemon/constants.js';

export default {
  name: 'catch',
  aliases: ['c'],
  category: 'pokemon',
  description: 'Catch a spawned Pokémon. Usage: .catch <name>',
  usage: '<pokemon name>',
  minArgs: 1,
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const groupId = message.chat;
    const userKey = personKey(message);
    const guessedName = args.join(' ').trim();

    if (!guessedName) {
      return message.reply(usage(this, ctx.prefix, 'Please specify a Pokemon name to catch.'));
    }

    const result = await pokemonStore.attemptCatch(groupId, userKey, guessedName);

    if (!result.success) {
      const reasonMessages = {
        no_spawn: '❌ *No Pokémon here!*\n\n_There is no wild Pokémon to catch right now. Wait for one to spawn!_ 🌿',
        pokelocked: `⏳ *Pokélock Active!*\n\n_You caught too fast! Wait **${result.remaining}s** before trying again._ 🔒`,
        catch_cooldown: `⏳ *Catch Cooldown!*\n\n_You can only catch **${result.skipsLeft}** more time(s) this spawn._ 🎯`,
        too_fast: `⚡ *Too Fast!*\n\n_You tried to catch immediately after spawn! You are pokélocked for **${result.lockDuration}s**._ 🔒`,
        wrong_name: `❌ *Wrong Name!*\n\n_That\'s not the Pokémon that appeared! Check the name and try again._ 🎯`,
        no_pokeballs: '❌ *No Poké Balls!*\n\n_You need Poké Balls to catch Pokémon! Buy some from the shop._ 🛒',
        ball_failed: `💥 *The Poké Ball broke!*\n\n_${result.pokemonName} escaped!_\n🎯 *Remaining balls:* ${result.remainingBalls}`
      };

      const msg = reasonMessages[result.reason] || `❌ *Catch failed:* ${result.reason}`;
      return message.reply(box('Catch Failed', [msg]));
    }

    // Success! Build the catch message
    const p = result.pokemon;
    const types = p.types.map(t => `${typeEmoji(t)} ${t}`).join(' | ');
    const levelBadge = getLevelBadge(p.level);

    let catchText = `\n`;
    catchText += `    🎉 *CAUGHT!* 🎉 ૮꒰ ˶• ༝ •˶꒱ა ♡\n`;
    catchText += `\n\n`;
    catchText += `✨ *${p.name}* ${levelBadge}\n`;
    catchText += `📊 *Level:* ${p.level}\n`;
    catchText += `🔖 *Type:* ${types} 🫧\n`;
    catchText += `💰 *Reward:* +${result.coinReward.toLocaleString()} PokéCoins\n`;

    if (result.crystalReward > 0) {
      const crystalType = p.isMythical ? 'Mythical' : 'Legendary';
      catchText += `💎 *${crystalType} Bonus:* +${result.crystalReward} Radiant Crystals\n`;
    }

    catchText += `🎯 *Poké Balls left:* ${result.remainingBalls}\n`;
    catchText += `📈 *XP Gained:* +${result.xpGained} (Level ${result.newLevel}${result.levelUp ? ` ⬆️ LEVEL UP!` : ''})\n`;
    catchText += `💰 *Total Coins:* ${result.totalCoins.toLocaleString()}\n`;
    catchText += `💎 *Total Crystals:* ${result.totalCrystals.toLocaleString()}\n\n`;
    catchText += `━━━━━━━━━━━━━━━━━━━━━━\n`;
    catchText += `_~Gotta catch 'em all!~_ ✨ 𓆩♡𓆪`;

    // Send card image if available
    if (p.cardImage) {
      try {
        const axios = (await import('axios')).default;
        const { MessageMedia } = await import('../../utils/baileysCompat.js');

        const response = await axios.get(p.cardImage, {
          responseType: 'arraybuffer',
          timeout: 15000
        });
        const base64 = Buffer.from(response.data).toString('base64');
        const media = new MessageMedia('image/png', base64, `${p.name}.png`);

        await sock.sendMessage(groupId, { media });
      } catch (err) {
        console.warn('[Pokemon] Card image send failed:', err.message);
      }
    }

    await message.reply(catchText);
  }
};