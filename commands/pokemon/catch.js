/**
 * Catch command - Catch a spawned Pokemon
 */

import { personKey, senderOf } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { typeEmoji, getLevelBadge, CATCH_XP } from '../../systems/pokemon/constants.js';

export default {
  name: 'catch',
  aliases: ['c'],
  category: 'games',
  description: 'Catch a spawned Pokémon. Usage: .catch <name>',
  usage: '<pokemon name>',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const groupId = message.chat;
    const userKey = personKey(senderOf(message));
    const guessedName = args.join(' ').trim();

    // Allow empty name only when diaper mode may apply (store decides)
    const result = await pokemonStore.attemptCatch(groupId, userKey, guessedName || '');

    if (!result.success) {
      const reasonMessages = {
        no_spawn: '❌ *No Pokémon here!*\n\n_There is no wild Pokémon to catch right now._',
        pokelocked: `⏳ *Pokélock!* Wait **${result.remaining}s**.`,
        catch_cooldown: `⏳ *Catch Cooldown!* Skips left: **${result.skipsLeft}**.`,
        too_fast: `⚡ *Too Fast!* Pokélocked **${result.lockDuration}s**.`,
        wrong_name: '❌ *Wrong name!* Check the spawn announcement.',
        no_pokeballs: '❌ *No Poké Balls!* Buy some: `.shop buy pokeball`',
        ball_failed: `💥 *Ball broke!* ${result.pokemonName} escaped.` +
          (result.triesLeft != null ? `\nTries left: ${result.triesLeft}` : '') +
          `\nBalls left: ${result.remainingBalls}`,
        summon_locked: '🔒 *Summon locked!* Only the summoner can catch this Pokémon.',
        wand_blocked: `🪄 *Hexed!* Cannot catch for **${result.remaining}** more spawn(s).`
      };

      const msg = reasonMessages[result.reason] || `❌ Catch failed: ${result.reason}`;
      return message.reply(box('Catch Failed', [msg]));
    }

    const p = result.pokemon;
    const types = (p.types || []).map(t => `${typeEmoji(t)} ${t}`).join(' | ') || 'Unknown';
    const levelBadge = getLevelBadge(p.level);
    const xpGained = result.xpGained ?? CATCH_XP;

    let catchText = `🎉 *CAUGHT!*${result.wasSummon ? ' 🕯️' : ''}\n\n`;
    catchText += `✨ *${p.name}* ${levelBadge}\n`;
    catchText += `📊 Level: *${p.level}*\n`;
    catchText += `🔖 Type: ${types}\n`;
    catchText += `💰 +${(result.coinReward || 0).toLocaleString()} PokéCoins\n`;
    if (result.crystalReward > 0) {
      catchText += `💎 +${result.crystalReward} Radiant Crystals\n`;
    }
    catchText += `🎯 Balls left: ${result.remainingBalls}\n`;
    catchText += `📈 XP +${xpGained}` +
      (result.newLevel != null ? ` (Lv.${result.newLevel}${result.levelUp ? ' ⬆️' : ''})` : '') + '\n';
    catchText += `💰 Total: ${(result.totalCoins || 0).toLocaleString()} | 💎 ${(result.totalCrystals || 0).toLocaleString()}`;

    if (p.cardImage) {
      try {
        await sock.sendMessage(groupId, { image: { url: p.cardImage }, caption: catchText });
        return;
      } catch (err) {
        console.warn('[Pokemon] Card image send failed:', err.message);
      }
    }

    await message.reply(catchText);
  }
};
