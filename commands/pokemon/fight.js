/**
 * Fight command - Battle other trainers
 * Ported from Kitsune's commands/pokemon/fight.js
 */

import { personKey } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { battleManager } from '../../systems/pokemon/battleManager.js';
import { box, usage } from '../../utils/formatter.js';
import { getLevelBadge } from '../../systems/pokemon/constants.js';

const activeChallenges = new Map();

export default {
  name: 'fight',
  aliases: ['battle', 'duel'],
  category: 'pokemon',
  description: 'Battle another trainer. Usage: .fight @user <pokemon> | .fight accept @user <pokemon>',
  usage: '<@user> <pokemon> | accept <@user> <pokemon>',
  minArgs: 2,
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const groupId = message.chat;
    const senderKey = personKey(message);
    const senderName = message.pushName || 'Trainer';

    // Check for existing battle in this group
    if (battleManager.getBattle(groupId)) {
      return message.reply(box('Battle in Progress', [
        '⚔️ _There is already an active battle in this group!_',
        '_Wait for it to finish or use `.fight forfeit` to end it._'
      ]));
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

    // Challenge: .fight @user <pokemon>
    const mentions = message.mentionedJid || [];
    if (mentions.length === 0) {
      return message.reply(usage(ctx.command, ctx.prefix, 'Please mention a user to challenge. Usage: .fight @user <pokemon>'));
    }

    const targetJid = mentions[0];
    const targetKey = personKey({ key: targetJid.split('@')[0] }) || targetJid;
    const targetName = targetJid.split('@')[0];

    if (samePerson(senderKey, targetKey)) {
      return message.reply(box('Invalid Challenge', ['❌ You cannot battle yourself!']));
    }

    const pokemonName = args.slice(1).join(' ').trim();
    if (!pokemonName) {
      return message.reply(usage(ctx.command, ctx.prefix, 'Please specify a Pokemon to battle with. Usage: .fight @user <pokemon>'));
    }

    // Check if challenger owns the Pokemon
    const challengerPokemon = await findBestPokemon(senderKey, pokemonName);
    if (!challengerPokemon) {
      return message.reply(box('Pokemon Not Found', [
        `❌ You don't have a *${pokemonName}* in your collection!`,
        'Use `.pokemon list` to see your Pokemon.'
      ]));
    }

    // Check if target already has a pending challenge from this user
    const challengeKey = `${targetKey}:${senderKey}`;
    if (activeChallenges.has(challengeKey)) {
      return message.reply(box('Challenge Pending', [
        '⚔️ _You already have a pending challenge with this trainer!_'
      ]));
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
    setTimeout(() => {
      if (activeChallenges.has(challengeKey)) {
        activeChallenges.delete(challengeKey);
      }
    }, 120000);

    return message.reply(box('BATTLE CHALLENGE', [
      `⚔️ *${senderName}* challenges *${targetName}* to a battle!`,
      '',
      `🎯 *Challenger's Pokemon:* ${challengerPokemon.name} (Lv.${challengerPokemon.level}) ${getLevelBadge(challengerPokemon.level)}`,
      '',
      `📝 *${targetName}, use:* \`.fight accept @${senderName.split('@')[0]} <your pokemon>\` to accept!`,
      '',
      `⏰ _Challenge expires in 2 minutes._`
    ]));
  }
};

function samePerson(key1, key2) {
  return key1 === key2;
}

async function findBestPokemon(userKey, pokemonName) {
  const dex = await pokemonStore.getUserPokedex(userKey);
  const entry = dex.find(p => p.name.toLowerCase() === pokemonName.toLowerCase());
  if (!entry) return null;

  // Get the highest level entry
  const bestEntry = entry.entries.sort((a, b) => b.level - a.level)[0];
  const staticData = pokemonStore.getStaticData(pokemonName);

  return {
    name: entry.name,
    level: bestEntry.level,
    types: staticData?.types || [],
    hp: staticData?.hp || '??',
    attacks: staticData?.attacks || [],
    abilities: staticData?.abilities || [],
    baseStats: staticData?.baseStats || null,
    dexId: staticData?.id || 0,
    pokemonName: entry.name
  };
}

async function handleAccept(sock, message, args, acceptorKey, acceptorName, ctx) {
  const mentions = message.mentionedJid || [];
  if (mentions.length === 0) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Usage: .fight accept @user <your pokemon>'));
  }

  const challengerJid = mentions[0];
  const challengerKey = personKey({ key: challengerJid.split('@')[0] }) || challengerJid;

  const challengeKey = `${acceptorKey}:${challengerKey}`;
  const challenge = activeChallenges.get(challengeKey);

  if (!challenge) {
    return message.reply(box('No Challenge', [
      '❌ *No pending challenge found!*',
      '_Make sure the challenger sent the challenge first._'
    ]));
  }

  if (challenge.targetKey !== acceptorKey) {
    return message.reply(box('Not Your Challenge', [
      '❌ This challenge is not for you!'
    ]));
  }

  const pokemonName = args.slice(1).join(' ').trim();
  if (!pokemonName) {
    return message.reply(usage(ctx.command, ctx.prefix, 'Please specify your Pokemon. Usage: .fight accept @user <pokemon>'));
  }

  // Check if acceptor owns the Pokemon
  const acceptorPokemon = await findBestPokemon(acceptorKey, pokemonName);
  if (!acceptorPokemon) {
    return message.reply(box('Pokemon Not Found', [
      `❌ You don't have a *${pokemonName}* in your collection!`
    ]));
  }

  // Remove challenge
  activeChallenges.delete(challengeKey);

  // Create battle
  const fighter1 = {
    userId: challenge.challengerKey,
    name: challenge.challengerPokemon.name,
    pokemonName: challenge.challengerPokemon.pokemonName,
    level: challenge.challengerPokemon.level,
    types: challenge.challengerPokemon.types,
    hp: challenge.challengerPokemon.hp,
    attacks: challenge.challengerPokemon.attacks,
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
    maxHp: calculateMaxHp(acceptorPokemon)
  };

  const battle = battleManager.createBattle(message.chat, fighter1, fighter2);

  // Send initial battle status
  const statusText = battleManager.formatBattleStatus(battle);
  await message.reply(statusText);

  // Send prompt for first player
  const promptText = battleManager.formatBattlePrompt(battle);
  await message.reply(promptText);

  // Start the battle loop
  await runBattleLoop(sock, message.chat, battle);
}

