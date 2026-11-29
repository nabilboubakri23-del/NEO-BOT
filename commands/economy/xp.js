import config from '../../config/config.js';
import { addCoins, ensureAccount } from '../../systems/economy/economyStore.js';
import { bar } from '../../systems/economy/levels.js';
import { audit } from '../../systems/permissions/auditLog.js';
import { rankOfTarget } from '../../systems/permissions/resolveRank.js';
import { badge, levelOf } from '../../systems/permissions/ranks.js';
import * as xp from '../../systems/xp/xpStore.js';
import {
    EARN, MARKET, OFFER, SEND, SHOP, STAFF_WALLET, STEAL, TIERS, tierFor, tierProgress, wholeAmount, XP_RANKS
} from '../../systems/xp/xpRules.js';
import { formatRemaining } from '../../utils/duration.js';
import { UsageError, UserError } from '../../utils/errors.js';
import { box, success } from '../../utils/formatter.js';
import { mentionTarget } from '../../utils/mentions.js';
import { isTargetArg, resolveUserTarget, senderOf } from '../../utils/targets.js';

/**
 * Weekly season XP (systems/xp/).
 *   .xp                         your week: tier, earned, wallet, XP rank, items
 *   .xp top · tiers · season · rules · log
 *   .xp send <user> <n>         send wallet XP (10% tax)
 *   .xp sell <n> / .xp buy <n>  XP ⇄ coins
 *   .xp shop / .xp get <item>   shield, boost, lockpick
 *   .xp offer <user> <xp> <coins>  sell XP to someone for coins · .xp accept / decline
 *   .xp give <user> <n> [earned]  moderator+: any amount. Creators have infinite XP and may add
 *                               "earned" XP (counts for tiers / XP ranks); others pay from their wallet
 *   .xp take <user> <n>         creators: wallet only
 *   .xp newseason               bot account: start the next season now
 *   .steal <user>               groups only
 */

const P = config.bot.prefix;
const CMD = `${P}xp`;
const STAFF = 'moderator';

/** Moderators / owners get their big season wallet the first time they use XP each week. */
const staffTopUp = (message, ctx) => {
    const floor = STAFF_WALLET[ctx.access.rank.name];
    if (floor) xp.ensureStaffWallet(senderOf(message), floor);
};

const send = (sock, message, title, lines, mentions = []) => sock.sendMessage(message.chat, { text: box(title, lines.filter((l) => l !== null)), mentions }, { quoted: message.raw });

const takeTarget = async (sock, message, args) => {
    const target = await resolveUserTarget(sock, message, args[0]);
    if (!target) throw new UsageError('Who? Give a number, a @mention, or reply to their message.');
    return { target, rest: isTargetArg(args[0]) ? args.slice(1) : args };
};

const amountOf = (value, what = 'amount') => wholeAmount(value) ?? (() => { throw new UsageError(`Give a whole ${what}.`); })();

const rankLine = (account) => {
    const current = XP_RANKS.find((r) => account.earned >= r.earned);
    const next = [...XP_RANKS].reverse().find((r) => account.earned < r.earned);
    return [
        current ? `XP rank: ${badge(current.rank)} (earned this week)` : null,
        account.last?.rank ? `Kept from last week: ${badge(account.last.rank)}` : null,
        next ? `Next: ${badge(next.rank)} at ${next.earned} XP (${next.earned - account.earned} to go)` : `Top XP rank reached: ${badge('vip')} is the maximum.`
    ];
};

