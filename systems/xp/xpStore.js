import crypto from 'node:crypto';
import docStore from '../database/docStore.js';
import { UserError } from '../../utils/errors.js';
import { findPerson, personKey, samePerson } from '../../utils/targets.js';
import { dayKey, seasonBounds } from './season.js';
import {
    baseCommandXp, EARN, MAX_XP_RANK, OFFER, MARKET, repeatFactor, SEASON, SEND, SHOP, STEAL, tierFor, xpRankFor
} from './xpRules.js';

/**
 * Season XP: the only place that changes XP. Every function is synchronous, so each
 * check-then-change runs as one step (no two messages can interleave inside it).
 *
 * Document "xp":
 * {
 *   season:    { number, startedAt, endsAt },
 *   suspended: <season number> | null   (".rank wipe": XP ranks off until the next season)
 *   accounts:  { "<personKey>": account },
 *   history:   [{ number, endedAt, top: [{ number, lid, name, earned, tier }] }]
 * }
 * account = { number, lid, name, season, earned, wallet, allTime, best, last, day, today,
 *             lastCmd, lastMsg, lastActive, steal, items, log }
 */

const NAME = 'xp';
const LOG_KEPT = 20;
const RANK_ORDER = [null, 'premium', 'vip'];
let doc = null;
const offers = new Map(); // buyerKey → offer (in memory: they expire in 2 minutes anyway)

const higher = (a, b) => (RANK_ORDER.indexOf(a) >= RANK_ORDER.indexOf(b) ? a : b);
const fail = (reason) => { throw new UserError(reason); };
const touch = () => docStore.touch(NAME);
const hash = (text) => crypto.createHash('sha1').update(String(text).trim().toLowerCase()).digest('hex').slice(0, 12);

export const loadXp = async (now = Date.now()) => {
    doc = await docStore.open(NAME, () => ({ season: null, suspended: null, accounts: {}, history: [] }));
    doc.accounts ||= {};
    doc.history ||= [];
    if (!doc.season) {
        doc.season = { number: 1, ...seasonBounds(now) };
        touch();
    }
    rollover(now);
    return doc;
};

const ensure = () => doc || fail('XP is not ready yet.');

const blankToday = (day) => ({ day, cmd: 0, msg: 0, game: 0, sent: 0, received: 0, sold: 0, bought: 0, steals: 0, uses: {} });

const blank = (who) => ({
    number: who.number || '', lid: who.lid || '', name: '',
    season: doc.season.number, earned: 0, wallet: 0, allTime: 0, best: { earned: 0, season: 0 }, last: null,
    today: blankToday(''), lastCmd: { name: '', at: 0 }, lastMsg: { at: 0, hash: '' }, lastActive: 0,
    steal: { lastAt: 0, robbedAt: 0 }, items: { shieldUntil: 0, boostUntil: 0, lockpick: 0 }, log: []
});

/** Archives the finished season and starts the next one when its end has passed. */
export const rollover = (now = Date.now()) => {
    ensure();
    if (now < doc.season.endsAt) return false;
    const ended = doc.season;
    const top = Object.values(doc.accounts)
        .filter((a) => a.season === ended.number && a.earned > 0)
        .sort((a, b) => b.earned - a.earned)
        .slice(0, 10)
        .map((a) => ({ number: a.number, lid: a.lid, name: a.name, earned: a.earned, tier: tierFor(a.earned).name }));
    doc.history.push({ number: ended.number, endedAt: ended.endsAt, top });
    doc.history = doc.history.slice(-SEASON.historyKept);
    doc.season = { number: ended.number + 1, ...seasonBounds(now) };
    doc.suspended = null;
    offers.clear();
    for (const [key, a] of Object.entries(doc.accounts)) {
        if (a.season !== ended.number) {
            // Inactive for a whole season: drop empty accounts, keep the all-time stats of others.
            if (!a.allTime) delete doc.accounts[key];
            else { a.last = null; a.season = doc.season.number; a.earned = 0; a.wallet = 0; }
            continue;
        }
        // The XP rank reached last season is kept for the coming week, then must be earned again.
        a.last = { season: ended.number, earned: a.earned, rank: xpRankFor(a.earned), tier: tierFor(a.earned).name };
        a.season = doc.season.number;
        a.earned = 0;
        a.wallet = 0;
        a.items = { shieldUntil: 0, boostUntil: 0, lockpick: 0 };
        a.steal = { lastAt: 0, robbedAt: 0 };
        a.log = [];
    }
    touch();
    return true;
};

