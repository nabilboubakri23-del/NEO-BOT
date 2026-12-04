/**
 * Gift a Pokémon to another trainer
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { giftPokemon } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';

export default {
  name: 'gift',
  aliases: ['pokegift', 'pgift'],
  category: 'games',
  description: 'Gift a Pokémon to another trainer. Usage: .gift @user <pokemon name>',
  usage: '@user <pokemon name>',
  minArgs: 2,
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const from = senderOf(message);
    const fromKey = personKey(from);

    if (!message.mentions?.length) {
      return message.reply(usage(this, ctx.prefix, 'Mention the trainer to gift.'));
    }

    const toJid = message.mentions[0];
    const toNum = String(toJid).split('@')[0].split(':')[0];
    const toKey = personKey({ number: toNum.includes('-') ? '' : toNum, lid: toNum });

    if (fromKey && toKey && fromKey === toKey) {
      return message.reply(box('Invalid', ['❌ You cannot gift a Pokémon to yourself.']));
    }

    const pokemonName = args.filter((a) => !a.startsWith('@')).join(' ').trim();
    if (!pokemonName) {
      return message.reply(usage(this, ctx.prefix, 'Specify the Pokémon name.'));
    }

    const result = await giftPokemon(fromKey, toKey, pokemonName);
    if (!result.success) {
      if (result.reason === 'not_owned') {
        return message.reply(box('Gift Failed', [`❌ You do not own a *${pokemonName}*.`]));
      }
      return message.reply(box('Gift Failed', [`❌ Could not gift (${result.reason}).`]));
    }

    await message.reply(box('GIFT SENT', [
      `🎁 You gifted *${result.pokemon.name}* (Lv.${result.pokemon.level})!`,
      `_Prestige stamp:_ ${result.pokemon.inheritedPrestige || 0}`,
      '',
      '_The Pokémon is now in their Pokédex._'
    ]));
  }
};
