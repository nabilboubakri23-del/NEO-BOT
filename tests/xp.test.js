// Season XP (tiers, XP ranks, steal, trade, market) and the hardened creator / rank-cap rules. Offline.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const { MemoryBackend } = await import('./helpers.js');
const docStore = (await import('../systems/database/docStore.js')).default;
const settings = await import('../systems/settings/settingsStore.js');
const users = await import('../systems/users/userStore.js');
const { loadStats } = await import('../systems/stats/statsStore.js');
const owners = await import('../systems/owners/ownerStore.js');
const rankStore = await import('../systems/permissions/rankStore.js');
const limits = await import('../systems/permissions/rankLimits.js');
const service = await import('../systems/permissions/rankService.js');
const overrides = await import('../systems/permissions/commandOverrides.js');
const { resolveRank, rankOfTarget } = await import('../systems/permissions/resolveRank.js');
const { loadPermissions } = await import('../systems/permissions/index.js');
const { resetLimits } = await import('../systems/security/rateLimiter.js');
const eco = await import('../systems/economy/economyStore.js');
const xp = await import('../systems/xp/xpStore.js');
const rules = await import('../systems/xp/xpRules.js');
const { seasonBounds, dayKey } = await import('../systems/xp/season.js');
const commandHandler = (await import('../core/commandHandler.js')).default;

const BOT = '212700000000';
const CREATOR2 = '212721063675'; // MAIN_OWNER default: the seeded second creator
const A = '212655500001';
const B = '212655500002';
const C = '212655500003';
const T0 = Date.UTC(2026, 10, 24, 12, 0, 0); // Tuesday 24 Nov 2026, 13:00 in Casablanca

const sock = {
    sent: [],
    user: { id: `${BOT}:5@s.whatsapp.net`, lid: '88888:5@lid' },
    sendMessage: async function (jid, content) { this.sent.push({ jid, content }); return { key: { id: crypto.randomUUID() } }; },
    sendPresenceUpdate: async () => {},
    groupMetadata: async (jid) => ({ id: jid, participants: [] })
};
const msg = (text, number, { fromMe = false, group = false } = {}) => ({
    raw: { key: { id: crypto.randomUUID(), remoteJid: group ? '1203630@g.us' : `${number}@s.whatsapp.net` }, message: { conversation: text } },
    id: crypto.randomUUID(), chat: group ? '1203630@g.us' : `${number}@s.whatsapp.net`, isGroup: group,
    sender: `${number}@s.whatsapp.net`, fromMe, senderNumber: number, senderLid: '', pushName: 'T', text, mentions: [], quoted: null,
    receivedAt: Date.now(), reply: (p) => sock.sendMessage('x', typeof p === 'string' ? { text: p } : p)
});
const run = async (text, number, opts) => {
    resetLimits();
    await commandHandler.handleCommand(sock, msg(text, number, opts));
    return sock.sent.at(-1)?.content?.text || '';
};
const who = (number) => ({ number, lid: '' });
const person = (number) => ({ senderNumber: number, senderLid: '', fromMe: false });
const game = (number, n, now) => { for (let i = 0; i < n; i += 600) xp.awardGame(who(number), Math.min(600, n - i), { now: now + i * 86_400_000 / 600 }); };

before(async () => {
    await docStore.init(new MemoryBackend());
    await Promise.all([settings.loadSettings(), users.loadUsers(), loadStats(), loadPermissions(), eco.loadEconomy()]);
    owners.loadOwners();
    await xp.loadXp(T0);
    owners.noteBotAccount(sock.user);
    await commandHandler.load();
});

after(async () => {
    await owners.clearAdmins().catch(() => {});
    await owners.setMainOwner({ number: CREATOR2 }).catch(() => {});
});

test('tiers: 64 increasing tiers, XP ranks stop at VIP', () => {
    assert.equal(rules.TIERS.length, 64);
    for (let i = 1; i < rules.TIERS.length; i++) assert.ok(rules.TIERS[i].min > rules.TIERS[i - 1].min, `tier ${i}`);
    assert.equal(rules.tierFor(0).name, 'Wood I');
    assert.equal(rules.tierFor(1e9).name, 'Divine');
    assert.equal(rules.xpRankFor(1999), null);
    assert.equal(rules.xpRankFor(2000), 'premium');
    assert.equal(rules.xpRankFor(1e9), 'vip');
    assert.equal(rules.wholeAmount('12'), 12);
    for (const bad of ['-5', '1.5', '1e3', '', 'abc', '0']) assert.equal(rules.wholeAmount(bad), null, bad);
});

