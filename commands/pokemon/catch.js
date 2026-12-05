/**
 * Catch command - Catch a spawned Pokemon
 */

import { personKey, senderOf } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';
import { typeEmoji, getLevelBadge, CATCH_XP } from '../../systems/pokemon/constants.js';
import { getPokemonLocale, pokemonTypeName, translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'catch',
  aliases: ['c'],
  category: 'games',
  description: 'Catch a spawned Pokémon. Optional: .catch <name> --ball great|ultra|net|master',
  usage: '<pokemon name> [--ball great|ultra|net|master]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const locale = getPokemonLocale(message);
    const groupId = message.chat;
    const userKey = personKey(senderOf(message));
    const catchArgs = [...args];
    let ball = 'pokeball';
    const ballFlag = catchArgs.indexOf('--ball');
    if (ballFlag >= 0) {
      ball = catchArgs[ballFlag + 1] || '';
      catchArgs.splice(ballFlag, Math.min(2, catchArgs.length - ballFlag));
    }
    const guessedName = catchArgs.join(' ').trim();
    const result = await pokemonStore.attemptCatch(groupId, userKey, guessedName || '', { ball });

    if (!result.success) {
      const reasonMessages = {
        no_spawn: t('pokemon.catch.no_spawn'),
        pokelocked: t('pokemon.catch.pokelocked', { seconds: result.remaining }),
        catch_cooldown: t('pokemon.catch.cooldown', { count: result.skipsLeft }),
        too_fast: t('pokemon.catch.too_fast', { seconds: result.lockDuration }),
        wrong_name: t('pokemon.catch.wrong_name'),
        no_pokeballs: t('pokemon.catch.no_balls', { prefix: ctx.prefix }),
        no_selected_ball: t('pokemon.catch.selected_ball', { needed: result.needed, ball: result.ballName }),
        invalid_ball: t('pokemon.catch.invalid_ball'),
        ball_failed: t('pokemon.catch.ball_failed', {
          name: result.pokemonName,
          tries: result.triesLeft ?? '?',
          balls: result.remainingBalls
        }),
        summon_locked: t('pokemon.catch.summon_locked'),
        wand_blocked: t('pokemon.catch.wand_blocked', { count: result.remaining })
      };
      return message.reply(box(t('pokemon.catch.failed.title'), [reasonMessages[result.reason] || t('pokemon.catch.unknown_failure')]));
    }

    const pokemon = result.pokemon;
    const types = (pokemon.types || []).map((type) => `${typeEmoji(type)} ${pokemonTypeName(type, locale)}`).join(' | ') || t('pokemon.catch.unknown_type');
    const xpGained = result.xpGained ?? CATCH_XP;
    const shiny = pokemon.isShiny ? t('pokemon.catch.shiny') : '';
    const crystals = result.crystalReward > 0 ? t('pokemon.catch.crystals', { amount: result.crystalReward }) : '';
    const levelUp = result.levelUp ? t('pokemon.catch.level_up') : '';
    const newLevel = result.newLevel != null
      ? t('pokemon.catch.new_level', { level: result.newLevel, up: levelUp })
      : '';
    const catchText = t('pokemon.catch.success', {
      summon: result.wasSummon ? ' 🕯️' : '',
      name: pokemon.name,
      badge: getLevelBadge(pokemon.level),
      level: pokemon.level,
      shiny,
      ball: result.ballName || 'Pokéball',
      types,
      coins: (result.coinReward || 0).toLocaleString(),
      crystals,
      balls: result.remainingSelectedBalls ?? result.remainingBalls,
      xp: xpGained,
      newLevel,
      totalCoins: (result.totalCoins || 0).toLocaleString(),
      totalCrystals: (result.totalCrystals || 0).toLocaleString()
    });

    if (pokemon.cardImage) {
      try {
        await sock.sendMessage(groupId, { image: { url: pokemon.cardImage }, caption: catchText });
        return;
      } catch (err) {
        console.warn('[Pokemon] Card image send failed:', err.message);
      }
    }
    await message.reply(catchText);
  }
};