/** The account of a person in the current season, or null. */
export const getXpAccount = (who, now = Date.now()) => {
    if (!doc) return null;
    rollover(now);
    return findPerson(doc.accounts, who)?.record || null;
};

const account = (who, { name = '', now = Date.now() } = {}) => {
    ensure();
    rollover(now);
    const key = personKey(who);
    if (!key) fail('Unknown person.');
    let a = findPerson(doc.accounts, who)?.record;
    if (!a) doc.accounts[key] = a = blank(who);
    if (who.number && !a.number) a.number = who.number;
    if (who.lid && !a.lid) a.lid = who.lid;
    if (name) a.name = String(name).slice(0, 40);
    const day = dayKey(now);
    if (a.today?.day !== day) a.today = blankToday(day);
    return a;
};

const record = (a, type, amount, note = '', now = Date.now()) => {
    a.log.push({ at: now, type, amount, note: String(note).slice(0, 60) });
    if (a.log.length > LOG_KEPT) a.log.splice(0, a.log.length - LOG_KEPT);
};

/** Adds earned XP (and the same to the wallet). Returns { gained, tierUp, rankUp }. */
const earn = (a, amount, type, note, now) => {
    const gained = Math.max(0, Math.floor(amount));
    if (!gained) return { gained: 0, tierUp: null, rankUp: null };
    const tierBefore = tierFor(a.earned);
    const rankBefore = xpRankFor(a.earned);
    a.earned += gained;
    a.wallet += gained;
    a.allTime += gained;
    if (a.earned > a.best.earned) a.best = { earned: a.earned, season: doc.season.number };
    record(a, type, gained, note, now);
    touch();
    const tier = tierFor(a.earned);
    const rank = xpRankFor(a.earned);
    return { gained, tierUp: tier.index > tierBefore.index ? tier : null, rankUp: rank !== rankBefore ? rank : null };
};

const NONE = Object.freeze({ gained: 0, tierUp: null, rankUp: null });

/** XP for a command that finished without an error. */
export const awardCommand = (who, command, { isGroup = true, name = '', now = Date.now() } = {}) => {
    const base = baseCommandXp(command);
    if (!doc || !base || !personKey(who)) return NONE;
    const a = account(who, { name, now });
    a.lastActive = now;
    const cmd = String(command.name).toLowerCase();
    const repeated = a.lastCmd.name === cmd && now - a.lastCmd.at < EARN.repeatWindowMs;
    a.lastCmd = { name: cmd, at: now };
    a.today.uses[cmd] = (a.today.uses[cmd] || 0) + 1;
    touch();
    if (repeated) return NONE;
    let amount = base * repeatFactor(a.today.uses[cmd]) * (isGroup ? 1 : EARN.privateFactor);
    if (a.items.boostUntil > now) amount *= EARN.boostFactor;
    amount = Math.min(Math.floor(amount), EARN.dailyCommandCap - a.today.cmd);
    if (amount <= 0) return NONE;
    a.today.cmd += amount;
    return earn(a, amount, 'command', cmd, now);
};

/** XP for a chat message: random, once a minute, no repeats, daily cap. */
export const awardMessage = (who, text, { isGroup = true, name = '', now = Date.now(), random = Math.random } = {}) => {
    const rule = EARN.message;
    const clean = String(text || '').trim();
    if (!doc || !personKey(who) || clean.length < rule.minLength) return NONE;
    const a = account(who, { name, now });
    a.lastActive = now;
    const h = hash(clean);
    if (now - a.lastMsg.at < rule.cooldownMs || h === a.lastMsg.hash) return NONE;
    a.lastMsg = { at: now, hash: h };
    let amount = rule.min + Math.floor(random() * (rule.max - rule.min + 1));
    if (!isGroup) amount = Math.floor(amount * EARN.privateFactor);
    amount = Math.min(amount, rule.dailyCap - a.today.msg);
    if (amount <= 0) { touch(); return NONE; }
    a.today.msg += amount;
    return earn(a, amount, 'chat', '', now);
};