const actions = {
    async me(sock, message, args, ctx) {
        const who = senderOf(message);
        if (ctx.access.isCreator) {
            const info = xp.seasonInfo();
            return send(sock, message, `XP · SEASON ${info.number}`, [`${badge('creator')}: ♾️ infinite XP`, `Give any amount: ${CMD} give <user> <n> [earned]`, '"earned" also counts for tiers and XP ranks.', `Resets in ${formatRemaining(info.remainingMs)}`]);
        }
        staffTopUp(message, ctx);
        const a = xp.getXpAccount(who) || { earned: 0, wallet: 0, items: {}, today: {}, last: null };
        const p = tierProgress(a.earned);
        const info = xp.seasonInfo();
        const now = Date.now();
        await send(sock, message, `XP · SEASON ${info.number}`, [
            `${p.tier.emoji} ${p.tier.name}  (${p.tier.index + 1}/${TIERS.length})`,
            p.next ? `${bar(p.percent)} ${p.percent}%  →  ${p.next.emoji} ${p.next.name} in ${p.needed - p.into} XP` : '👁️ Highest tier reached!',
            '',
            `Earned this week: ${a.earned} XP${a.earned ? `  ·  #${xp.xpPosition(who)}` : ''}`,
            `Wallet: ${a.wallet} XP`,
            ...rankLine(a),
            xp.xpRanksSuspended() ? '⏸️ XP ranks are paused until next week.' : null,
            '',
            `Today: commands ${a.today?.cmd || 0}/${EARN.dailyCommandCap} · chat ${a.today?.msg || 0}/${EARN.message.dailyCap} · games ${a.today?.game || 0}/${EARN.dailyGameCap}`,
            a.items?.shieldUntil > now ? `🛡️ Shield: ${formatRemaining(a.items.shieldUntil - now)}` : null,
            a.items?.boostUntil > now ? `⚡ Boost: ${formatRemaining(a.items.boostUntil - now)}` : null,
            a.items?.lockpick ? `🗝️ Lockpicks: ${a.items.lockpick}` : null,
            '',
            `Resets in ${formatRemaining(info.remainingMs)}`,
            `${CMD} rules · ${CMD} top · ${CMD} shop`
        ]);
    },

    async top(sock, message) {
        const list = xp.xpLeaderboard(10);
        const tags = list.map(mentionTarget);
        const medal = (i) => ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
        await send(sock, message, 'TOP XP THIS WEEK', list.length
            ? list.map((a, i) => `${medal(i)} ${tags[i].text} ${tierFor(a.earned).emoji} ${a.earned} XP`)
            : ['Nobody yet this week.'], tags.map((t) => t.jid));
    },

    async tiers(sock, message) {
        const lines = [];
        for (let i = 0; i < TIERS.length; i += 4) {
            const group = TIERS.slice(i, i + 4);
            lines.push(group.length === 4 && group[0].name.endsWith(' I')
                ? `${group[0].emoji} ${group[0].name.replace(/ I$/, '')}: ${group.map((t) => t.min).join(' / ')}`
                : group.map((t) => `${t.emoji} ${t.name}: ${t.min}`).join('  ·  '));
        }
        await send(sock, message, `TIERS (${TIERS.length})`, [...lines, '', 'Tiers are only for usage, not permissions.', `XP ranks: ${XP_RANKS.map((r) => `${badge(r.rank)} ${r.earned}`).reverse().join(' · ')} (max VIP)`]);
    },

    async season(sock, message) {
        const info = xp.seasonInfo();
        const lines = [`Season ${info.number}`, `Ends: ${new Date(info.endsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC (${formatRemaining(info.remainingMs)})`, 'Every Monday 00:00 (Morocco) all XP goes back to 0.', 'An XP rank is kept one more week, then must be earned again.'];
        const last = info.history.at(-1);
        if (last?.top?.length) lines.push('', `Season ${last.number} winners:`, ...last.top.slice(0, 3).map((t, i) => `${['🥇', '🥈', '🥉'][i]} ${t.name || t.number || t.lid} — ${t.earned} XP (${t.tier})`));
        await send(sock, message, 'XP SEASON', lines);
    },

    async rules(sock, message) {
        await send(sock, message, 'XP RULES', [
            '[ EARN ] only real use counts',
            `• each successful command: XP by type (games 12, AI/downloads 8, media 6 …)`,
            `• the same command again within ${EARN.repeatWindowMs / 1000}s: 0 · after ${EARN.fullUsesPerCommand} uses a day: half · after ${EARN.halfUsesPerCommand}: 0`,
            `• chat: ${EARN.message.min}–${EARN.message.max} XP a minute, no repeats · private chat counts half`,
            `• daily caps: commands ${EARN.dailyCommandCap}, chat ${EARN.message.dailyCap}, games ${EARN.dailyGameCap}`,
            '',
            '[ EARNED vs WALLET ]',
            '• earned XP decides your tier and XP rank: it cannot be sent, sold, stolen or given',
            '• wallet XP is spendable: steal, send, trade, shop',
            '',
            '[ STEAL ] groups only',
            `• both need ${STEAL.minEarned} earned XP · you need ${STEAL.minThiefWallet} in wallet · ${Math.round(STEAL.chance * 100)}% chance`,
            `• ${STEAL.perDay} a day, ${STEAL.cooldownMs / 60_000} min apart · a victim is safe ${STEAL.victimProtectMs / 3_600_000}h · staff can't play`,
            `• caught: you pay ${STEAL.finePercent}% of the attempt to them`,
            '',
            '[ TRADE ]',
            `• send ${SEND.min}–${SEND.max} XP, ${SEND.taxPercent}% tax, ${SEND.dailySent}/day`,
            `• sell 1 XP = ${MARKET.sellRate} coins (${MARKET.dailySell}/day) · buy 1 XP = ${MARKET.buyRate} coins (${MARKET.dailyBuy}/day)`,
            `• offers: XP for coins, ${OFFER.taxPercent}% tax, ${OFFER.ttlMs / 60_000} min to accept`
        ]);
    },

    async log(sock, message) {
        const a = xp.getXpAccount(senderOf(message));
        const lines = (a?.log || []).slice(-12).reverse().map((e) => `${new Date(e.at).toISOString().slice(5, 16).replace('T', ' ')}  ${e.amount > 0 ? '+' : ''}${e.amount}  ${e.type}${e.note ? ` · ${e.note}` : ''}`);
        await send(sock, message, 'XP LOG', lines.length ? lines : ['No XP moves this week yet.']);
    },

    async send(sock, message, args, ctx) {
        if (ctx.access.level >= levelOf(STAFF)) return actions.give(sock, message, args, ctx);
        const { target, rest } = await takeTarget(sock, message, args);
        if (rankOfTarget(target).root) throw new UserError('The bot does not need XP.');
        const r = xp.sendXp(senderOf(message), target, amountOf(rest[0]), { name: message.pushName });
        const tag = mentionTarget(target);
        await send(sock, message, 'XP SENT', [`✅ ${tag.text} received ${r.received} XP`, `Tax: ${r.tax} XP (burned)`, `Your wallet: ${r.wallet} XP`], [tag.jid]);
    },

    async sell(sock, message, [n]) {
        const who = senderOf(message);
        const amount = amountOf(n);
        const coins = xp.sellXp(who, amount);
        const balance = addCoins(who, coins);
        await send(sock, message, 'XP MARKET', [`Sold ${amount} XP for 🪙 ${coins}`, `Coins: 🪙 ${balance}`, `Wallet: ${xp.getXpAccount(who).wallet} XP`]);
    },

    async buy(sock, message, [n]) {
        const who = senderOf(message);
        if (SHOP[String(n).toLowerCase()]) return actions.get(sock, message, [n]);
        const amount = amountOf(n);
        const cost = xp.checkBuyXp(who, amount);
        const coins = ensureAccount(who, message.pushName).coins;
        if (coins < cost) throw new UserError(`${amount} XP costs 🪙 ${cost} (you have 🪙 ${coins}).`);
        addCoins(who, -cost);
        const wallet = xp.creditBuyXp(who, amount);
        await send(sock, message, 'XP MARKET', [`Bought ${amount} XP for 🪙 ${cost}`, `Wallet: ${wallet} XP`, 'Bought XP is wallet XP: it does not change your tier or rank.']);
    },

    async shop(sock, message) {
        await send(sock, message, 'XP SHOP', [...Object.entries(SHOP).map(([key, item]) => `${item.label} — ${item.price} XP\n   ${item.info}\n   ${CMD} get ${key}`), '', 'Paid from your wallet XP.']);
    },

    async get(sock, message, [item]) {
        const key = String(item || '').toLowerCase();
        if (!SHOP[key]) throw new UsageError(`Items: ${Object.keys(SHOP).join(', ')}.`);
        const r = xp.buyItem(senderOf(message), key);
        await send(sock, message, 'XP SHOP', [`${SHOP[key].label} bought.`, SHOP[key].info, `Wallet: ${r.wallet} XP`]);
    },

    async offer(sock, message, args) {
        const { target, rest } = await takeTarget(sock, message, args);
        if (rankOfTarget(target).root) throw new UserError('The bot does not trade.');
        const amount = amountOf(rest[0], 'XP amount');
        const coins = amountOf(rest[1], 'coin price');
        const o = xp.createOffer(senderOf(message), target, amount, coins, { name: message.pushName });
        const tag = mentionTarget(target);
        await send(sock, message, 'XP OFFER', [`${tag.text}, ${o.seller.name || 'someone'} offers ${amount} XP for 🪙 ${coins}.`, `You receive ${amount - Math.ceil((amount * OFFER.taxPercent) / 100)} XP after the ${OFFER.taxPercent}% tax.`, '', `Accept: ${CMD} accept  ·  decline: ${CMD} decline`, `Expires in ${OFFER.ttlMs / 60_000} min.`], [tag.jid]);
    },

    async accept(sock, message) {
        const buyer = senderOf(message);
        const offer = xp.pendingOffer(buyer) || (() => { throw new UserError('No offer waiting for you (or it expired).'); })();
        const coins = ensureAccount(buyer, message.pushName).coins;
        if (coins < offer.coins) throw new UserError(`You need 🪙 ${offer.coins} (you have 🪙 ${coins}).`);
        const r = xp.settleOffer(buyer); // throws before any coin moves when the XP side fails
        addCoins(buyer, -offer.coins);
        addCoins(offer.seller, offer.coins);
        const tag = mentionTarget(offer.seller);
        await send(sock, message, 'TRADE DONE', [`You paid 🪙 ${offer.coins} to ${tag.text}`, `and received ${r.received} XP (tax ${r.tax}).`], [tag.jid]);
    },

    async decline(sock, message) {
        const had = xp.cancelOffer(senderOf(message));
        await send(sock, message, 'XP OFFER', [had ? 'Offer declined.' : 'No offer to decline.']);
    },

    async give(sock, message, args, ctx) {
        if (ctx.access.level < levelOf(STAFF)) throw new UserError(`Giving XP is for ${badge(STAFF)} and above.`);
        const { target, rest } = await takeTarget(sock, message, args);
        if (rankOfTarget(target).root) throw new UserError('The bot does not need XP.');
        const amount = amountOf(rest[0]);
        const earned = String(rest[1] || '').toLowerCase() === 'earned';
        if (earned && !ctx.access.isCreator) throw new UserError(`Only a ${badge('creator')} can give earned XP.`);
        if (!ctx.access.isCreator) staffTopUp(message, ctx);
        const r = xp.grantXp(ctx.access.isCreator ? null : senderOf(message), target, amount, { earned, note: `from ${message.pushName || ctx.access.rank.name}` });
        audit({ action: 'xp:give', actor: message, target, detail: `${amount}${earned ? ' earned' : ''}` });
        const tag = mentionTarget(target);
        await send(sock, message, 'XP GIFT', [
            `🎁 ${tag.text} received ${amount} XP${earned ? ' (earned)' : ''}`,
            `Their wallet: ${r.wallet} XP · earned: ${r.earned} XP`,
            r.rankUp ? `🎉 New XP rank: ${badge(r.rankUp)}` : null,
            ctx.access.isCreator ? null : `Your wallet: ${xp.getXpAccount(senderOf(message)).wallet} XP`
        ], [tag.jid]);
    },

    async take(sock, message, args, ctx) {
        if (!ctx.access.isCreator) throw new UserError(`Only a ${badge('creator')} can take XP.`);
        const sign = -1;
        const { target, rest } = await takeTarget(sock, message, args);
        const amount = amountOf(rest[0]) * sign;
        const wallet = xp.adjustWallet(target, amount, { note: `by ${message.pushName || 'creator'}` });
        audit({ action: 'xp:take', actor: message, target, detail: String(amount) });
        const tag = mentionTarget(target);
        await send(sock, message, 'XP ADMIN', [`${tag.text} wallet: ${wallet} XP (${amount > 0 ? '+' : ''}${amount})`, 'Wallet only: tiers and XP ranks can only be earned.'], [tag.jid]);
    },


    async newseason(sock, message, args, ctx) {
        if (!ctx.access.isRoot) throw new UserError('Only the bot account can end a season early.');
        xp.forceNewSeason();
        audit({ action: 'xp:newseason', actor: message, target: 'season', detail: String(xp.seasonInfo().number) });
        await message.reply(success('NEW SEASON', [`Season ${xp.seasonInfo().number} started. Everyone is back to 0 XP.`]));
    }
};

