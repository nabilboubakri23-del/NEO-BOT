/**
 * Pokedex - view your (or another trainer's) collection
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import { getLevelBadge } from '../../systems/pokemon/constants.js';
import { mentionOf } from '../../utils/mentions.js';

export default {
  name: 'pokedex',
  aliases: ['dex', 'pokelist', 'plist'],
  category: 'games',
  description: 'View a trainer Pokédex. Usage: .pokedex [tag] [page] | .pokedex @user',
  usage: '[@user] [filter] [page]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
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
      return message.reply(box('Empty Pokédex', [
        `📭 *${targetName}* has no Pokémon yet.`,
        '',
        '_Wild Pokémon spawn every 25 messages._',
        `Catch with: \`${ctx.prefix}catch <name>\``
      ]));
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
      return message.reply(box('No Matches', [`No Pokémon matching *"${tag}"* in this Pokédex.`]));
    }

    const perPage = 15;
    const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    page = Math.min(Math.max(1, page), totalPages);
    const start = (page - 1) * perPage;
    const items = filtered.slice(start, start + perPage);

    let list = `📖 *${targetName.toUpperCase()}'S POKÉDEX*\n\n`;
    list += `🏆 Total: *${stats.total}* | Unique: *${stats.unique}*\n`;
    if (tag) list += `🔍 Filter: "${tag}" (${filtered.length})\n`;
    list += `━━━━━━━━━━━━━━━━━━━━\n`;

    items.forEach((p, i) => {
      const rank = start + i + 1;
      list += `${getLevelBadge(p.bestLevel)} *#${rank}* │ ${p.isShiny ? '✨ ' : ''}*${p.name}* — Lv.${p.bestLevel} (×${p.count})\n`;
    });

    list += `━━━━━━━━━━━━━━━━━━━━\n`;
    if (totalPages > 1) {
      list += `📄 Page ${page}/${totalPages}`;
      if (page < totalPages) list += ` — \`${ctx.prefix}pokedex ${tag ? tag + ' ' : ''}${page + 1}\``;
      list += '\n';
    }
    list += `💡 \`${ctx.prefix}pokemon details <name>\` for card info.`;

    await message.reply(list);
  }
};