/** XP from games (wins, correct answers), with its own daily cap. */
export const awardGame = (who, xp, { name = '', now = Date.now(), note = 'game' } = {}) => {
    if (!doc || !personKey(who) || !(xp > 0)) return NONE;
    const a = account(who, { name, now });
    a.lastActive = now;
    const amount = Math.min(Math.floor(xp), EARN.dailyGameCap - a.today.game);
    if (amount <= 0) return NONE;
    a.today.game += amount;
    return earn(a, amount, 'game', note, now);
};

/** Wallet-only bonus (daily/weekly rewards): spendable, never counts for tiers or ranks. */
export const addWalletBonus = (who, xp, { now = Date.now(), note = 'bonus' } = {}) => {
    if (!doc || !personKey(who) || !(xp > 0)) return 0;
    const a = account(who, { now });
    a.wallet += Math.floor(xp);
    record(a, 'bonus', Math.floor(xp), note, now);
    touch();
    return a.wallet;
};

/** XP rank earned by a person: this season's, or last season's for one more week. Max VIP. */
export const earnedRank = (who, now = Date.now()) => {
    const a = getXpAccount(who, now);
    if (!a || doc.suspended === doc.season.number) return null;
    const current = xpRankFor(a.earned);
    const carried = a.last?.season === doc.season.number - 1 ? a.last.rank : null;
    const rank = higher(current, carried);
    return RANK_ORDER.indexOf(rank) > RANK_ORDER.indexOf(MAX_XP_RANK) ? MAX_XP_RANK : rank;
};

/** ".rank wipe": XP ranks stop counting until the next season (XP itself keeps counting). */
export const suspendXpRanks = () => {
    ensure();
    doc.suspended = doc.season.number;
    touch();
};

export const xpRanksSuspended = () => Boolean(doc && doc.suspended === doc.season?.number);

export const seasonInfo = (now = Date.now()) => {
    ensure();
    rollover(now);
    return { ...doc.season, remainingMs: doc.season.endsAt - now, suspended: xpRanksSuspended(), history: doc.history.slice(-3) };
};

export const xpLeaderboard = (limit = 10, now = Date.now()) => {
    if (!doc) return [];
    rollover(now);
    return Object.values(doc.accounts).filter((a) => a.earned > 0).sort((a, b) => b.earned - a.earned).slice(0, limit);
};

export const xpPosition = (who) => xpLeaderboard(Infinity).findIndex((a) => samePerson(a, who)) + 1;

/** Everyone holding an XP rank right now: [{ number, lid, name, rank }]. */
export const listXpRanks = (now = Date.now()) => {
    if (!doc) return [];
    rollover(now);
    return Object.values(doc.accounts)
        .map((a) => ({ number: a.number, lid: a.lid, name: a.name, rank: earnedRank(a, now) }))
        .filter((a) => a.rank);
};

// ── Steal ────────────────────────────────────────────────────────────────

/**
 * Tries to steal from `victim`. The caller checks the chat (group) and staff ranks.
 * @returns {{ ok: boolean, amount: number, chance: number, thiefWallet, victimWallet, usedLockpick }}
 */
