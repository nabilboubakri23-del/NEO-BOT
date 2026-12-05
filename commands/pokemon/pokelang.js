import { ensureAccount } from '../../systems/economy/economyStore.js';
import { getPokemonLocale, translate } from '../../systems/pokemon/i18n.js';
import { senderOf } from '../../utils/targets.js';

export default {
  name: 'pokelang',
  aliases: ['pokemonlanguage', 'pokelanguage'],
  category: 'games',
  description: 'Choose the Pokémon game language (Arabic or English).',
  usage: '[ar|en]',
  async execute(sock, message, args, ctx) {
    const sender = senderOf(message);
    const account = ensureAccount(sender, message.pushName);
    const requested = String(args[0] || '').trim().toLowerCase();
    if (!requested) {
      const locale = getPokemonLocale(message);
      return message.reply(translate('pokemon.language.current', {}, locale) + '\n' + translate('pokemon.language.usage', { prefix: ctx.prefix }, locale));
    }
    if (!['ar', 'en'].includes(requested)) {
      const locale = getPokemonLocale(message);
      return message.reply(translate('pokemon.language.invalid', {}, locale) + '\n' + translate('pokemon.language.usage', { prefix: ctx.prefix }, locale));
    }
    account.pokemonLocale = requested;
    // ensureAccount marks the economy document dirty; this mutation is persisted with that save.
    return message.reply(translate('pokemon.language.changed', {}, requested));
  }
};
