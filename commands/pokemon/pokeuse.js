/**
 * Use inventory items on Pokémon / self
 */
import { personKey, senderOf } from '../../utils/targets.js';
import {
  getMarketCatalog,
  getOmegaMarketCatalog,
  removeInventoryItem,
  checkSummonCooldown,
  recordSummonUsage,
  ensureAccount
} from '../../systems/economy/economyStore.js';
import {
  useLevelOrb,
  applyRareCandy,
  useEnchantedStardust,
  summonPokemon,
  getSummonedSpawn
} from '../../systems/pokemon/progression.js';
import { getStaticData } from '../../systems/pokemon/pokemonStore.js';
import { box, usage } from '../../utils/formatter.js';
import config from '../../config/config.js';
import { getPokemonLocale, pokemonItemName, translatorFor } from '../../systems/pokemon/i18n.js';

function matchItem(argStr, locale) {
  const lower = argStr.toLowerCase().trim();
  const catalog = { ...getMarketCatalog(), ...getOmegaMarketCatalog() };
  let best = null;
  let bestLen = 0;
  let target = '';

  for (const [id, details] of Object.entries(catalog)) {
    const candidates = [id, details.displayName, pokemonItemName(id, locale), pokemonItemName(id, 'ar'), pokemonItemName(id, 'en'), ...(details.aliases || [])].map((c) => String(c).toLowerCase());
    for (const cand of candidates) {
      if (lower === cand && cand.length > bestLen) {
        bestLen = cand.length;
        best = { id, ...details };
        target = '';
      } else if (lower.startsWith(cand + ' ') && cand.length > bestLen) {
        bestLen = cand.length;
        best = { id, ...details };
        target = argStr.slice(cand.length).trim();
      }
    }
  }
  return { item: best, target };
}

