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
import { translatorFor } from '../../systems/pokemon/i18n.js';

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

async function distributeRewards(raid, t) {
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
      loot.push(`${t('pokemon.wish.item.level_orb')} ×1`);
    }
    if (Math.random() < 0.15 + share * 0.25) {
      await addInventoryItem(p.userKey, 'Raid Pass', 1);
      loot.push(`${t('pokemon.wish.item.raid_pass')} ×1`);
    }
    if (share >= 0.25 && Math.random() < 0.2) {
      await addInventoryItem(p.userKey, 'Enchanted Stardust', 1);
      loot.push(`${t('pokemon.wish.item.stardust')} ×1`);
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
    const t = translatorFor(message);
    const groupId = message.chat;
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const name = message.pushName || 'Trainer';
    const sub = (args[0] || 'status').toLowerCase();

    if (sub === 'help') {
      return message.reply(box(t('pokemon.raid.help.title'), [
        t('pokemon.raid.help.start', { prefix: ctx.prefix }),
        t('pokemon.raid.help.enter', { prefix: ctx.prefix }),
        t('pokemon.raid.help.status', { prefix: ctx.prefix }),
        '', t('pokemon.raid.help.reward')
      ]));
    }

    if (sub === 'start') {
      if (!(ctx.access?.isCreator || ctx.access?.isAdmin || ctx.access?.isOwner)) {
        return message.reply(box(t('pokemon.raid.denied.title'), [t('pokemon.raid.denied')]));
      }
      if (activeRaids.has(groupId)) {
        return message.reply(box(t('pokemon.raid.active.title'), [t('pokemon.raid.active', { prefix: ctx.prefix })]));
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

      const text = t('pokemon.raid.appeared', {
        name: boss.name, hp: boss.hp.toLocaleString(),
        types: (boss.types || []).map((type) => t(`pokemon.type.${String(type).toLowerCase()}`)).join(' / ') || '???',
        prefix: ctx.prefix
      });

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
        return message.reply(box(t('pokemon.raid.no_active.title'), [t('pokemon.raid.no_active', { prefix: ctx.prefix })]));
      }

      const pokeName = args.slice(1).join(' ').trim();
      if (!pokeName) {
        return message.reply(usage(this, ctx.prefix, t('pokemon.raid.enter.usage', { prefix: ctx.prefix })));
      }

      if (raid.players.some((p) => p.userKey === userKey)) {
        return message.reply(box(t('pokemon.raid.already.title'), [t('pokemon.raid.already')]));
      }

      const owned = await resolveOwnedPokemon(userKey, pokeName);
      if (!owned) {
        return message.reply(box(t('pokemon.raid.not_owned.title'), [t('pokemon.raid.not_owned', { name: pokeName, prefix: ctx.prefix })]));
      }

      const inv = await getInventory(userKey);
      const pass = (inv.items || []).find(
        (i) => i.itemName.toLowerCase() === 'raid pass' && i.quantity > 0
      );
      if (!pass) {
        return message.reply(box(t('pokemon.raid.no_pass.title'), [t('pokemon.raid.no_pass', { prefix: ctx.prefix })]));
      }

      const removed = await removeInventoryItem(userKey, 'Raid Pass', 1);
      if (!removed) {
        return message.reply(box(t('pokemon.raid.no_pass.title'), [t('pokemon.raid.no_pass.failed')]));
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
        return message.reply(box(t('pokemon.raid.join.title'), [t('pokemon.raid.join', {
          trainer: name, pokemon: owned.name, level: owned.level, damage: dmg.toLocaleString(),
          hp: raid.hp.toLocaleString(), max: raid.maxHp.toLocaleString(), players: raid.players.length
        })]));
      }

      // Boss defeated
      const rewards = await distributeRewards(raid, t);
      activeRaids.delete(groupId);

      const lines = [t('pokemon.raid.defeated', { name: raid.boss, count: rewards.length }), ''];
      rewards
        .slice()
        .sort((a, b) => b.dmg - a.dmg)
        .forEach((r, i) => {
          const lootStr = r.loot.length ? ` | ${r.loot.join(', ')}` : '';
          lines.push(t('pokemon.raid.reward_row', {
            rank: i + 1, trainer: r.name, pokemon: r.pokemon, damage: r.dmg.toLocaleString(),
            coins: r.coins.toLocaleString(), crystals: r.crystals, xp: r.xp, loot: lootStr
          }));
        });

      return message.reply(box(t('pokemon.raid.clear.title'), lines));
    }

    // status (default)
    const raid = activeRaids.get(groupId);
    if (!raid) {
      return message.reply(box(t('pokemon.raid.status.title'), [t('pokemon.raid.status.none', { prefix: ctx.prefix })]));
    }

    const pct = Math.round((raid.hp / raid.maxHp) * 100);
    const lines = [
      t('pokemon.raid.status.boss', { name: raid.boss }),
      t('pokemon.raid.status.hp', { hp: raid.hp.toLocaleString(), max: raid.maxHp.toLocaleString(), percent: pct }),
      t('pokemon.raid.status.players', { count: raid.players.length }),
      ''
    ];
    raid.players
      .slice()
      .sort((a, b) => b.dmg - a.dmg)
      .forEach((p, i) => {
        lines.push(t('pokemon.raid.status.row', { rank: i + 1, trainer: p.name, pokemon: p.pokemon, level: p.level || '?', damage: p.dmg.toLocaleString() }));
      });
    if (!raid.players.length) {
      lines.push(t('pokemon.raid.status.join', { prefix: ctx.prefix }));
    }

    await message.reply(box(t('pokemon.raid.status.title'), lines));
  }
};