function calculateMaxHp(pokemon) {
  const baseHp = pokemon.baseStats?.hp || parseInt(pokemon.hp) || 50;
  return Math.floor(baseHp * pokemon.level / 50) + pokemon.level + 10;
}

async function handleForfeit(sock, message, groupId, userKey, ctx) {
  const battle = battleManager.getBattle(groupId);
  if (!battle) {
    return message.reply(box('No Battle', ['❌ There is no active battle in this group.']));
  }

  const fighterNum = battle.fighter1.userId === userKey ? 1 : (battle.fighter2.userId === userKey ? 2 : 0);
  if (!fighterNum) {
    return message.reply(box('Not in Battle', ['❌ You are not part of this battle.']));
  }

  const winnerNum = fighterNum === 1 ? 2 : 1;
  const winner = winnerNum === 1 ? battle.fighter1 : battle.fighter2;
  const loser = fighterNum === 1 ? battle.fighter1 : battle.fighter2;

  battleManager.deleteBattle(groupId);

  return message.reply(box('Battle Forfeited', [
    `🏳️ *${loser.name}* forfeited the battle!`,
    `🏆 *${winner.name}* wins by default!`
  ]));
}

async function runBattleLoop(sock, groupId, battle) {
  while (true) {
    const currentFighter = battle.turn === 1 ? battle.fighter1 : battle.fighter2;
    const fighterNum = battle.turn;

    // Wait for input (handled by handleBattleInput in message handler)
    // We need to set up a promise that resolves when input is received
    await new Promise((resolve) => {
      const checkInput = () => {
        // The actual input handling is done in messageHandler
        // This is a placeholder - the real implementation needs
        // integration with the message handler
        setTimeout(checkInput, 1000);
      };
      checkInput();
    });

    // Process turn (this would be called from message handler)
    // For now, we'll just show the prompt
    break;
  }
}

function showHelp(message) {
  return message.reply(box('KITSUNE BATTLE ARENA', [
    'Welcome to the turn-by-turn interactive battle system!',
    'Fight other trainers in group chats using your captured Pokémon.',
    '',
    '📢 *COMMANDS:*',
    '  ▸ `.fight @user <pokemon>`',
    '    _Challenge a trainer to a standard duel._',
    '    _Example: `.fight @Trainer Pikachu`',
    '',
    '  ▸ `.fight accept @user <pokemon>`',
    '    _Accept a standard battle challenge._',
    '    _Example: `.fight accept @Trainer Charizard`',
    '',
    '  ▸ `.fight forfeit`',
    '    _Forfeit the current battle._',
    '',
    '🎮 *BATTLEPLAY CONTROLS:*',
    '  • Randomly selected player goes first.',
    '  • Use `.attack <move name>` to launch an attack when it\'s your turn.',
    '  • Use `.defence` to prepare a shield or block an incoming attack completely.',
    '  • If you select defence, it goes on cooldown for 2 turns.',
    '  • Used moves go on a 1-turn cooldown (must rotate attacks next turn)!',
    '',
    '━━━━━━━━━━━━━━━━━━━━━━━━━',
    '⚠️ _Want to put your cards on the line? Use `.wager help` for high-stakes card battles!_'
  ]));
}