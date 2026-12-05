/**
 * Inventory - pokeballs, crystals, items
 */
import { senderOf } from '../../utils/targets.js';
import { getInventory, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';
import { personKey } from '../../utils/targets.js';
import { getPokemonLocale, pokemonItemName, translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'inventory',
  aliases: ['inv', 'bag', 'items'],
  category: 'games',
  description: 'View your Pokémon inventory (balls, crystals, items).',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const inv = await getInventory(personKey(who));

    const lines = [
      `🔴 *${t('pokemon.balance.balls')}:* ${(inv.pokeballs || 0).toLocaleString()}`,
      `💰 *${t('pokemon.balance.coins')}:* ${(inv.pokecoins || 0).toLocaleString()}`,
      `💎 *${t('pokemon.balance.crystals')}:* ${(inv.radiantCrystals || 0).toLocaleString()}`,
      ''
    ];

    const items = inv.items || [];
    if (!items.length) {
      lines.push(t('pokemon.inventory.empty'), t('pokemon.inventory.buy', { prefix: ctx.prefix }));
    } else {
      lines.push(t('pokemon.inventory.items'));
      for (const it of items) {
        lines.push(`  • ${pokemonItemName(it.itemName, getPokemonLocale(message))} ×${it.quantity}`);
      }
    }

    await message.reply(box(t('pokemon.inventory.title'), lines));
  }
};
