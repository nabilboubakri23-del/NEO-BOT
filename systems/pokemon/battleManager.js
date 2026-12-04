/**
 * Battle Manager - Turn-based battle system for Pokemon
 * FIXED v2: Complete battle cycle with message callbacks
 */

import { activeBattles } from './pokemonStore.js';
import { getTypeEffectiveness } from './constants.js';
import { getStaticData } from './pokemonStore.js';

const pendingInputs = new Map();
let messageSender = null;

/**
 * Set the message sender callback for battle events.
 * This should be called once during bot initialization.
 */
export function setBattleMessageSender(sender) {
  messageSender = sender;
}

/**
 * Send a message via the callback.
 */
async function sendBattleMessage(groupId, text) {
  if (!messageSender || !text) return;
  try {
    await messageSender(groupId, text);
  } catch (err) {
    console.error('[Battle] Failed to send message:', err);
  }
}

/**
 * Calculate damage with type effectiveness, STAB, and random variance.
 */
function calculateDamage(attacker, defender, move, attackerLevel, defenderLevel) {
  if (!move.power || move.power <= 0) return { damage: 0, effectiveness: 1, missed: false };

  const power = move.power;
  const attackType = move.type;

  const atkStat = attackerLevel * 2;
  const defStat = defenderLevel * 1.5;

  let damage = Math.floor((((2 * attackerLevel / 5 + 2) * power * atkStat / defStat) / 50) + 2);

  const effectiveness = getTypeEffectiveness(attackType, defender.types);
  damage = Math.floor(damage * effectiveness);

  if (attacker.types && attacker.types.includes(attackType)) {
    damage = Math.floor(damage * 1.5);
  }

  damage = Math.floor(damage * (0.85 + Math.random() * 0.15));

  const accuracy = move.accuracy || 100;
  if (Math.random() * 100 > accuracy) {
    return { damage: 0, effectiveness, missed: true };
  }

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
    defending: { 1: false, 2: false },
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
  const baseHp = fighter.baseStats?.hp || fighter.hp || 50;
  const hpValue = typeof baseHp === 'string' ? parseInt(baseHp) || 50 : baseHp;
  return Math.floor(hpValue * fighter.level / 50) + fighter.level + 10;
}

export function getBattle(groupId) {
  return activeBattles.get(groupId) || null;
}

export function deleteBattle(groupId) {
  activeBattles.delete(groupId);
  clearPendingInput(groupId);
}

function setPendingInput(groupId, expectedUserId, onInput, timeoutMs = 60000) {
  clearPendingInput(groupId);
  const timer = setTimeout(() => {
    const pending = pendingInputs.get(groupId);
    if (pending) {
      pendingInputs.delete(groupId);
      // Handle timeout as a forfeit
      onInput({ type: 'timeout' });
    }
  }, timeoutMs);
  pendingInputs.set(groupId, { onInput, expectedUserId, timer });
}

function clearPendingInput(groupId) {
  const pending = pendingInputs.get(groupId);
  if (pending) {
    clearTimeout(pending.timer);
    pendingInputs.delete(groupId);
  }
}

/**
 * Handle battle input from a player (.attack or .defence).
 * Returns { handled: true } if input was consumed.
 */
export function handleBattleInput(groupId, userId, body) {
  const battle = activeBattles.get(groupId);
  if (!battle) return { handled: false };

  const pending = pendingInputs.get(groupId);
  if (!pending) return { handled: false };
  if (pending.expectedUserId !== userId) return { handled: false };

  if (typeof body !== 'string') return { handled: false };
  const lower = body.toLowerCase().trim();

  let action = null;
  if (lower.startsWith('.attack') || lower.startsWith('-attack')) {
    const moveName = lower.replace(/^[-.]\w+\s*/, '').trim();
    action = { type: 'attack', moveName };
  } else if (lower === '.defence' || lower === '-defence' || lower === '.defense' || lower === '-defense') {
    action = { type: 'defence' };
  } else {
    return { handled: false };
  }

  // Consume the input
  pendingInputs.delete(groupId);
  clearTimeout(pending.timer);

  // Trigger the battle cycle
  pending.onInput(action);

  return { handled: true };
}

/**
 * Process a battle turn and send results via callback.
 * This is the core battle loop - it continues until battle ends.
 */
