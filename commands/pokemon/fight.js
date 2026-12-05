/**
 * Fight command - Battle other trainers
 * FIXED: findBestPokemon now uses getPokemonDetails, runBattleLoop removed
 * (battle loop is fully handled by battleManager + messageHandler)
 */

import { personKey, senderOf, resolveTarget } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { battleManager } from '../../systems/pokemon/battleManager.js';
import { box, usage } from '../../utils/formatter.js';
import { getLevelBadge } from '../../systems/pokemon/constants.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

const activeChallenges = new Map();

export default {
  name: 'fight',
  aliases: ['battle', 'duel'],
  category: 'games',
  description: 'Battle another trainer. Usage: .fight @user <pokemon> | .fight accept @user <pokemon>',
  usage: '<@user> <pokemon> | accept <@user> <pokemon>',
  minArgs: 2,
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const groupId = message.chat;
    const senderKey = personKey(senderOf(message));
    const senderName = message.pushName || 'Trainer';
    if (!senderKey) {
      return message.reply(box(t('pokemon.battle.identity_unavailable.title'), [t('pokemon.battle.identity_unavailable.body')]));
    }

    const subcommand = args[0]?.toLowerCase();

    if (subcommand === 'help') {
      return showHelp(message);
    }

    if (subcommand === 'accept') {
      return handleAccept(sock, message, args.slice(1), senderKey, senderName, ctx);
    }

    if (subcommand === 'forfeit' || subcommand === 'surrender') {
      return handleForfeit(sock, message, groupId, senderKey, ctx);
    }

    if (battleManager.getBattle(groupId)) {
      return message.reply(box(t('pokemon.battle.in_progress.title'), [t('pokemon.battle.in_progress.body')]));
    }

    // Challenge: .fight @user <pokemon>
    const target = await resolveTarget(message, sock, args[0]);
    const targetKey = personKey(target);
    if (!targetKey) {
      return message.reply(usage(ctx.command, ctx.prefix, t('pokemon.battle.usage.challenge', { prefix: ctx.prefix })));
    }
    const targetJid = message.mentions?.[0] || target.jid || `${target.number || target.lid}@${target.number ? 's.whatsapp.net' : 'lid'}`;
    const targetName = target.number || target.lid || targetJid.split('@')[0];

    if (samePerson(senderKey, targetKey)) {
      return message.reply(box(t('pokemon.battle.challenge_invalid.title'), [t('pokemon.battle.challenge_invalid.body')]));
    }

    const pokemonName = args.slice(1).join(' ').trim();
    if (!pokemonName) {
      return message.reply(usage(ctx.command, ctx.prefix, t('pokemon.battle.usage.pokemon', { prefix: ctx.prefix })));
    }

    // Check if challenger owns the Pokemon
    const challengerPokemon = await findBestPokemon(senderKey, pokemonName);
    if (!challengerPokemon) {
      return message.reply(box(t('pokemon.battle.pokemon_not_found.title'), [t('pokemon.battle.pokemon_not_found.body', { name: pokemonName })]));
    }

    // Check if target already has a pending challenge from this user
    const challengeKey = `${targetKey}:${senderKey}`;
    if (activeChallenges.has(challengeKey)) {
      return message.reply(box(t('pokemon.battle.challenge_pending.title'), [t('pokemon.battle.challenge_pending.body')]));
    }

    // Store challenge
    activeChallenges.set(challengeKey, {
      challengerKey: senderKey,
      challengerName: senderName,
      challengerPokemon: challengerPokemon,
      targetKey,
      targetName,
      timestamp: Date.now()
    });

    // Auto-expire challenge after 2 minutes
    const challenge = activeChallenges.get(challengeKey);
    const expiryTimer = setTimeout(() => {
      if (activeChallenges.get(challengeKey)?.timestamp === challenge.timestamp) activeChallenges.delete(challengeKey);
    }, 120000);
    expiryTimer.unref?.();

    return message.reply(box(t('pokemon.battle.challenge.title'), [t('pokemon.battle.challenge.body', {
      challenger: senderName, target: targetName, pokemon: challengerPokemon.name,
      level: challengerPokemon.level, badge: getLevelBadge(challengerPokemon.level),
      prefix: ctx.prefix, challengerId: senderName.split('@')[0]
    })]));
  }
};

function samePerson(key1, key2) {
  return key1 === key2;
}

/**
 * FIXED: Use getPokemonDetails() which returns full entries array,
 * instead of getUserPokedex() which returns aggregated data without entries.
 */