export const steal = (thief, victim, { now = Date.now(), random = Math.random, name = '' } = {}) => {
    ensure();
    if (samePerson(account(thief, { now }), victim) || personKey(thief) === personKey(victim)) fail('You cannot rob yourself.');
    const v = findPerson(doc.accounts, victim)?.record;
    if (!v || v.season !== doc.season.number) fail('They have no XP this season.');
    const t = account(thief, { name, now });
    account(victim, { now }); // their daily counters
    if (t.earned < STEAL.minEarned) fail(`Earn ${STEAL.minEarned} XP this season before stealing (you: ${t.earned}).`);
    if (v.earned < STEAL.minEarned) fail(`They are too new: targets need ${STEAL.minEarned} earned XP this season.`);
    if (t.wallet < STEAL.minThiefWallet) fail(`You need at least ${STEAL.minThiefWallet} XP in your wallet to risk a steal.`);
    if (v.wallet < STEAL.minTargetWallet) fail('Their wallet is too empty to rob.');
    if (now - v.lastActive > STEAL.targetActiveMs) fail('They have not used the bot lately: you can only rob active players.');
    if (t.today.steals >= STEAL.perDay) fail(`Steal limit reached (${STEAL.perDay} a day).`);
    if (now - t.steal.lastAt < STEAL.cooldownMs) fail(`Lie low for ${Math.ceil((t.steal.lastAt + STEAL.cooldownMs - now) / 60_000)} more min.`);
    if (now - v.steal.robbedAt < STEAL.victimProtectMs) fail(`They were robbed recently. Try again in ${Math.ceil((v.steal.robbedAt + STEAL.victimProtectMs - now) / 60_000)} min.`);
    if (v.items.shieldUntil > now) fail('🛡️ They are protected by a shield.');

    t.today.steals += 1;
    t.steal.lastAt = now;
    const usedLockpick = t.items.lockpick > 0;
    if (usedLockpick) t.items.lockpick -= 1;
    const chance = Math.min(0.9, STEAL.chance + (usedLockpick ? STEAL.lockpickBonus : 0));
    const percent = STEAL.minPercent + random() * (STEAL.maxPercent - STEAL.minPercent);
    const attempt = Math.max(STEAL.minAmount, Math.min(STEAL.maxAmount, Math.floor((v.wallet * percent) / 100)));
    const ok = random() < chance;
    let amount;
    if (ok) {
        amount = Math.min(attempt, v.wallet);
        v.wallet -= amount;
        t.wallet += amount;
        v.steal.robbedAt = now;
        record(t, 'steal', amount, `from ${v.name || personKey(v)}`, now);
        record(v, 'robbed', -amount, `by ${t.name || personKey(t)}`, now);
    } else {
        amount = Math.min(t.wallet, Math.max(STEAL.minAmount, Math.floor((attempt * STEAL.finePercent) / 100)));
        t.wallet -= amount;
        v.wallet += amount;
        record(t, 'fine', -amount, `caught robbing ${v.name || personKey(v)}`, now);
        record(v, 'fine', amount, `caught ${t.name || personKey(t)}`, now);
    }
    touch();
    return { ok, amount, chance, thiefWallet: t.wallet, victimWallet: v.wallet, usedLockpick };
};

// ── Send / market / offers ────────────────────────────────────────────────

const requireOther = (from, to) => {
    if (personKey(from) === personKey(to) || samePerson(findPerson(doc.accounts, from)?.record, to)) fail('You cannot do that with yourself.');
};

/** Sends wallet XP with a burned tax. Returns { sent, received, tax, wallet }. */
export const sendXp = (from, to, amount, { now = Date.now(), name = '' } = {}) => {
    ensure();
    if (!Number.isInteger(amount) || amount < SEND.min || amount > SEND.max) fail(`Amount must be a whole number from ${SEND.min} to ${SEND.max}.`);
    requireOther(from, to);
    const s = account(from, { name, now });
    const target = findPerson(doc.accounts, to)?.record;
    if (!target || target.season !== doc.season.number) fail('They have no XP account this season (they must use the bot first).');
    const r = account(to, { now });
    if (s.earned < SEND.minEarned) fail(`Earn ${SEND.minEarned} XP this season before sending (you: ${s.earned}).`);
    if (s.wallet < amount) fail(`Not enough XP in your wallet (${s.wallet}).`);
    if (s.today.sent + amount > SEND.dailySent) fail(`Daily send limit: ${SEND.dailySent - s.today.sent} XP left today.`);
    const tax = Math.ceil((amount * SEND.taxPercent) / 100);
    const received = amount - tax;
    if (r.today.received + received > SEND.dailyReceived) fail(`They can receive only ${Math.max(0, SEND.dailyReceived - r.today.received)} more XP today.`);
    s.wallet -= amount;
    s.today.sent += amount;
    r.wallet += received;
    r.today.received += received;
    record(s, 'send', -amount, `to ${r.name || personKey(r)} (tax ${tax})`, now);
    record(r, 'receive', received, `from ${s.name || personKey(s)}`, now);
    touch();
    return { sent: amount, received, tax, wallet: s.wallet };
};

