/**
 * Gift a Pokémon to another trainer
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { giftPokemon } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'gift',
  aliases: ['pokegift', 'pgift'],
  category: 'games',
  description: 'Gift a Pokémon to another trainer. Usage: .gift @user <pokemon name>',
  usage: '@user <pokemon name>',
  minArgs: 2,
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const from = senderOf(message);
    const fromKey = personKey(from);

    if (!message.mentions?.length) {
      return message.reply(usage(this, ctx.prefix, t('pokemon.gift.usage')));
    }

    const toJid = message.mentions[0];
    const toNum = String(toJid).split('@')[0].split(':')[0];
    const toKey = personKey({ number: toNum.includes('-') ? '' : toNum, lid: toNum });

    if (fromKey && toKey && fromKey === toKey) {
      return message.reply(box(t('pokemon.gift.invalid.title'), [t('pokemon.gift.self')]));
    }

    const pokemonName = args.filter((a) => !a.startsWith('@')).join(' ').trim();
    if (!pokemonName) {
      return message.reply(usage(this, ctx.prefix, t('pokemon.gift.name_required')));
    }

    const result = await giftPokemon(fromKey, toKey, pokemonName);
    if (!result.success) {
      if (result.reason === 'not_owned') {
        return message.reply(box(t('pokemon.gift.failed.title'), [t('pokemon.gift.not_owned', { name: pokemonName })]));
      }
      return message.reply(box(t('pokemon.gift.failed.title'), [t('pokemon.gift.failed')]));
    }

    await message.reply(box(t('pokemon.gift.success.title'), [t('pokemon.gift.success.body', { name: result.pokemon.name, level: result.pokemon.level, prestige: result.pokemon.inheritedPrestige || 0 })]));
  }
};