export async function processBattleTurn(groupId, action) {
  const battle = activeBattles.get(groupId);
  if (!battle) {
    await sendBattleMessage(groupId, '❌ Battle not found.');
    return { ended: true, reason: 'no_battle' };
  }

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

  if (action.type === 'timeout') {
    const winner = opponent;
    const loser = currentFighter;
    deleteBattle(groupId);
    await sendBattleMessage(groupId, `⏰ *${loser.name}* did not respond in time and forfeited.\n🏆 *${winner.name}* wins!`);
    return { ended: true, reason: 'timeout', winner, loser, winnerNum: opponentNum };
  }

  if (action.type === 'attack') {
    const moveName = action.moveName;
    if (!moveName) {
      logs.push('❌ Please specify a move name!');
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    const staticData = getStaticData(currentFighter.pokemonName || currentFighter.name);
    const moves = getDamagingMoves(staticData);
    const move = moves.find(m => m.name.toLowerCase() === moveName.toLowerCase());

    if (!move) {
      logs.push(`❌ *${currentFighter.name}* doesn't know *${moveName}*!`);
      logs.push(`Available moves: ${moves.map(m => m.name).join(', ')}`);
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    if (battle.moveCooldowns[fighterNum][move.name] > 0) {
      logs.push(`⏳ *${move.name}* is on cooldown for ${battle.moveCooldowns[fighterNum][move.name]} more turn(s)!`);
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    if (battle.usedMoves[fighterNum] === move.name) {
      logs.push(`❌ You must rotate moves! *${move.name}* was used last turn.`);
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    const dmgResult = calculateDamage(currentFighter, opponent, move, currentFighter.level, opponent.level);

    if (dmgResult.missed) {
      logs.push(`💨 *${currentFighter.name}'s ${move.name} missed!*`);
    } else if (battle.defending[opponentNum]) {
      battle.defending[opponentNum] = false;
      logs.push(`🛡️ *${opponent.name}* blocked *${move.name}* completely!`);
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

    battle.moveCooldowns[fighterNum][move.name] = 1;
    battle.usedMoves[fighterNum] = move.name;

  } else if (action.type === 'defence') {
    if (battle.defenceCooldown[fighterNum] > 0) {
      logs.push(`⏳ *Defence* is on cooldown for ${battle.defenceCooldown[fighterNum]} more turn(s)!`);
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    battle.defenceCooldown[fighterNum] = 2;
    battle.defending[fighterNum] = true;
    logs.push(`🛡️ *${currentFighter.name}* braces and will block the next attack!`);
  }

  // Check for battle end
  if (opponent.hp <= 0) {
    logs.push(`\n🏆 *${currentFighter.name}* wins! *${opponent.name}* fainted!`);
    const winner = currentFighter;
    const loser = opponent;
    deleteBattle(groupId);
    await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
    return { ended: true, winner, loser, winnerNum: fighterNum };
  }

  // Switch turns
  battle.turn = opponentNum;
  battle.round++;
  battle.lastAction = action;

  // Send turn result
  await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));

  // Prompt next player
  await promptNextPlayer(battle, opponentNum);

  return { ended: false };
}

/**
 * Prompt the next player for input.
 */
async function promptNextPlayer(battle, fighterNum) {
  const fighter = battle[fighterNum === 1 ? 'fighter1' : 'fighter2'];
  const promptText = buildPromptText(battle, fighterNum);

  await sendBattleMessage(battle.groupId, promptText);

  // Set up input listener
  setPendingInput(battle.groupId, fighter.userId, async (action) => {
    await processBattleTurn(battle.groupId, action);
  });
}

/**
 * Build the prompt text for a player.
 */
function buildPromptText(battle, fighterNum) {
  const fighter = battle[fighterNum === 1 ? 'fighter1' : 'fighter2'];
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

  let text = `\n🎮 *${fighter.name}'s Turn!* (Lv.${fighter.level})\n`;
  text += `📋 *Available Moves:*\n${moveList}\n\n`;
  text += `${defenceText}\n\n`;
  text += `💡 *Commands:*\n`;
  text += `  ▸ \`.attack <move name>\` - Use a move\n`;
  text += `  ▸ \`.defence\` - Block next attack (2 turn cooldown)\n`;
  text += `⏰ _You have 60 seconds to respond._`;

  return text;
}

/**
 * Format battle status for display.
 */
export function formatBattleStatus(battle) {
  const f1 = battle.fighter1;
  const f2 = battle.fighter2;

  const hpBar = (current, max) => {
    const pct = Math.max(0, Math.min(1, current / max));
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
  const { fighterNum } = battle._pendingPrompt;
  return buildPromptText(battle, fighterNum);
}

/**
 * Start the battle loop - call this after createBattle.
 */
export async function startBattle(battle) {
  // Send initial status
  await sendBattleMessage(battle.groupId, formatBattleStatus(battle));
  // Prompt first player
  await promptNextPlayer(battle, battle.turn);
}

export { activeBattles, pendingInputs };

// Backward-compatible facade
export const battleManager = Object.freeze({
  createBattle,
  getBattle,
  deleteBattle,
  handleBattleInput,
  processBattleTurn,
  startBattle,
  formatBattleStatus,
  formatBattlePrompt,
  setBattleMessageSender
});