test('season: Monday 00:00 Casablanca to the next Monday', () => {
    const { startedAt, endsAt } = seasonBounds(T0);
    const local = (t) => new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Casablanca', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
    assert.equal(local(startedAt), 'Mon 00:00');
    assert.equal(dayKey(startedAt), '2026-11-23');
    assert.equal(endsAt - startedAt, 7 * 86_400_000);
    assert.equal(dayKey(T0), '2026-11-24');
});

test('earning: repeats, daily caps, owner tools and private chat', () => {
    const ping = { name: 'ping', category: 'system' };
    const dl = { name: 'tiktok', category: 'download' };
    assert.equal(xp.awardCommand(who(A), dl, { now: T0 }).gained, 8);
    assert.equal(xp.awardCommand(who(A), dl, { now: T0 + 10_000 }).gained, 0, 'same command within 45s');
    assert.equal(xp.awardCommand(who(A), dl, { now: T0 + 60_000, isGroup: false }).gained, 4, 'private counts half');
    assert.equal(xp.awardCommand(who(A), { name: 'dev', category: 'owner' }, { now: T0 }).gained, 0);
    assert.equal(xp.awardCommand(who(A), { name: 'xp', category: 'games' }, { now: T0 }).gained, 0);
    assert.equal(xp.awardCommand(who(A), ping, { now: T0 + 120_000 }).gained, 1);
    // Daily command cap.
    let total = 0;
    for (let i = 0; i < 200; i++) total += xp.awardCommand(who(A), { name: `g${i % 50}`, category: 'games' }, { now: T0 + 200_000 + i * 50_000 }).gained;
    assert.ok(xp.getXpAccount(who(A), T0).today.cmd <= rules.EARN.dailyCommandCap);
    assert.ok(total > 0);
    // Chat: once a minute, no repeated text.
    assert.ok(xp.awardMessage(who(B), 'hello there', { now: T0, random: () => 0 }).gained > 0);
    assert.equal(xp.awardMessage(who(B), 'another one', { now: T0 + 30_000 }).gained, 0);
    assert.equal(xp.awardMessage(who(B), 'hello there', { now: T0 + 90_000 }).gained, 0);
    assert.equal(xp.awardMessage(who(B), 'ok', { now: T0 + 200_000 }).gained, 0, 'too short');
});

test('earned vs wallet: only earned XP moves tiers and ranks', () => {
    game(C, 2400, T0);
    const c = xp.getXpAccount(who(C), T0);
    assert.equal(c.earned, 2400);
    assert.equal(xp.earnedRank(who(C), T0), 'premium');
    xp.adjustWallet(who(C), 50_000, { now: T0 });
    assert.equal(xp.getXpAccount(who(C), T0).earned, 2400, 'admin XP never counts as earned');
    assert.equal(xp.earnedRank(who(C), T0), 'premium');
    assert.equal(resolveRank(person(C), T0).name, 'premium');
});

test('send: tax, limits, no self, needs an account', () => {
    game(B, 400, T0);
    const before = xp.getXpAccount(who(B), T0).earned;
    const r = xp.sendXp(who(C), who(B), 100, { now: T0 });
    assert.deepEqual([r.received, r.tax], [90, 10]);
    assert.equal(xp.getXpAccount(who(B), T0).earned, before, 'received XP is not earned');
    assert.throws(() => xp.sendXp(who(C), who(C), 100, { now: T0 }), /yourself/);
    assert.throws(() => xp.sendXp(who(C), who('212699999999'), 100, { now: T0 }), /no XP account/);
    assert.throws(() => xp.sendXp(who(C), who(B), 5, { now: T0 }), /whole number/);
    assert.throws(() => xp.sendXp(who(C), who(B), 1.5, { now: T0 }), /whole number/);
    for (let i = 0; i < 9; i++) xp.sendXp(who(C), who(A === 'x' ? B : B), 100, { now: T0 }); // 1000 sent today
    assert.throws(() => xp.sendXp(who(C), who(B), 100, { now: T0 }), /Daily send limit|receive only/);
});

