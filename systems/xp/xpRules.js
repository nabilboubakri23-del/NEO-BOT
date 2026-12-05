/**
 * Season XP rules. Pure data and pure functions: no storage, no clock.
 *
 * Two numbers per person and season (both back to 0 every week):
 *   earned  XP from real activity (commands, chat, games). Only this moves the
 *           usage tier and the XP rank (Premium / VIP). Nobody can buy, receive,
 *           steal or be given "earned": a rank can only be earned.
 *   wallet  spendable XP: grows with earned, plus/minus steals, transfers, trades
 *           and the shop. It never changes a tier or a rank.
 */

export const SEASON = Object.freeze({
    days: 7,
    // Weekly reset: Monday 00:00 in this time zone.
    timeZone: 'Africa/Casablanca',
    historyKept: 8
});

/** XP for one successful command, by category (owner tools and XP commands give nothing). */
export const CATEGORY_XP = Object.freeze({
    games: 12,
    ai: 8,
    download: 8,
    media: 6,
    sticker: 6,
    knowledge: 5,
    tools: 4,
    group: 4,
    economy: 3,
    automation: 3,
    system: 1,
    owner: 0
});
export const DEFAULT_COMMAND_XP = 3;

/** Per-command values that win over the category (by canonical command name). */
export const COMMAND_XP = Object.freeze({
    help: 1, menu: 1, ping: 1, rank: 0, xp: 0, rob: 0, profile: 0, leaderboard: 0,
    daily: 0, give: 0, owner: 0, perm: 0,
    impostor: 0, // every vote and clue is a command: the game pays its own rewards at the end
    bomb: 0 // the game pays its own prizes at the end
});

export const EARN = Object.freeze({
    repeatWindowMs: 45_000, // same command again within this window: 0 XP
    fullUsesPerCommand: 15, // per day, per command: full XP for the first 15 uses
    halfUsesPerCommand: 40, // then half XP until 40 uses, then nothing
    privateFactor: 0.5, // private chat with the bot counts half (easy to farm alone)
    dailyCommandCap: 600,
    message: Object.freeze({ min: 4, max: 9, cooldownMs: 60_000, minLength: 4, dailyCap: 200 }),
    dailyGameCap: 600,
    boostFactor: 1.5 // shop boost; daily caps still apply
});

/** Usage tiers: 15 leagues × 4 divisions + 4 crowns = 64 tiers. Separate from permission ranks. */
const LEAGUES = [
    ['🪵', 'Wood'], ['🪨', 'Stone'], ['🥉', 'Bronze'], ['⛓️', 'Iron'], ['🥈', 'Silver'],
    ['🥇', 'Gold'], ['💠', 'Platinum'], ['💚', 'Emerald'], ['🔷', 'Sapphire'], ['❤️‍🔥', 'Ruby'],
    ['💎', 'Diamond'], ['🎖️', 'Master'], ['⚜️', 'Grandmaster'], ['🏆', 'Champion'], ['🌟', 'Legend']
];
const CROWNS = [['🌀', 'Mythic'], ['♾️', 'Immortal'], ['🌌', 'Celestial'], ['👁️', 'Divine']];
const ROMAN = ['I', 'II', 'III', 'IV'];

const threshold = (i) => (i === 0 ? 0 : Math.round((6 * i ** 1.85) / 10) * 10);

export const TIERS = Object.freeze(
    [
        ...LEAGUES.flatMap(([emoji, name]) => ROMAN.map((r) => ({ emoji, name: `${name} ${r}` }))),
        ...CROWNS.map(([emoji, name]) => ({ emoji, name }))
    ].map((t, index) => Object.freeze({ index, ...t, min: threshold(index) }))
);

/** Tier for an earned XP value. */
export const tierFor = (earned) => {
    let tier = TIERS[0];
    for (const t of TIERS) if (earned >= t.min) tier = t;
    return tier;
};

