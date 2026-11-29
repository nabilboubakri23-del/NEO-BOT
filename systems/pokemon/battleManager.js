/**
 * Battle Manager - Turn-based battle system for Pokemon
 * Ported from Kitsune's store/battleStore.js and commands/pokemon/fight.js
 */

import { activeBattles, activeSpawns } from './pokemonStore.js';
import { getTypeEffectiveness, TYPE_CHART } from './constants.js';
import { getStaticData } from './pokemonStore.js';

const pendingInputs = new Map();

/**
 * Calculate damage with type effectiveness, STAB, and random variance.
 */
function calculateDamage(attacker, defender, move, attackerLevel, defenderLevel) {
  if (!move.power || move.power <= 0) return 0;

  const power = move.power;
  const attackType = move.type;

  // Get base stats (simplified - use level as proxy)
  const atkStat = attackerLevel * 2;
  const defStat = defenderLevel * 1.5;

  // Base damage formula (simplified Pokemon formula)
  let damage = Math.floor((((2 * attackerLevel / 5 + 2) * power * atkStat / defStat) / 50) + 2);

  // Type effectiveness
  const effectiveness = getTypeEffectiveness(attackType, defender.types);
  damage = Math.floor(damage * effectiveness);

  // STAB (Same Type Attack Bonus)
  if (attacker.types.includes(attackType)) {
    damage = Math.floor(damage * 1.5);
  }

  // Random variance (85-100%)
  damage = Math.floor(damage * (0.85 + Math.random() * 0.15));

  // Accuracy check
  const accuracy = move.accuracy || 100;
  if (Math.random() * 100 > accuracy) {
    return { damage: 0, effectiveness, missed: true };
  }

  // Critical hit (6.25% chance)
  const isCrit = Math.random() < 0.0625;
  if (isCrit) {
    damage = Math.floor(damage * 1.5);
  }

  return { damage: Math.max(1, damage), effectiveness, missed: false, isCrit };
}

/**
 * Get damaging moves for a Pokemon.
 */
function getDamagingMoves(pokemonData) {
  if (!pokemonData?.attacks || !Array.isArray(pokemonData.attacks)) {
    return [{
      name: 'Tackle',
      power: 40,
      accuracy: 100,
      type: 'Normal',
      flavorText: 'A physical charge attack.'
    }];
  }
  const damaging = pokemonData.attacks.filter(m => m && typeof m.power === 'number' && m.power > 0);
  return damaging.length > 0 ? damaging : [{
    name: 'Tackle',
    power: 40,
    accuracy: 100,
    type: 'Normal',
    flavorText: 'A physical charge attack.'
  }];
}

/**
 * Create a new battle between two fighters.
 */
export function createBattle(groupId, fighter1, fighter2, isWager = false) {
  const firstTurn = Math.random() < 0.5 ? 1 : 2;
  const battle = {
    groupId,
    fighter1: { ...fighter1, hp: fighter1.maxHp || calculateMaxHp(fighter1) },
    fighter2: { ...fighter2, hp: fighter2.maxHp || calculateMaxHp(fighter2) },
    turn: firstTurn,
    phase: 'attack',
    round: 1,
    lastAction: null,
    defenceCooldown: { 1: 0, 2: 0 },
    moveCooldowns: { 1: {}, 2: {} },
    usedMoves: { 1: null, 2: null },
    isWager,
    startedAt: Date.now(),
    wagerPokemon: isWager ? { fighter1: fighter1.pokemonName, fighter2: fighter2.pokemonName } : null
  };

  activeBattles.set(groupId, battle);
  return battle;
}

function calculateMaxHp(fighter) {
  // Simplified HP calculation based on level and base HP
  const baseHp = fighter.baseStats?.hp || fighter.hp || 50;
  return Math.floor(baseHp * fighter.level / 50) + fighter.level + 10;
}

export function getBattle(groupId) {
  return activeBattles.get(groupId) || null;
}

