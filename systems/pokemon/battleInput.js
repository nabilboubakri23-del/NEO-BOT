import { personKey, senderOf } from '../../utils/targets.js';

const CONTROL = /^(?:\.|-)\s*(?:attack(?:\s+.+)?|defen[cs]e)$/i;

/** Route only group battle controls; ordinary commands remain with commandHandler. */
export function dispatchBattleControl(message, battleManager) {
  if (!message?.isGroup || typeof message.text !== 'string' || !CONTROL.test(message.text.trim())) {
    return { handled: false };
  }
  const userId = message.personKey || personKey(message.identity) || personKey(senderOf(message));
  if (!userId) return { handled: false };
  return battleManager.handleBattleInput(message.chat, userId, message.text);
}