/** Sells wallet XP. Returns the coins the caller must credit. */
export const sellXp = (who, amount, { now = Date.now() } = {}) => {
    if (!Number.isInteger(amount) || amount < MARKET.min) fail(`Sell at least ${MARKET.min} XP.`);
    const a = account(who, { now });
    if (a.wallet < amount) fail(`Not enough XP in your wallet (${a.wallet}).`);
    if (a.today.sold + amount > MARKET.dailySell) fail(`Daily sell limit: ${MARKET.dailySell - a.today.sold} XP left today.`);
    a.wallet -= amount;
    a.today.sold += amount;
    record(a, 'sell', -amount, `${amount * MARKET.sellRate} coins`, now);
    touch();
    return amount * MARKET.sellRate;
};

/** Cost in coins of buying `amount` wallet XP (throws when the daily limit forbids it). */
export const checkBuyXp = (who, amount, { now = Date.now() } = {}) => {
    if (!Number.isInteger(amount) || amount < MARKET.min) fail(`Buy at least ${MARKET.min} XP.`);
    const a = account(who, { now });
    if (a.today.bought + amount > MARKET.dailyBuy) fail(`Daily buy limit: ${MARKET.dailyBuy - a.today.bought} XP left today.`);
    return amount * MARKET.buyRate;
};

/** Credits bought XP (call right after charging the coins checkBuyXp returned). */
export const creditBuyXp = (who, amount, { now = Date.now() } = {}) => {
    checkBuyXp(who, amount, { now });
    const a = account(who, { now });
    a.wallet += amount;
    a.today.bought += amount;
    record(a, 'buy', amount, `${amount * MARKET.buyRate} coins`, now);
    touch();
    return a.wallet;
};

/** Buys a shop item with wallet XP. */
export const buyItem = (who, item, { now = Date.now() } = {}) => {
    const def = SHOP[item] || fail(`Unknown item. Items: ${Object.keys(SHOP).join(', ')}.`);
    const a = account(who, { now });
    if (item === 'lockpick' && a.items.lockpick >= def.max) fail(`You already hold ${def.max} lockpicks.`);
    if (a.wallet < def.price) fail(`${def.label} costs ${def.price} XP (wallet: ${a.wallet}).`);
    a.wallet -= def.price;
    if (item === 'shield') a.items.shieldUntil = Math.max(now, a.items.shieldUntil) + def.durationMs;
    if (item === 'boost') a.items.boostUntil = Math.max(now, a.items.boostUntil) + def.durationMs;
    if (item === 'lockpick') a.items.lockpick += 1;
    record(a, 'shop', -def.price, item, now);
    touch();
    return { item, wallet: a.wallet, items: { ...a.items } };
};

/** Seller offers `xp` from their wallet for `coins` from the buyer. */
export const createOffer = (seller, buyer, xp, coins, { now = Date.now(), name = '' } = {}) => {
    ensure();
    requireOther(seller, buyer);
    if (!Number.isInteger(xp) || xp < SEND.min || xp > SEND.max) fail(`XP must be a whole number from ${SEND.min} to ${SEND.max}.`);
    if (!Number.isInteger(coins) || coins < 1 || coins > OFFER.maxCoins) fail(`Coins must be a whole number from 1 to ${OFFER.maxCoins}.`);
    const s = account(seller, { name, now });
    if (s.earned < SEND.minEarned) fail(`Earn ${SEND.minEarned} XP this season before trading.`);
    if (s.wallet < xp) fail(`Not enough XP in your wallet (${s.wallet}).`);
    const offer = { seller: { number: s.number, lid: s.lid, name: s.name }, buyer: { number: buyer.number || '', lid: buyer.lid || '' }, xp, coins, expiresAt: now + OFFER.ttlMs };
    offers.set(personKey(buyer), offer);
    return { ...offer };
};

