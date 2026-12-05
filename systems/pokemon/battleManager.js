/**
 * Battle Manager - Turn-based battle system for Pokemon
 * FIXED v2: Complete battle cycle with message callbacks
 */

import { activeBattles } from './pokemonStore.js';
import { getTypeEffectiveness } from './constants.js';
import { getStaticData } from './pokemonStore.js';
import { pokemonTypeName, translate } from './i18n.js';

const pendingInputs = new Map();
let messageSender = null;
let battleResultHandler = null;

/**
 * Set the message sender callback for battle events.
 * This should be called once during bot initialization.
 */
export function setBattleMessageSender(sender) {
  messageSender = sender;
}

/** Set an optional callback for completed battles. */
export function setBattleResultHandler(handler) {
  battleResultHandler = typeof handler === 'function' ? handler : null;
}

async function notifyBattleResult(result) {
  if (!battleResultHandler) return '';
  try {
    return await battleResultHandler(result) || '';
  } catch (err) {
    console.error('[Battle] Failed to settle battle result:', err);
    return '';
  }
}

export async function settleBattleResult(result) {
  return notifyBattleResult(result);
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
export function createBattle(groupId, fighter1, fighter2) {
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
    rewardEligible: false,
    startedAt: Date.now()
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
    await sendBattleMessage(groupId, translate('pokemon.battle.not_found'));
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
    const result = { ended: true, reason: 'timeout', winner, loser, winnerNum: opponentNum, battle };
    const rewardMessage = await notifyBattleResult(result);
    const text = translate('pokemon.battle.timeout', { loser: loser.name, winner: winner.name });
    await sendBattleMessage(groupId, rewardMessage ? `${text}\n\n${rewardMessage}` : text);
    return result;
  }

  if (action.type === 'attack') {
    const moveName = action.moveName;
    if (!moveName) {
      logs.push(translate('pokemon.battle.move.required'));
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    const staticData = getStaticData(currentFighter.pokemonName || currentFighter.name);
    const moves = getDamagingMoves(staticData);
    const move = moves.find(m => m.name.toLowerCase() === moveName.toLowerCase());

    if (!move) {
      logs.push(translate('pokemon.battle.move.unknown', { pokemon: currentFighter.name, move: moveName, moves: moves.map(m => m.name).join(', ') }));
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    if (battle.moveCooldowns[fighterNum][move.name] > 0) {
      logs.push(translate('pokemon.battle.move.cooldown', { move: move.name, count: battle.moveCooldowns[fighterNum][move.name] }));
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    if (battle.usedMoves[fighterNum] === move.name) {
      logs.push(translate('pokemon.battle.move.rotate', { move: move.name }));
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    const dmgResult = calculateDamage(currentFighter, opponent, move, currentFighter.level, opponent.level);

    if (dmgResult.missed) {
      logs.push(translate('pokemon.battle.move.missed', { pokemon: currentFighter.name, move: move.name }));
    } else if (battle.defending[opponentNum]) {
      battle.defending[opponentNum] = false;
      logs.push(translate('pokemon.battle.move.blocked', { pokemon: opponent.name, move: move.name }));
    } else {
      opponent.hp = Math.max(0, opponent.hp - dmgResult.damage);

      let effText = '';
      if (dmgResult.effectiveness > 1) effText = translate('pokemon.battle.effectiveness.super');
      else if (dmgResult.effectiveness < 1 && dmgResult.effectiveness > 0) effText = translate('pokemon.battle.effectiveness.weak');
      else if (dmgResult.effectiveness === 0) effText = translate('pokemon.battle.effectiveness.none');
      const critText = dmgResult.isCrit ? translate('pokemon.battle.critical') : '';
      logs.push(translate('pokemon.battle.move.used', { pokemon: currentFighter.name, move: move.name, critical: critText, effectiveness: effText }));
      logs.push(translate('pokemon.battle.move.damage', { pokemon: opponent.name, damage: dmgResult.damage, hp: opponent.hp, maxHp: opponent.maxHp }));
    }

    battle.moveCooldowns[fighterNum][move.name] = 1;
    battle.usedMoves[fighterNum] = move.name;

  } else if (action.type === 'defence') {
    if (battle.defenceCooldown[fighterNum] > 0) {
      logs.push(translate('pokemon.battle.defence.cooldown', { count: battle.defenceCooldown[fighterNum] }));
      await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
      await promptNextPlayer(battle, fighterNum);
      return { ended: false };
    }

    battle.defenceCooldown[fighterNum] = 2;
    battle.defending[fighterNum] = true;
    logs.push(translate('pokemon.battle.defence.ready', { pokemon: currentFighter.name }));
  }

  // Check for battle end
  if (opponent.hp <= 0) {
    logs.push(`\n${translate('pokemon.battle.winner', { winner: currentFighter.name, loser: opponent.name })}`);
    const winner = currentFighter;
    const loser = opponent;
    deleteBattle(groupId);
    const result = { ended: true, reason: 'knockout', winner, loser, winnerNum: fighterNum, battle };
    const rewardMessage = await notifyBattleResult(result);
    if (rewardMessage) logs.push(`\n${rewardMessage}`);
    await sendBattleMessage(groupId, formatBattleStatus(battle) + '\n' + logs.join('\n'));
    return result;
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
    const cdText = cd > 0 ? translate('pokemon.battle.prompt.cooldown', { count: cd }) : '';
    const usedText = battle.usedMoves[fighterNum] === m.name ? translate('pokemon.battle.prompt.used_last_turn') : '';
    return `  ▸ *${m.name}* (${pokemonTypeName(m.type)}) - ${translate('pokemon.battle.power')}: ${m.power} | ${translate('pokemon.battle.accuracy')}: ${m.accuracy || 100}%${cdText}${usedText}`;
  }).join('\n');

  let defenceText = '';
  if (battle.defenceCooldown[fighterNum] > 0) {
    defenceText = `  ▸ *${translate('pokemon.battle.prompt.defence')}* ❌${translate('pokemon.battle.prompt.cooldown', { count: battle.defenceCooldown[fighterNum] })}`;
  } else {
    defenceText = `  ▸ *${translate('pokemon.battle.prompt.defence')}* ✅`;
  }

  let text = `\n${translate('pokemon.battle.prompt.turn', { name: fighter.name, level: fighter.level })}\n`;
  text += `${translate('pokemon.battle.prompt.moves')}\n${moveList}\n\n`;
  text += `${defenceText}\n\n`;
  text += `${translate('pokemon.battle.prompt.commands')}\n`;
  text += `  ${translate('pokemon.battle.prompt.attack_help')}\n`;
  text += `  ${translate('pokemon.battle.prompt.defence_help')}\n`;
  text += translate('pokemon.battle.prompt.timeout');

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

  let text = `\n⚔️ *${translate('pokemon.battle.status.title')}* ⚔️\n`;
  text += `━━━━━━━━━━━━━━━━━━━\n`;
  text += `🔴 *${f1.name}* (Lv.${f1.level})\n   ${translate('pokemon.battle.hp')}: ${hpBar(f1.hp, f1.maxHp)}\n\n`;
  text += `🔵 *${f2.name}* (Lv.${f2.level})\n   ${translate('pokemon.battle.hp')}: ${hpBar(f2.hp, f2.maxHp)}\n`;
  text += `━━━━━━━━━━━━━━━━━━━\n`;
  text += `${translate('pokemon.battle.status.turn', { name: battle.turn === 1 ? f1.name : f2.name, round: battle.round })}\n`;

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
  setBattleMessageSender,
  setBattleResultHandler,
  settleBattleResult
});
