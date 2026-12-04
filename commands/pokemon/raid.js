/**
 * Raid - simplified co-op raid status / placeholder entry
 * Full raid engine can be expanded later (raidStore port).
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { ensureAccount, removeInventoryItem, getInventory } from '../../systems/economy/economyStore.js';
import { box, usage } from '../../utils/formatter.js';

// In-memory active raids per group (lightweight v1)
const activeRaids = new Map();

export default {
  name: 'raid',
  aliases: ['pokeraid', 'boss'],
  category: 'games',
  description: 'Epic raid status / enter. Usage: .raid | .raid enter <pokemon> | .raid status',
  usage: '[enter <pokemon>|status]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const groupId = message.chat;
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const name = message.pushName || 'Trainer';
    const sub = (args[0] || 'status').toLowerCase();

    if (sub === 'help') {
      return message.reply(box('RAID HELP', [
        `\`${ctx.prefix}raid\` — status`,
        `\`${ctx.prefix}raid enter <your pokemon>\` — join (costs 1 Raid Pass)`,
        `\`${ctx.prefix}raid start\` — owner/mod can seed a practice raid`,
        '',
        '_Full boss combat AI is staged for a later update._'
      ]));
    }

    if (sub === 'start' && (ctx.access?.isCreator || ctx.access?.isAdmin)) {
      activeRaids.set(groupId, {
        boss: 'Practice Legendary',
        hp: 10000,
        maxHp: 10000,
        players: [],
        startedAt: Date.now()
      });
      return message.reply(box('RAID STARTED', [
        '🐉 Practice Legendary appeared!',
        'HP: 10000',
        `Join: \`${ctx.prefix}raid enter <pokemon>\``
      ]));
    }

    if (sub === 'enter') {
      const raid = activeRaids.get(groupId);
      if (!raid) {
        return message.reply(box('No Raid', [
          '❌ No active raid in this group.',
          `Mods: \`${ctx.prefix}raid start\``
        ]));
      }
      const poke = args.slice(1).join(' ').trim();
      if (!poke) {
        return message.reply(usage(this, ctx.prefix, 'Specify your Pokémon.'));
      }
      if (raid.players.some((p) => p.userKey === userKey)) {
        return message.reply(box('Already In', ['✅ You already joined this raid.']));
      }
      const inv = await getInventory(userKey);
      const pass = (inv.items || []).find((i) => i.itemName === 'Raid Pass' && i.quantity > 0);
      if (!pass) {
        return message.reply(box('No Pass', [
          '❌ Need a Raid Pass.',
          `Buy: \`${ctx.prefix}shop buy raid pass\``
        ]));
      }
      await removeInventoryItem(userKey, 'Raid Pass', 1);
      raid.players.push({ userKey, name, pokemon: poke, dmg: 0 });
      // Simple damage contribution
      const dmg = 500 + Math.floor(Math.random() * 1500);
      raid.hp = Math.max(0, raid.hp - dmg);
      raid.players[raid.players.length - 1].dmg = dmg;

      let extra = '';
      if (raid.hp <= 0) {
        extra = '\n🏆 *BOSS DEFEATED!* Rewards pending full raid engine.';
        activeRaids.delete(groupId);
      }

      return message.reply(box('RAID JOIN', [
        `🎟️ *${name}* entered with *${poke}*`,
        `💥 Damage: ${dmg}`,
        `❤️ Boss HP: ${raid.hp}/${raid.maxHp}`,
        `👥 Players: ${raid.players.length}`,
        extra || null
      ]));
    }

    // status
    const raid = activeRaids.get(groupId);
    if (!raid) {
      return message.reply(box('RAID STATUS', [
        '📭 No active raid.',
        `Start (admin): \`${ctx.prefix}raid start\``,
        `Help: \`${ctx.prefix}raid help\``
      ]));
    }

    const lines = [
      `🐉 Boss: *${raid.boss}*`,
      `❤️ HP: *${raid.hp}/${raid.maxHp}*`,
      `👥 Players: *${raid.players.length}*`,
      ''
    ];
    raid.players
      .slice()
      .sort((a, b) => b.dmg - a.dmg)
      .forEach((p, i) => {
        lines.push(`${i + 1}. ${p.name} — ${p.pokemon} (${p.dmg} dmg)`);
      });

    await message.reply(box('RAID STATUS', lines));
  }
};