export const pendingOffer = (buyer, now = Date.now()) => {
    const offer = offers.get(personKey(buyer));
    if (!offer) return null;
    if (offer.expiresAt <= now) { offers.delete(personKey(buyer)); return null; }
    return { ...offer };
};

export const cancelOffer = (buyer) => offers.delete(personKey(buyer));

/**
 * Moves the XP of an accepted offer (the caller moves the coins in the same step,
 * after checkBuyerCoins passed). Returns { received, tax }.
 */
export const settleOffer = (buyer, { now = Date.now() } = {}) => {
    const offer = pendingOffer(buyer, now) || fail('No offer waiting for you (or it expired).');
    const s = account(offer.seller, { now });
    const b = account(buyer, { now });
    if (s.wallet < offer.xp) { offers.delete(personKey(buyer)); fail('The seller no longer has that XP.'); }
    if (s.today.sent + offer.xp > SEND.dailySent) fail('The seller reached their daily XP limit.');
    const tax = Math.ceil((offer.xp * OFFER.taxPercent) / 100);
    const received = offer.xp - tax;
    if (b.today.received + received > SEND.dailyReceived) fail(`You can receive only ${Math.max(0, SEND.dailyReceived - b.today.received)} more XP today.`);
    s.wallet -= offer.xp;
    s.today.sent += offer.xp;
    b.wallet += received;
    b.today.received += received;
    record(s, 'trade', -offer.xp, `${offer.coins} coins`, now);
    record(b, 'trade', received, `paid ${offer.coins} coins`, now);
    offers.delete(personKey(buyer));
    touch();
    return { offer, received, tax };
};

// ── Admin ────────────────────────────────────────────────────────────────

/** Creator adjustment: wallet only, so even a creator cannot fake a tier or an XP rank. */
export const adjustWallet = (who, amount, { now = Date.now(), note = 'admin' } = {}) => {
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100_000) fail('Amount must be a whole number from -100000 to 100000 (not 0).');
    const a = account(who, { now });
    const change = Math.max(-a.wallet, amount);
    a.wallet += change;
    record(a, 'admin', change, note, now);
    touch();
    return a.wallet;
};

/** Staff XP: a moderator / owner wallet is filled up to `floor` once each season. */
export const ensureStaffWallet = (who, floor, { now = Date.now() } = {}) => {
    if (!doc || !personKey(who) || !(floor > 0)) return null;
    const a = account(who, { now });
    if (a.staffSeason === doc.season.number) return a.wallet;
    a.staffSeason = doc.season.number;
    if (a.wallet < floor) {
        record(a, 'staff', floor - a.wallet, 'season staff XP', now);
        a.wallet = floor;
    }
    touch();
    return a.wallet;
};

/**
 * Staff grant. `from` null = a creator (infinite XP, nothing deducted); otherwise the amount
 * comes out of the giver's wallet. `earned` (creators only, checked by the caller) also
 * counts for tiers and XP ranks.
 */
export const grantXp = (from, to, amount, { earned = false, now = Date.now(), note = 'staff gift' } = {}) => {
    ensure();
    if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000_000) fail('Amount must be a whole number from 1 to 1000000000.');
    if (from) {
        requireOther(from, to);
        const g = account(from, { now });
        if (g.wallet < amount) fail(`Not enough XP in your wallet (${g.wallet}).`);
        g.wallet -= amount;
        record(g, 'gift', -amount, `to ${personKey(to)}`, now);
    }
    const r = account(to, { now });
    if (earned) {
        const result = earn(r, amount, 'gift', note, now);
        return { wallet: r.wallet, earned: r.earned, ...result };
    }
    r.wallet += amount;
    record(r, 'gift', amount, note, now);
    touch();
    return { wallet: r.wallet, earned: r.earned, gained: 0, tierUp: null, rankUp: null };
};

/** Ends the current season now (bot account only). */
export const forceNewSeason = (now = Date.now()) => {
    ensure();
    doc.season.endsAt = now;
    return rollover(now);
};