const SUBS = {
    '': 'me', me: 'me', profile: 'me', top: 'top', lb: 'top', tiers: 'tiers', tier: 'tiers', season: 'season', rules: 'rules', help: 'rules',
    log: 'log', history: 'log', send: 'send', pay: 'send', sell: 'sell', buy: 'buy', shop: 'shop', store: 'shop', get: 'get',
    offer: 'offer', trade: 'offer', accept: 'accept', decline: 'decline', reject: 'decline', give: 'give', add: 'give', take: 'take', remove: 'take',
    newseason: 'newseason', reset: 'newseason'
};

export const xpCommand = {
    name: 'xp',
    aliases: ['season', 'tier', 'نقاط'],
    category: 'games',
    description: 'Weekly XP: tiers, XP ranks (up to VIP), send, sell, buy, shop and trade.',
    usage: '[top|tiers|season|rules|log|send|sell|buy|shop|get|offer|accept|decline]',
    examples: ['', 'top', 'send @user 100', 'sell 200', 'get shield', 'offer @user 100 400'],
    permission: 'public',
    cooldown: 3,
    async execute(sock, message, args, ctx) {
        const sub = SUBS[String(args[0] || '').toLowerCase()];
        if (!sub) throw new UsageError();
        return actions[sub](sock, message, args.slice(1), ctx);
    }
};

