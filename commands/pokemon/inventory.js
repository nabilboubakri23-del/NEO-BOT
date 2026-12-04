/**
 * Inventory - pokeballs, crystals, items
 */
import { senderOf } from '../../utils/targets.js';
import { getInventory, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';
import { personKey } from '../../utils/targets.js';

export default {
  name: 'inventory',
  aliases: ['inv', 'bag', 'items'],
  category: 'games',
  description: 'View your Pokémon inventory (balls, crystals, items).',
  scope: 'both',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const inv = await getInventory(personKey(who));

    const lines = [
      `🔴 *Poké Balls:* ${(inv.pokeballs || 0).toLocaleString()}`,
      `💰 *PokéCoins:* ${(inv.pokecoins || 0).toLocaleString()}`,
      `💎 *Radiant Crystals:* ${(inv.radiantCrystals || 0).toLocaleString()}`,
      ''
    ];

    const items = inv.items || [];
    if (!items.length) {
      lines.push('_No special items yet._', `Buy some with \`${ctx.prefix}shop\``);
    } else {
      lines.push('📦 *Items:*');
      for (const it of items) {
        lines.push(`  • ${it.itemName} ×${it.quantity}`);
      }
    }

    await message.reply(box('INVENTORY', lines));
  }
};