test('steal: requirements, shield, fine on failure, cooldown and victim protection', () => {
    const now = T0 + 3_600_000;
    const thief = '212655500010';
    const victim = '212655500011';
    assert.throws(() => xp.steal(who(thief), who(victim), { now }), /no XP this season/);
    game(victim, 1000, T0);
    assert.throws(() => xp.steal(who(thief), who(victim), { now }), /Earn 300 XP/);
    game(thief, 500, T0);
    const vWallet = xp.getXpAccount(who(victim), now).wallet;
    const win = xp.steal(who(thief), who(victim), { now, random: () => 0 });
    assert.equal(win.ok, true);
    assert.equal(xp.getXpAccount(who(victim), now).wallet, vWallet - win.amount);
    assert.ok(win.amount >= rules.STEAL.minAmount && win.amount <= rules.STEAL.maxAmount);
    assert.throws(() => xp.steal(who(thief), who(victim), { now: now + 60_000 }), /Lie low/);
    assert.throws(() => xp.steal(who(thief), who(victim), { now: now + rules.STEAL.cooldownMs }), /robbed recently/);
    // A shield blocks; a failed attempt pays a fine to the target.
    xp.buyItem(who(victim), 'shield', { now });
    assert.throws(() => xp.steal(who(thief), who(victim), { now: now + rules.STEAL.victimProtectMs + 1 }), /shield/);
    const other = '212655500012';
    game(other, 800, T0);
    const tw = xp.getXpAccount(who(thief), now).wallet;
    const lose = xp.steal(who(thief), who(other), { now: now + 2 * rules.STEAL.cooldownMs, random: () => 0.99 });
    assert.equal(lose.ok, false);
    assert.equal(xp.getXpAccount(who(thief), now).wallet, tw - lose.amount);
    assert.equal(xp.getXpAccount(who(thief), now).earned, 500, 'steals never touch earned XP');
});

test('market and offers: sell low, buy high, daily limits', () => {
    const now = T0 + 7_200_000;
    const coins = xp.sellXp(who(C), 100, { now });
    assert.equal(coins, 100 * rules.MARKET.sellRate);
    assert.equal(xp.checkBuyXp(who(C), 100, { now }), 100 * rules.MARKET.buyRate);
    assert.throws(() => xp.checkBuyXp(who(C), rules.MARKET.dailyBuy + 1, { now }), /Daily buy limit/);
    const offer = xp.createOffer(who(C), who(A), 100, 300, { now });
    assert.equal(xp.pendingOffer(who(A), now).coins, 300);
    assert.equal(xp.pendingOffer(who(A), now + rules.OFFER.ttlMs + 1), null, 'offers expire');
    assert.ok(offer);
});

test('season rollover: everyone back to 0, XP rank kept exactly one more week', () => {
    const next = seasonBounds(T0).endsAt + 1000;
    assert.equal(xp.rollover(next), true);
    const c = xp.getXpAccount(who(C), next);
    assert.deepEqual([c.earned, c.wallet], [0, 0]);
    assert.equal(c.last.rank, 'premium');
    assert.equal(xp.earnedRank(who(C), next), 'premium', 'kept for the coming week');
    assert.equal(xp.seasonInfo(next).history.at(-1).top[0].earned > 0, true);
    const after = next + 7 * 86_400_000;
    assert.equal(xp.earnedRank(who(C), after), null, 'gone after a week without earning it again');
});

test('creators: the bot account is permanent, only it picks the second creator (max 2)', async () => {
    assert.equal(resolveRank(person(BOT)).root, true);
    assert.equal(rankOfTarget(who(BOT)).name, 'creator');
    assert.equal(resolveRank(person(CREATOR2)).name, 'creator');
    assert.equal(resolveRank(person(CREATOR2)).root, false);
    const actor2 = { rank: resolveRank(person(CREATOR2)), person: msg('', CREATOR2) };
    const root = { rank: resolveRank({ ...person(BOT), fromMe: true }), person: msg('', BOT, { fromMe: true }) };
    await assert.rejects(service.setCreator(actor2, who(A)), /Only the bot account/);
    await assert.rejects(service.changeRank(actor2, who(BOT), 'user'), /bot account is the permanent creator/);
    assert.throws(() => service.banUser(actor2, who(BOT)), /permanent creator/);
    // Through WhatsApp: the second creator cannot add a creator, the bot account can (and replaces).
    assert.match(await run(`.owner creator ${A}`, CREATOR2), /Only the bot account/);
    assert.match(await run(`.owner creator ${A}`, BOT, { fromMe: true }), /CREATOR APPOINTED/);
    assert.equal(resolveRank(person(A)).name, 'creator');
    assert.equal(resolveRank(person(CREATOR2)).name, 'user', 'replaced: still only two creators');
    await service.setCreator(root, who(CREATOR2));
    assert.equal(resolveRank(person(A)).name, 'user');
    assert.match(await run(`.rank set ${BOT} user`, CREATOR2), /permanent creator/);
});