export const stealCommand = {
    name: 'rob',
    aliases: ['سرقة', 'xpsteal'],
    category: 'games',
    description: 'Try to steal wallet XP from someone in this group (risky, limited).',
    usage: '<@mention|reply|number>',
    permission: 'public',
    scope: 'group',
    cooldown: 10,
    async execute(sock, message, args, ctx) {
        const { target } = await takeTarget(sock, message, args);
        const victimRank = rankOfTarget(target);
        if (victimRank.root) throw new UserError('Nobody robs the bot.');
        if (levelOf(victimRank.name) >= levelOf(STAFF)) throw new UserError(`${badge(victimRank.name)} staff are not part of the steal game.`);
        if (ctx.access.level >= levelOf(STAFF)) throw new UserError('Staff cannot steal: it would be an abuse of power.');
        const r = xp.steal(senderOf(message), target, { name: message.pushName });
        const tag = mentionTarget(target);
        await send(sock, message, r.ok ? '🦹 STEAL SUCCESS' : '🚨 CAUGHT', [
            r.ok ? `You stole ${r.amount} XP from ${tag.text}!` : `${tag.text} caught you! You paid them ${r.amount} XP.`,
            `Chance was ${Math.round(r.chance * 100)}%${r.usedLockpick ? ' (🗝️ lockpick used)' : ''}`,
            `Your wallet: ${r.thiefWallet} XP`
        ], [tag.jid]);
    }
};

export default [xpCommand, stealCommand];