export function deleteBattle(groupId) {
  activeBattles.delete(groupId);
  clearPendingInput(groupId);
}

function setPendingInput(groupId, expectedUserId, resolve, timeoutMs = 60000) {
  clearPendingInput(groupId);
  const timer = setTimeout(() => {
    const pending = pendingInputs.get(groupId);
    if (pending) {
      pendingInputs.delete(groupId);
      pending.resolve({ type: 'timeout' });
    }
  }, timeoutMs);
  pendingInputs.set(groupId, { resolve, expectedUserId, timer });
}

function clearPendingInput(groupId) {
  const pending = pendingInputs.get(groupId);
  if (pending) {
    clearTimeout(pending.timer);
    pendingInputs.delete(groupId);
  }
}

/**
 * Handle battle input from a player (-attack or -defence).
 * Returns { handled: true, resultPromise } if input was consumed,
 * where resultPromise resolves to { statusText, promptText, ended, winner, loser }
 */
export function handleBattleInput(groupId, userId, body) {
  const battle = activeBattles.get(groupId);
  if (!battle) return { handled: false };

  const pending = pendingInputs.get(groupId);
  if (!pending) return { handled: false };
  if (pending.expectedUserId !== userId) return { handled: false };

  const lower = body.toLowerCase().trim();

  let action = null;
  if (lower.startsWith('-attack') || lower.startsWith('.attack')) {
    const moveName = lower.replace(/^[-.]\w+\s*/, '').trim();
    action = { type: 'attack', moveName };
  } else if (lower === '-defence' || lower === '-defense' || lower === '.defence' || lower === '.defense') {
    action = { type: 'defence' };
  } else {
    return { handled: false };
  }

  pendingInputs.delete(groupId);
  clearTimeout(pending.timer);

  // Process the turn and return the result promise
  const resultPromise = processBattleTurn(groupId, action);
  return { handled: true, resultPromise };
}

/**
 * Process a battle turn and return formatted output.
 * Returns { statusText, promptText, ended, winner, loser, winnerNum }
 */