/** { tier, next, into, needed, percent } */
export const tierProgress = (earned) => {
    const tier = tierFor(earned);
    const next = TIERS[tier.index + 1] || null;
    if (!next) return { tier, next: null, into: 0, needed: 0, percent: 100 };
    const into = earned - tier.min;
    const needed = next.min - tier.min;
    return { tier, next, into, needed, percent: Math.floor((into / needed) * 100) };
};

/** XP ranks: earned XP in a season promotes up to VIP, never higher. */
export const XP_RANKS = Object.freeze([
    Object.freeze({ rank: 'vip', earned: 6000 }),
    Object.freeze({ rank: 'premium', earned: 2000 })
]);
export const MAX_XP_RANK = 'vip';

export const xpRankFor = (earned) => XP_RANKS.find((r) => earned >= r.earned)?.rank || null;

/** Ranks above VIP start every season with a big wallet; creators have infinite XP. */
export const STAFF_WALLET = Object.freeze({ moderator: 20_000, owner: 100_000 });

/** Stealing (groups only). */
export const STEAL = Object.freeze({
    minEarned: 300, // both sides, this season
    minThiefWallet: 100,
    minTargetWallet: 100,
    cooldownMs: 90 * 60_000,
    perDay: 4,
    victimProtectMs: 4 * 3_600_000, // after being robbed successfully
    targetActiveMs: 3 * 86_400_000, // the target used the bot recently
    chance: 0.35,
    lockpickBonus: 0.15,
    minPercent: 8,
    maxPercent: 15,
    maxAmount: 250,
    minAmount: 10,
    finePercent: 50 // failed steal: the thief pays this % of the attempted amount to the target
});

/** Sending XP to someone (wallet only). */
export const SEND = Object.freeze({ minEarned: 300, min: 10, max: 500, taxPercent: 10, dailySent: 1000, dailyReceived: 1500 });

/** XP ⇄ coins market. Sell low, buy high: no loop makes XP or coins out of nothing. */
export const MARKET = Object.freeze({ sellRate: 3, buyRate: 5, dailySell: 1000, dailyBuy: 300, min: 10 });

/** XP for coins offer between two people. */
export const OFFER = Object.freeze({ ttlMs: 120_000, taxPercent: 5, maxCoins: 100_000 });

export const SHOP = Object.freeze({
    shield: Object.freeze({ price: 250, label: '🛡️ Shield', info: 'nobody can rob you for 6 hours', durationMs: 6 * 3_600_000 }),
    boost: Object.freeze({ price: 300, label: '⚡ Boost', info: 'x1.5 command XP for 1 hour (caps still apply)', durationMs: 3_600_000 }),
    lockpick: Object.freeze({ price: 150, label: '🗝️ Lockpick', info: '+15% chance on your next steal (max 3 held)', max: 3 })
});

/** Base XP of a command before the daily rules. */
export const baseCommandXp = (command) => {
    const name = String(command?.name || '').toLowerCase();
    if (Object.hasOwn(COMMAND_XP, name)) return COMMAND_XP[name];
    if (command?.xp !== undefined && Number.isFinite(command.xp)) return Math.max(0, Math.min(20, Math.round(command.xp)));
    const cat = String(command?.category || '').toLowerCase();
    return Object.hasOwn(CATEGORY_XP, cat) ? CATEGORY_XP[cat] : DEFAULT_COMMAND_XP;
};

/** Multiplier for the nth use (1-based) of a command today. */
export const repeatFactor = (useToday) => (useToday <= EARN.fullUsesPerCommand ? 1 : useToday <= EARN.halfUsesPerCommand ? 0.5 : 0);

/** A whole number from 1 to max, or null. */
export const wholeAmount = (value, max = Number.MAX_SAFE_INTEGER) => {
    const text = String(value ?? '').trim();
    if (!/^\d{1,9}$/.test(text)) return null;
    const n = Number(text);
    return n >= 1 && n <= max ? n : null;
};
