/**
 * Pokedex - view your (or another trainer's) collection
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { getLevelBadge } from '../../systems/pokemon/constants.js';
import { mentionOf } from '../../utils/mentions.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'pokedex',
  aliases: ['dex', 'pokelist', 'plist'],
  category: 'games',
  description: 'View a trainer Pokédex. Usage: .pokedex [tag] [page] | .pokedex @user',
  usage: '[@user] [filter] [page]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    let target = senderOf(message);
    let targetName = message.pushName || 'Trainer';
    let rest = [...args];

    // Mentioned user
    if (message.mentions?.length) {
      const jid = message.mentions[0];
      const num = String(jid).split('@')[0].split(':')[0];
      target = { number: num.includes('-') ? '' : num, lid: num, jid };
      targetName = num;
      rest = args.filter((a) => !a.startsWith('@'));
    }

    const userKey = personKey(target);
    const dex = await pokemonStore.getUserPokedex(userKey);
    const stats = await pokemonStore.getUserStats(userKey);

    if (!dex.length) {
      return message.reply(box(t('pokemon.pokedex.empty.title'), [t('pokemon.pokedex.empty.body', { trainer: targetName, prefix: ctx.prefix })]));
    }

    let page = 1;
    let tag = '';
    if (rest.length) {
      const last = rest[rest.length - 1];
      if (!isNaN(parseInt(last, 10))) {
        page = parseInt(last, 10) || 1;
        tag = rest.slice(0, -1).join(' ').trim();
      } else {
        tag = rest.join(' ').trim();
      }
    }

    let filtered = dex;
    if (tag) {
      const t = tag.toLowerCase();
      if (t === 'legendary') {
        filtered = dex.filter((p) => pokemonStore.pokemonMetaMap?.[p.name.toLowerCase()]?.isLeg);
      } else if (t === 'mythical' || t === 'mythic') {
        filtered = dex.filter((p) => pokemonStore.pokemonMetaMap?.[p.name.toLowerCase()]?.isMyth);
      } else {
        filtered = dex.filter((p) => p.name.toLowerCase().includes(t));
      }
    }

    if (!filtered.length) {
      return message.reply(box(t('pokemon.pokedex.no_matches.title'), [t('pokemon.pokedex.no_matches.body', { tag })]));
    }

    const perPage = 15;
    const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    page = Math.min(Math.max(1, page), totalPages);
    const start = (page - 1) * perPage;
    const items = filtered.slice(start, start + perPage);

    let list = `${t('pokemon.pokedex.header', { trainer: targetName })}\n\n`;
    list += `${t('pokemon.pokedex.summary', { total: stats.total, unique: stats.unique })}\n`;
    if (tag) list += `${t('pokemon.pokedex.filter', { tag, count: filtered.length })}\n`;
    list += `━━━━━━━━━━━━━━━━━━━━\n`;

    items.forEach((p, i) => {
      const rank = start + i + 1;
      list += `${t('pokemon.pokedex.row', {
        badge: getLevelBadge(p.bestLevel), rank, shiny: p.isShiny ? '✨ ' : '',
        name: p.name, level: p.bestLevel, count: p.count
      })}\n`;
    });

    list += `━━━━━━━━━━━━━━━━━━━━\n`;
    if (totalPages > 1) {
      list += t('pokemon.pokedex.page', { page, total: totalPages });
      if (page < totalPages) list += ` — \`${ctx.prefix}pokedex ${tag ? tag + ' ' : ''}${page + 1}\``;
      list += '\n';
    }
    list += t('pokemon.pokedex.details_hint', { prefix: ctx.prefix });

    await message.reply(list);
  }
};