export async function processBattleTurn(groupId, action) {
  const battle = activeBattles.get(groupId);
  if (!battle) return { ended: true, reason: 'no_battle', statusText: '❌ Battle not found.' };

  const currentFighter = battle.turn === 1 ? battle.fighter1 : battle.fighter2;
  const opponent = battle.turn === 1 ? battle.fighter2 : battle.fighter1;
  const fighterNum = battle.turn;
  const opponentNum = battle.turn === 1 ? 2 : 1;

  // Decrease cooldowns
  if (battle.defenceCooldown[fighterNum] > 0) battle.defenceCooldown[fighterNum]--;
  if (battle.defenceCooldown[opponentNum] > 0) battle.defenceCooldown[opponentNum]--;

  for (const moveName of Object.keys(battle.moveCooldowns[fighterNum])) {
    if (battle.moveCooldowns[fighterNum][moveName] > 0) {
      battle.moveCooldowns[fighterNum][moveName]--;
      if (battle.moveCooldowns[fighterNum][moveName] <= 0) {
        delete battle.moveCooldowns[fighterNum][moveName];
      }
    }
  }

  let logs = [];

  if (action.type === 'attack') {
    const moveName = action.moveName;
    if (!moveName) {
      logs.push('❌ Please specify a move name!');
      // Return current status with error, and re-prompt
      return {
        statusText: formatBattleStatus(battle) + '\n' + logs.join('\n'),
        promptText: formatBattlePrompt(battle),
        ended: false
      };
    }

    // Get fighter's moves
    const staticData = getStaticData(currentFighter.pokemonName || currentFighter.name);
    const moves = getDamagingMoves(staticData);
    const move = moves.find(m => m.name.toLowerCase() === moveName.toLowerCase());

    if (!move) {
      logs.push(`❌ *${currentFighter.name}* doesn't know *${moveName}*!`);
      logs.push(`Available moves: ${moves.map(m => m.name).join(', ')}`);
      return {
        statusText: formatBattleStatus(battle) + '\n' + logs.join('\n'),
        promptText: formatBattlePrompt(battle),
        ended: false
      };
    }

    // Check move cooldown
    if (battle.moveCooldowns[fighterNum][move.name] > 0) {
      logs.push(`⏳ *${move.name}* is on cooldown for ${battle.moveCooldowns[fighterNum][move.name]} more turn(s)!`);
      return {
        statusText: formatBattleStatus(battle) + '\n' + logs.join('\n'),
        promptText: formatBattlePrompt(battle),
        ended: false
      };
    }

    // Check if same move used last turn
    if (battle.usedMoves[fighterNum] === move.name) {
      logs.push(`❌ You must rotate moves! *${move.name}* was used last turn.`);
      return {
        statusText: formatBattleStatus(battle) + '\n' + logs.join('\n'),
        promptText: formatBattlePrompt(battle),
        ended: false
      };
    }

    // Calculate damage
    const dmgResult = calculateDamage(currentFighter, opponent, move, currentFighter.level, opponent.level);

    if (dmgResult.missed) {
      logs.push(`💨 *${currentFighter.name}'s ${move.name} missed!*`);
    } else {
      opponent.hp = Math.max(0, opponent.hp - dmgResult.damage);

      let effText = '';
      if (dmgResult.effectiveness > 1) effText = ' 💥 *It\'s super effective!*';
      else if (dmgResult.effectiveness < 1 && dmgResult.effectiveness > 0) effText = ' 🛡️ *It\'s not very effective...*';
      else if (dmgResult.effectiveness === 0) effText = ' 🚫 *It has no effect...*';

      let critText = dmgResult.isCrit ? ' 💥 *Critical hit!*' : '';

      logs.push(`⚔️ *${currentFighter.name}* used *${move.name}*!${critText}${effText}`);
      logs.push(`💔 *${opponent.name}* took **${dmgResult.damage}** damage! (HP: ${opponent.hp}/${opponent.maxHp})`);
    }

    // Set cooldowns
    battle.moveCooldowns[fighterNum][move.name] = 1; // 1 turn cooldown
    battle.usedMoves[fighterNum] = move.name;

  } else if (action.type === 'defence') {
    if (battle.defenceCooldown[fighterNum] > 0) {
      logs.push(`⏳ *Defence* is on cooldown for ${battle.defenceCooldown[fighterNum]} more turn(s)!`);
      return {
        statusText: formatBattleStatus(battle) + '\n' + logs.join('\n'),
        promptText: formatBattlePrompt(battle),
        ended: false
      };
    }

    battle.defenceCooldown[fighterNum] = 2; // 2 turn cooldown
    logs.push(`🛡️ *${currentFighter.name}* braces for impact! Defence ready for 2 turns.`);
  } else if (action.type === 'timeout') {
    logs.push(`⏰ *${currentFighter.name}* took too long and forfeited the turn!`);
  }

  // Check for battle end
  if (opponent.hp <= 0) {
    logs.push(`\n🏆 *${currentFighter.name}* wins! *${opponent.name}* fainted!`);
    deleteBattle(groupId);
    return {
      statusText: formatBattleStatus(battle) + '\n' + logs.join('\n'),
      ended: true,
      winner: currentFighter,
      loser: opponent,
      winnerNum: fighterNum
    };
  }

  // Switch turns
  battle.turn = opponentNum;
  battle.round++;
  battle.lastAction = action;

  // Request next input and set up prompt
  battle._pendingPrompt = null; // Will be set by requestInput
  const promptPromise = requestInput(battle, opponentNum);

  // Return current status + logs, and the next prompt will come from the promise
  // But we need to return the prompt text for the NEXT player
  // We'll just return the current status and let the next input handler send the prompt
  return {
    statusText: formatBattleStatus(battle) + '\n' + logs.join('\n'),
    promptText: '', // Will be sent when the promise resolves
    ended: false,
    // Store the prompt promise for the next turn
    _nextPromptPromise: promptPromise
  };
}

