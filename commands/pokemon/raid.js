/**
 * Raid — co-op boss battle with real rewards
 * Usage: .raid | .raid start | .raid enter <pokemon> | .raid status | .raid help
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  ensureAccount,
  removeInventoryItem,
  getInventory,
  addCoins,
  addRadiantCrystals,
  addInventoryItem,
  addXp
} from '../../systems/economy/economyStore.js';
import { pokemonStore, getStaticData } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';

const activeRaids = new Map();

const LEGENDARY_BOSSES = [
  { name: 'Mewtwo', hp: 12000 },
  { name: 'Rayquaza', hp: 14000 },
  { name: 'Dialga', hp: 13000 },
  { name: 'Palkia', hp: 13000 },
  { name: 'Giratina', hp: 15000 },
  { name: 'Groudon', hp: 14000 },
  { name: 'Kyogre', hp: 14000 },
  { name: 'Zekrom', hp: 13500 },
  { name: 'Reshiram', hp: 13500 },
  { name: 'Lugia', hp: 12500 }
];

function pickBoss() {
  const base = LEGENDARY_BOSSES[Math.floor(Math.random() * LEGENDARY_BOSSES.length)];
  const staticData = getStaticData(base.name);
  return {
    name: staticData?.name || base.name,
    hp: base.hp,
    maxHp: base.hp,
    cardImage: staticData?.cardImage || null,
    types: staticData?.types || []
  };
}

async function resolveOwnedPokemon(userKey, pokemonName) {
  const details = await pokemonStore.getPokemonDetails(userKey, pokemonName);
  if (!details) return null;
  return {
    name: details.name,
    level: details.bestLevel || 1,
    types: details.types || []
  };
}

function calcDamage(level) {
  // Level 1 ~ 400–900, Level 100 ~ 1800–3200
  const base = 300 + level * 15;
  const variance = Math.floor(Math.random() * (400 + level * 8));
  return base + variance;
}

async function distributeRewards(raid) {
  const totalDmg = raid.players.reduce((s, p) => s + (p.dmg || 0), 0) || 1;
  const results = [];

  for (const p of raid.players) {
    const share = (p.dmg || 0) / totalDmg;
    const coins = Math.round(2500 + share * 12000);
    const crystals = Math.round(5 + share * 40);
    const xp = Math.round(80 + share * 220);

    try {
      await addCoins({ number: p.userKey, lid: p.userKey }, coins);
    } catch {
      try { await addCoins(p.userKey, coins); } catch {}
    }
    try {
      await addRadiantCrystals(p.userKey, crystals);
    } catch {}
    try {
      await addXp({ number: p.userKey, lid: p.userKey }, xp, { season: true });
    } catch {}

    // Chance at items by contribution rank later; flat chance here
    const loot = [];
    if (Math.random() < 0.35 + share * 0.4) {
      await addInventoryItem(p.userKey, 'Level Orb', 1);
      loot.push('Level Orb ×1');
    }
    if (Math.random() < 0.15 + share * 0.25) {
      await addInventoryItem(p.userKey, 'Raid Pass', 1);
      loot.push('Raid Pass ×1');
    }
    if (share >= 0.25 && Math.random() < 0.2) {
      await addInventoryItem(p.userKey, 'Enchanted Stardust', 1);
      loot.push('Enchanted Stardust ×1');
    }

    results.push({
      name: p.name,
      pokemon: p.pokemon,
      dmg: p.dmg,
      coins,
      crystals,
      xp,
      loot
    });
  }

  return results;
}

export default {
  name: 'raid',
  aliases: ['pokeraid', 'boss'],
  category: 'games',
  description: 'Co-op raid boss. Usage: .raid start | .raid enter <pokemon> | .raid status',
  usage: '[start|enter <pokemon>|status|help]',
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
        `\`${ctx.prefix}raid start\` — start a legendary raid (admin/owner)`,
        `\`${ctx.prefix}raid enter <pokemon>\` — join with an owned Pokémon (1 Raid Pass)`,
        `\`${ctx.prefix}raid\` / \`status\` — boss HP & participants`,
        '',
        '🏆 Defeat the boss → coins, crystals, XP, and item loot by damage share.'
      ]));
    }

    if (sub === 'start') {
      if (!(ctx.access?.isCreator || ctx.access?.isAdmin || ctx.access?.isOwner)) {
        return message.reply(box('Denied', ['❌ Only admins/owners can start a raid.']));
      }
      if (activeRaids.has(groupId)) {
        return message.reply(box('Raid Active', [
          '❌ A raid is already running here.',
          `Use \`${ctx.prefix}raid status\``
        ]));
      }

      // Ensure static data is available for boss names
      try {
        await pokemonStore.countMessage?.('__raid_warmup__');
      } catch {}

      const boss = pickBoss();
      activeRaids.set(groupId, {
        boss: boss.name,
        hp: boss.hp,
        maxHp: boss.maxHp,
        cardImage: boss.cardImage,
        types: boss.types,
        players: [],
        startedAt: Date.now()
      });

      const text =
        `🐉 *RAID BOSS APPEARED!*\n\n` +
        `🏷️ *${boss.name}*\n` +
        `❤️ HP: *${boss.hp.toLocaleString()}*\n` +
        `🔖 Type: ${(boss.types || []).join(' / ') || '???'}\n\n` +
        `Join with an owned Pokémon:\n` +
        `\`${ctx.prefix}raid enter <pokemon>\`\n` +
        `_Costs 1 Raid Pass per entry._`;

      if (boss.cardImage) {
        try {
          await sock.sendMessage(groupId, { image: { url: boss.cardImage }, caption: text });
          return;
        } catch {}
      }
      return message.reply(text);
    }

    if (sub === 'enter') {
      const raid = activeRaids.get(groupId);
      if (!raid) {
        return message.reply(box('No Raid', [
          '❌ No active raid in this group.',
          `Admins: \`${ctx.prefix}raid start\``
        ]));
      }

      const pokeName = args.slice(1).join(' ').trim();
      if (!pokeName) {
        return message.reply(usage(this, ctx.prefix, 'Specify your Pokémon. Example: .raid enter Charizard'));
      }

      if (raid.players.some((p) => p.userKey === userKey)) {
        return message.reply(box('Already In', ['✅ You already joined this raid.']));
      }

      const owned = await resolveOwnedPokemon(userKey, pokeName);
      if (!owned) {
        return message.reply(box('Not Owned', [
          `❌ You don't have *${pokeName}* in your Pokédex.`,
          `Catch one first or check \`${ctx.prefix}pokemon list\``
        ]));
      }

      const inv = await getInventory(userKey);
      const pass = (inv.items || []).find(
        (i) => i.itemName.toLowerCase() === 'raid pass' && i.quantity > 0
      );
      if (!pass) {
        return message.reply(box('No Pass', [
          '❌ Need a *Raid Pass*.',
          `Buy: \`${ctx.prefix}shop buy raid pass\``,
          'Or claim monthly rewards.'
        ]));
      }

      const removed = await removeInventoryItem(userKey, 'Raid Pass', 1);
      if (!removed) {
        return message.reply(box('No Pass', ['❌ Failed to consume Raid Pass.']));
      }

      const dmg = calcDamage(owned.level);
      raid.players.push({
        userKey,
        name,
        pokemon: owned.name,
        level: owned.level,
        dmg
      });
      raid.hp = Math.max(0, raid.hp - dmg);

      if (raid.hp > 0) {
        return message.reply(box('RAID JOIN', [
          `🎟️ *${name}* entered with *${owned.name}* (Lv.${owned.level})`,
          `💥 Damage: *${dmg.toLocaleString()}*`,
          `❤️ Boss HP: *${raid.hp.toLocaleString()}/${raid.maxHp.toLocaleString()}*`,
          `👥 Players: *${raid.players.length}*`
        ]));
      }

      // Boss defeated
      const rewards = await distributeRewards(raid);
      activeRaids.delete(groupId);

      const lines = [
        `🏆 *${raid.boss} DEFEATED!*`,
        `👥 Contributors: *${rewards.length}*`,
        ''
      ];
      rewards
        .slice()
        .sort((a, b) => b.dmg - a.dmg)
        .forEach((r, i) => {
          const lootStr = r.loot.length ? ` | ${r.loot.join(', ')}` : '';
          lines.push(
            `${i + 1}. *${r.name}* — ${r.pokemon}\n` +
            `   💥 ${r.dmg.toLocaleString()} dmg · 💰 ${r.coins.toLocaleString()} · 💎 ${r.crystals} · 📈 +${r.xp} XP${lootStr}`
          );
        });

      return message.reply(box('RAID CLEAR', lines));
    }

    // status (default)
    const raid = activeRaids.get(groupId);
    if (!raid) {
      return message.reply(box('RAID STATUS', [
        '📭 No active raid.',
        `Start: \`${ctx.prefix}raid start\` (admin)`,
        `Help: \`${ctx.prefix}raid help\``
      ]));
    }

    const pct = Math.round((raid.hp / raid.maxHp) * 100);
    const lines = [
      `🐉 Boss: *${raid.boss}*`,
      `❤️ HP: *${raid.hp.toLocaleString()}/${raid.maxHp.toLocaleString()}* (${pct}%)`,
      `👥 Players: *${raid.players.length}*`,
      ''
    ];
    raid.players
      .slice()
      .sort((a, b) => b.dmg - a.dmg)
      .forEach((p, i) => {
        lines.push(`${i + 1}. ${p.name} — ${p.pokemon} Lv.${p.level || '?'} (${p.dmg.toLocaleString()} dmg)`);
      });
    if (!raid.players.length) {
      lines.push(`_Join: \`${ctx.prefix}raid enter <pokemon>\`_`);
    }

    await message.reply(box('RAID STATUS', lines));
  }
};