test('rank caps: granted ranks are limited, only the bot account changes the caps', async () => {
    const actor2 = { rank: resolveRank(person(CREATOR2)), person: msg('', CREATOR2) };
    limits.setLimit('moderator', 2);
    await service.changeRank(actor2, who('212666000001'), 'moderator');
    await service.changeRank(actor2, who('212666000002'), 'moderator');
    await assert.rejects(service.changeRank(actor2, who('212666000003'), 'moderator'), /full: 2 max/);
    assert.match(await run('.rank limit moderator 5', CREATOR2), /Only the bot account/);
    assert.match(await run('.rank limit moderator 5', BOT, { fromMe: true }), /2\/5/);
    await service.changeRank(actor2, who('212666000003'), 'moderator');
    assert.equal(rankOfTarget(who('212666000003')).name, 'moderator');
});

test('XP ranks: earned Premium/VIP shows in resolveRank, max VIP, never above a granted rank', async () => {
    const now = Date.now();
    await xp.loadXp(now);
    const p = '212677700001';
    for (let d = 0; d < 12; d++) xp.awardGame(who(p), 600, { now: now + d * 1000 });
    // Daily cap: 600 game XP a day, all in one day here.
    assert.equal(xp.getXpAccount(who(p), now).earned, 600);
    const acc = xp.getXpAccount(who(p), now);
    acc.earned = 7000; // as if earned over several days
    assert.equal(resolveRank(person(p)).name, 'vip');
    assert.equal(resolveRank(person(p)).source, 'xp');
    rankStore.setStoredRank(who(p), 'moderator');
    assert.equal(resolveRank(person(p)).name, 'moderator', 'granted rank above wins');
    rankStore.removeStoredRank(who(p));
});

test('.rank wipe: confirm code, everyone below creator becomes user, XP ranks paused', async () => {
    const actor2 = { rank: resolveRank(person(CREATOR2)), person: msg('', CREATOR2) };
    await service.changeRank(actor2, who('212666000009'), 'owner');
    overrides.addException('allow', 'ping', who('212666000008'));
    const p = '212677700001';
    assert.equal(resolveRank(person(p)).name, 'vip');
    assert.match(await run('.rank wipe', '212666000009'), /Only a/);
    const prompt = await run('.rank wipe', CREATOR2);
    const code = prompt.match(/wipe (\d{4})/)[1];
    assert.match(await run('.rank wipe 0000', CREATOR2), /Confirm within 60s/);
    const fresh = sock.sent.at(-1).content.text.match(/wipe (\d{4})/)[1];
    assert.notEqual(fresh, undefined);
    assert.match(await run(`.rank wipe ${fresh}`, CREATOR2), /RANKS WIPED/);
    assert.equal(rankOfTarget(who('212666000009')).name, 'user');
    assert.equal(rankOfTarget(who('212666000001')).name, 'user');
    assert.equal(overrides.isAllowed('ping', who('212666000008')), false);
    assert.equal(resolveRank(person(p)).name, 'user', 'XP ranks paused');
    assert.equal(resolveRank(person(CREATOR2)).name, 'creator');
    assert.equal(resolveRank({ ...person(BOT), fromMe: true }).name, 'creator');
    assert.ok(code);
});

test('staff XP: creators give any amount (even earned), moderators pay from a big season wallet', async () => {
    const mod = '212666100001';
    const r = '212666100002';
    rankStore.setStoredRank(who(mod), 'moderator');
    assert.match(await run(`.xp give ${r} 5000 earned`, CREATOR2), /received 5000 XP \(earned\)/);
    assert.equal(xp.getXpAccount(who(r)).earned >= 5000, true);
    assert.match(await run(`.xp give ${r} 100 earned`, mod), /Only a/);
    assert.match(await run(`.xp give ${r} 15000`, mod), /received 15000 XP/);
    assert.equal(xp.getXpAccount(who(mod)).wallet, 5000, '20000 season wallet minus the gift');
    assert.match(await run(`.xp give ${r} 6000`, mod), /Not enough XP/);
    assert.match(await run(`.xp give ${r} 10`, r), /moderator/i);
    assert.match(await run('.xp', CREATOR2), /infinite/);
    rankStore.removeStoredRank(who(mod));
});