function requestInput(battle, fighterNum) {
  const fighter = battle[fighterNum === 1 ? 'fighter1' : 'fighter2'];
  const opponent = battle[fighterNum === 1 ? 'fighter2' : 'fighter1'];

  // Get available moves
  const staticData = getStaticData(fighter.pokemonName || fighter.name);
  const moves = getDamagingMoves(staticData);

  let moveList = moves.slice(0, 4).map(m => {
    const cd = battle.moveCooldowns[fighterNum][m.name] || 0;
    const cdText = cd > 0 ? ` (CD: ${cd})` : '';
    const usedText = battle.usedMoves[fighterNum] === m.name ? ' ❌ (used last turn)' : '';
    return `  ▸ *${m.name}* (${m.type}) - PWR: ${m.power} | ACC: ${m.accuracy || 100}%${cdText}${usedText}`;
  }).join('\n');

  let defenceText = '';
  if (battle.defenceCooldown[fighterNum] > 0) {
    defenceText = `  ▸ *Defence* ❌ (CD: ${battle.defenceCooldown[fighterNum]})`;
  } else {
    defenceText = `  ▸ *Defence* ✅`;
  }

  // Store prompt data for the message handler
  battle._pendingPrompt = {
    fighter,
    opponent,
    moveList,
    defenceText,
    fighterNum
  };

  // Return a promise that resolves when the next input is received
  return new Promise((resolve) => {
    setPendingInput(battle.groupId, fighter.userId, async (action) => {
      const turnResult = await processBattleTurn(battle.groupId, action);
      resolve(turnResult);
    });
  });
}

/**
 * Format battle status for display.
 */
export function formatBattleStatus(battle) {
  const f1 = battle.fighter1;
  const f2 = battle.fighter2;

  const hpBar = (current, max) => {
    const pct = current / max;
    const bars = Math.round(pct * 10);
    return '█'.repeat(bars) + '░'.repeat(10 - bars) + ` ${current}/${max}`;
  };

  let text = `\n⚔️ *BATTLE* ⚔️\n`;
  text += `━━━━━━━━━━━━━━━━━━━\n`;
  text += `🔴 *${f1.name}* (Lv.${f1.level})\n   HP: ${hpBar(f1.hp, f1.maxHp)}\n\n`;
  text += `🔵 *${f2.name}* (Lv.${f2.level})\n   HP: ${hpBar(f2.hp, f2.maxHp)}\n`;
  text += `━━━━━━━━━━━━━━━━━━━\n`;
  text += `🎯 Turn: *${battle.turn === 1 ? f1.name : f2.name}* (Round ${battle.round})\n`;

  if (battle.isWager) {
    text += `💎 *WAGER BATTLE* - Loser loses their Pokémon!\n`;
  }

  return text;
}

/**
 * Format the action prompt for the current player.
 */
export function formatBattlePrompt(battle) {
  if (!battle._pendingPrompt) return '';
  const { fighter, opponent, moveList, defenceText, fighterNum } = battle._pendingPrompt;

  let text = `\n🎮 *${fighter.name}'s Turn!* (Lv.${fighter.level})\n`;
  text += `📋 *Available Moves:*\n${moveList}\n\n`;
  text += `${defenceText}\n\n`;
  text += `💡 *Commands:*\n`;
  text += `  ▸ \`.attack <move name>\` - Use a move\n`;
  text += `  ▸ \`.defence\` - Block next attack (2 turn cooldown)\n`;
  text += `⏰ _You have 60 seconds to respond._`;

  return text;
}

export { activeBattles, pendingInputs };

// Backward-compatible facade used by the current Pokemon commands and message handler.
export const battleManager = Object.freeze({
  createBattle,
  getBattle,
  deleteBattle,
  handleBattleInput,
  processBattleTurn,
  formatBattleStatus,
  formatBattlePrompt
});