async function findBestPokemon(userKey, pokemonName) {
  const details = await pokemonStore.getPokemonDetails(userKey, pokemonName);
  if (!details || !details.entries || details.entries.length === 0) return null;

  // Get the highest level entry
  const bestEntry = details.entries.reduce((best, e) => 
    (e.level || 1) > (best.level || 1) ? e : best
  , details.entries[0]);

  return {
    name: details.name,
    level: bestEntry.level || details.bestLevel || 1,
    types: details.types || [],
    hp: details.hp || '??',
    attacks: details.attacks || [],
    abilities: details.abilities || [],
    baseStats: details.baseStats || null,
    dexId: details.dexId || 0,
    pokemonName: details.name
  };
}

async function handleAccept(sock, message, args, acceptorKey, acceptorName, ctx) {
  const challenger = await resolveTarget(message, sock, args[0]);
  const challengerKey = personKey(challenger);
  if (!challengerKey) {
    return message.reply(usage(ctx.command, ctx.prefix, translatorFor(message)('pokemon.battle.usage.accept', { prefix: ctx.prefix })));
  }

  const challengeKey = `${acceptorKey}:${challengerKey}`;
  const challenge = activeChallenges.get(challengeKey);

  if (!challenge) {
    return message.reply(box(translatorFor(message)('pokemon.battle.no_challenge.title'), [translatorFor(message)('pokemon.battle.no_challenge.body')]));
  }

  if (challenge.targetKey !== acceptorKey) {
    return message.reply(box(translatorFor(message)('pokemon.battle.not_your_challenge.title'), [translatorFor(message)('pokemon.battle.not_your_challenge.body')]));
  }
  if (battleManager.getBattle(message.chat)) {
    return message.reply(box(translatorFor(message)('pokemon.battle.in_progress.title'), [translatorFor(message)('pokemon.battle.in_progress.body')]));
  }

  const pokemonName = args.slice(1).join(' ').trim();
  if (!pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, translatorFor(message)('pokemon.battle.usage.accept_pokemon', { prefix: ctx.prefix })));
  }

  // Check if acceptor owns the Pokemon
  const acceptorPokemon = await findBestPokemon(acceptorKey, pokemonName);
  if (!acceptorPokemon) {
    return message.reply(box(translatorFor(message)('pokemon.battle.pokemon_not_found.title'), [translatorFor(message)('pokemon.battle.pokemon_not_found.body', { name: pokemonName })]));
  }

  // Create battle only after validating both trainers and their selected Pokemon.
  const fighter1 = {
    userId: challenge.challengerKey,
    name: challenge.challengerPokemon.name,
    pokemonName: challenge.challengerPokemon.pokemonName,
    level: challenge.challengerPokemon.level,
    types: challenge.challengerPokemon.types,
    hp: challenge.challengerPokemon.hp,
    attacks: challenge.challengerPokemon.attacks,
    baseStats: challenge.challengerPokemon.baseStats,
    maxHp: calculateMaxHp(challenge.challengerPokemon)
  };

  const fighter2 = {
    userId: acceptorKey,
    name: acceptorPokemon.name,
    pokemonName: acceptorPokemon.pokemonName,
    level: acceptorPokemon.level,
    types: acceptorPokemon.types,
    hp: acceptorPokemon.hp,
    attacks: acceptorPokemon.attacks,
    baseStats: acceptorPokemon.baseStats,
    maxHp: calculateMaxHp(acceptorPokemon)
  };

  const battle = battleManager.createBattle(message.chat, fighter1, fighter2);

  activeChallenges.delete(challengeKey);
  // Manager owns status, input collection and timeout handling.
  await battleManager.startBattle(battle);
}

function calculateMaxHp(pokemon) {
  const baseHp = pokemon.baseStats?.hp || parseInt(pokemon.hp) || 50;
  return Math.floor(baseHp * pokemon.level / 50) + pokemon.level + 10;
}

async function handleForfeit(sock, message, groupId, userKey, ctx) {
  const battle = battleManager.getBattle(groupId);
  if (!battle) {
    return message.reply(box(translatorFor(message)('pokemon.battle.no_battle.title'), [translatorFor(message)('pokemon.battle.no_battle.body')]));
  }

  const fighterNum = battle.fighter1.userId === userKey ? 1 : (battle.fighter2.userId === userKey ? 2 : 0);
  if (!fighterNum) {
    return message.reply(box(translatorFor(message)('pokemon.battle.not_in_battle.title'), [translatorFor(message)('pokemon.battle.not_in_battle.body')]));
  }

  const winnerNum = fighterNum === 1 ? 2 : 1;
  const winner = winnerNum === 1 ? battle.fighter1 : battle.fighter2;
  const loser = fighterNum === 1 ? battle.fighter1 : battle.fighter2;

  battleManager.deleteBattle(groupId);

  const t = translatorFor(message);
  return message.reply(box(t('pokemon.battle.forfeited.title'), [t('pokemon.battle.forfeited.body', { loser: loser.name, winner: winner.name })]));
}

function showHelp(message) {
  const t = translatorFor(message);
  return message.reply(box(t('pokemon.battle.help.title'), [t('pokemon.battle.help.body')]));
}