export default {
  name: 'pokeuse',
  aliases: ['useitem', 'baguse', 'itemuse'],
  category: 'games',
  description: 'Use items. Usage: .pokeuse <item> [target]',
  usage: '<item> [pokemon|@user]',
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const userKey = personKey(who);
    const name = message.pushName || 'Trainer';
    const argStr = args.join(' ').trim();

    if (!argStr) {
      return message.reply(box(t('pokemon.use.title'), [t('pokemon.use.help', { prefix: ctx.prefix })]));
    }

    const locale = getPokemonLocale(message);
    const { item, target } = matchItem(argStr, locale);
    if (!item) {
      return message.reply(box(t('pokemon.use.unknown.title'), [t('pokemon.use.unknown.body', { prefix: ctx.prefix })]));
    }

    const selfItems = ['literally karen', 'dirty diaper'];
    if (!target && !selfItems.includes(item.id)) {
      return message.reply(usage(this, ctx.prefix, t('pokemon.use.target', { item: pokemonItemName(item.id, locale) })));
    }

    // —— Rare Candy ——
    if (item.id === 'rare candy') {
      const result = await applyRareCandy(userKey, target);
      if (result.success) {
        return message.reply(box(t('pokemon.use.rare.title'), [t('pokemon.use.rare.success', { name: result.pokemonName, old: result.oldLevel, new: result.newLevel, cap: result.cap })]));
      }
      const msgs = {
        no_candy: t('pokemon.use.rare.none', { prefix: ctx.prefix }),
        no_pokemon: t('pokemon.use.rare.not_owned', { name: target }),
        max_level: t('pokemon.use.rare.max', { name: target, cap: result.cap })
      };
      return message.reply(box(t('pokemon.use.rare.title'), [msgs[result.reason] || t('pokemon.use.failed')]));
    }

    // —— Level Orb ——
    if (item.id === 'level orb') {
      const result = await useLevelOrb(userKey, target);
      if (result.success) {
        return message.reply(box(t('pokemon.use.orb.title'), [t('pokemon.use.orb.success', { name: result.pokemonName, old: result.oldLevel, new: result.newLevel, badge: result.badge || '', levels: result.levelsGained })]));
      }
      const msgs = {
        no_orbs: t('pokemon.use.orb.none', { prefix: ctx.prefix }),
        no_pokemon: t('pokemon.use.orb.not_owned', { name: target }),
        max_level: t('pokemon.use.orb.max', { cap: result.cap }),
        failed: t('pokemon.use.orb.failed', { name: result.pokemonName, level: result.level })
      };
      return message.reply(box(t('pokemon.use.orb.title'), [msgs[result.reason] || t('pokemon.use.failed')]));
    }

    // —— Enchanted Stardust ——
    if (item.id === 'enchanted stardust') {
      const result = await useEnchantedStardust(userKey, target);
      if (result.success) {
        return message.reply(box(t('pokemon.use.stardust.title'), [t('pokemon.use.stardust.success', { name: result.pokemonName, old: result.oldLevel, new: result.newLevel, levels: result.levelsGained })]));
      }
      const msgs = {
        prestige_required: t('pokemon.use.stardust.prestige'),
        no_stardust: t('pokemon.use.stardust.none'),
        no_pokemon: t('pokemon.use.stardust.not_owned', { name: target }),
        too_close_to_cap: t('pokemon.use.stardust.cap', { level: result.level, cap: result.cap })
      };
      return message.reply(box(t('pokemon.use.stardust.title'), [msgs[result.reason] || t('pokemon.use.failed')]));
    }

    // —— Summoning Candle ——
    if (item.id === 'summoning candle') {
      if (getSummonedSpawn(message.chat)) {
        return message.reply(box(t('pokemon.use.summon.title'), [t('pokemon.use.summon.active')]));
      }
      const cd = await checkSummonCooldown(userKey);
      if (!cd.allowed) {
        return message.reply(box(t('pokemon.use.summon.title'), [t('pokemon.use.summon.cooldown', { hours: cd.hours, minutes: cd.minutes })]));
      }
      if (!getStaticData(target)) {
        return message.reply(box(t('pokemon.use.summon.title'), [t('pokemon.use.summon.invalid', { name: target })]));
      }
      const removed = await removeInventoryItem(userKey, 'Summoning Candle', 1);
      if (!removed) {
        return message.reply(box(t('pokemon.use.summon.title'), [t('pokemon.use.summon.no_candle')]));
      }
      const summon = summonPokemon(message.chat, userKey, target);
      if (!summon) {
        await addInventoryItemSafe(userKey, 'Summoning Candle', 1);
        return message.reply(box(t('pokemon.use.summon.title'), [t('pokemon.use.summon.failed')]));
      }
      await recordSummonUsage(userKey);

      const text = t('pokemon.use.summon.success', { trainer: name, name: summon.name, level: summon.level, prefix: ctx.prefix || config.bot.prefix });

      if (summon.cardImage) {
        try {
          await sock.sendMessage(message.chat, { image: { url: summon.cardImage }, caption: text });
          return;
        } catch {}
      }
      return message.reply(text);
    }

    // —— Self buffs (simplified) ——
    if (item.id === 'dirty diaper') {
      const removed = await removeInventoryItem(userKey, 'Dirty Diaper', 1);
      if (!removed) return message.reply(box(t('pokemon.use.no_item_title'), [t('pokemon.use.no_item', { item: pokemonItemName(item.id, locale) })]));
      const w = ensureAccount(who);
      w.diaperModeSpawns = (w.diaperModeSpawns || 0) + 20;
      return message.reply(box(t('pokemon.use.diaper.title'), [t('pokemon.use.diaper.success', { count: w.diaperModeSpawns, prefix: ctx.prefix })]));
    }

    if (item.id === 'literally karen') {
      const removed = await removeInventoryItem(userKey, 'Literally Karen', 1);
      if (!removed) return message.reply(box(t('pokemon.use.no_item_title'), [t('pokemon.use.no_item', { item: pokemonItemName(item.id, locale) })]));
      const w = ensureAccount(who);
      w.karenExpiry = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      w.cdBypass = true;
      return message.reply(box(t('pokemon.use.karen.title'), [t('pokemon.use.karen.success')]));
    }

    return message.reply(box(t('pokemon.use.unsupported_title'), [t('pokemon.use.unsupported', { item: pokemonItemName(item.id, locale) })]));
  }
};

async function addInventoryItemSafe(userKey, name, qty) {
  try {
    const { addInventoryItem } = await import('../../systems/economy/economyStore.js');
    await addInventoryItem(userKey, name, qty);
  } catch {}
}
