import config from '../config/config.js';
import { addCoins, getAccount, rewardWin } from '../systems/economy/economyStore.js';
import { sendButtons } from '../systems/menus/interactiveMenu.js';
import { resolveIdentity } from '../systems/identity/identityResolver.js';
import {
    LIMITS, POINTS, STAKE, finalRanking, prizeShares, fuseSeconds, parseStake, passBlock, potShares, prizePool, prizesFor, randomOf
} from '../systems/games/bomb/engine.js';

/**
 * 💣 القنبلة الموقوتة — a hot-potato game for one group.
 *
 * Players join in the group; once the host starts, the bot mentions everyone and hands the bomb
 * to a random player. The holder passes it by mentioning another player (or replying to their
 * message). If the fuse runs out, the bomb explodes, the holder is out, and a random survivor
 * gets a new bomb with a shorter fuse. The last one standing wins; the top places share a prize.
 * The identity system matches numbers and LIDs, so mentions reach the right person either way.
 */

const P = config.bot.prefix;
const CMD = 'bomb';
const SEC = 1000;
const LOBBY_MS = 10 * 60 * SEC;
const WARN_AT = 5; // seconds left when the holder is warned
const TITLE = '💣 القنبلة الموقوتة';

const games = new Map(); // group chat → game

// ── Helpers ──────────────────────────────────────────────────────────────

const digits = (v) => String(v || '').replace(/\D/g, '');
const keysOf = (m) => [...new Set([m.senderNumber, m.senderLid, m.identity?.number, m.identity?.lid].map(digits).filter(Boolean))];
const frame = (lines) => [`*${TITLE}*`, '━━━━━━━━━━━━', ...lines.filter((l) => l !== null && l !== undefined)].join('\n');
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const tag = (game, id) => `@${game.mentionJid[id].split('@')[0]}`;
const mentionsOf = (game, ids = game.order) => ids.map((id) => game.mentionJid[id]);
const say = (game, lines, mentions = []) => game.sock.sendMessage(game.chat, { text: frame(lines), mentions }).catch(() => null);
const MEDALS = ['🥇', '🥈', '🥉'];

const EXPLOSIONS = [
    '💥 بووووم! انفجرت القنبلة في يد {p}.',
    '💥 دوّى انفجار هائل… لم يلحق {p} أن يتخلص منها.',
    '💥 تأخر {p} ثانية واحدة… وكانت كافية.',
    '💥 تطاير الدخان في كل مكان، وحين انقشع لم يبقَ من {p} إلا حذاؤه.'
];
const PASSES = [
    '🔁 رمى {from} القنبلة إلى {to}!',
    '🔁 تخلص {from} منها بسرعة… أصبحت الآن مع {to}!',
    '🔁 {from} ← {to}: القنبلة تنتقل والعداد يدق!',
    '🔁 بلمح البصر، صارت القنبلة في يد {to}.'
];
const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

const playerFor = (game, keys) => {
    for (const k of keys) if (game.byKey[k]) return game.byKey[k];
    return null;
};
const findPlayer = (game, message) => playerFor(game, keysOf(message));

/** A mentioned JID (PN or LID) → player id, through the identity system. */
const resolveMention = async (sock, game, jid) => {
    const direct = game.order.find((id) => game.mentionJid[id] === jid);
    if (direct) return direct;
    const who = await resolveIdentity(sock, jid).catch(() => null);
    return playerFor(game, [digits(who?.number), digits(who?.lid), digits(jid.split('@')[0])].filter(Boolean));
};

/** Who the holder is aiming at: the first mention, else the author of the replied message (never the bot). */
const targetOf = (sock, message) => {
    const bot = digits(String(sock.user?.id || '').split('@')[0].split(':')[0]);
    const botLid = digits(String(sock.user?.lid || '').split('@')[0].split(':')[0]);
    const isBot = (jid) => {
        const d = digits(String(jid).split('@')[0].split(':')[0]);
        return Boolean(d) && (d === bot || d === botLid);
    };
    return (message.mentions || []).find((j) => !isBot(j)) || (message.quoted?.sender && !isBot(message.quoted.sender) ? message.quoted.sender : null);
};

const clearTimers = (game) => {
    clearTimeout(game.timer);
    clearTimeout(game.warnTimer);
    game.timer = game.warnTimer = null;
};

const destroy = (game) => {
    clearTimers(game);
    clearTimeout(game.lobbyTimer);
    games.delete(game.chat);
};

// ── Stakes ───────────────────────────────────────────────────────────────

const balanceOf = (who) => getAccount(who)?.coins || 0;
const pot = (game) => Object.values(game.paid).reduce((a, b) => a + b, 0);

/** Takes the stake from a joining player. Returns false (and says why) when they cannot pay. */
const chargeStake = async (game, who, message) => {
    if (!game.stake) return true;
    const balance = balanceOf(who);
    if (balance < game.stake) {
        await message.reply(frame([`💸 رهان هذه اللعبة ${game.stake} عملة، ورصيدك ${balance} فقط.`]));
        return false;
    }
    addCoins(who, -game.stake);
    return true;
};

const refund = (game, id) => {
    const amount = game.paid[id] || 0;
    if (amount) addCoins(game.who[id], amount);
    delete game.paid[id];
    return amount;
};

const refundAll = (game) => {
    let total = 0;
    for (const id of Object.keys(game.paid)) total += refund(game, id);
    return total;
};

/** Ends a game that never finished: every stake goes back to its owner. */
const abort = async (game, lines) => {
    const total = refundAll(game);
    await say(game, [...lines, total ? `💸 أُعيدت الرهانات (${total} عملة) إلى أصحابها.` : null]);
    destroy(game);
};

// ── Lobby ────────────────────────────────────────────────────────────────

const lobbyCard = (game, intro = false) => {
    const body = frame([
        intro ? 'قنبلة موقوتة تنتقل من يد إلى يد… ومن تنفجر عنده يخرج. آخر من يبقى يفوز بالجائزة الكبرى!' : null,
        intro ? '' : null,
        game.stake ? `💰 الرهان: ${game.stake} عملة لكل لاعب — المجمّع الآن: ${pot(game)} عملة` : '🆓 لعبة بلا رهان (الجائزة على البوت)',
        '',
        `👥 المشاركون (${game.order.length}/${LIMITS.max}):`,
        ...(game.order.length ? game.order.map((id, i) => `${i + 1}. ${tag(game, id)}`) : ['— لا أحد بعد —']),
        '',
        `✋ للانضمام: اضغط «انضم» أو اكتب ${P}${CMD} join`,
        `▶️ يبدأ المضيف عند اكتمال ${LIMITS.min} لاعبين على الأقل.`
    ]);
    return sendButtons(game.sock, game.chat, {
        body,
        footer: 'NEO BOT',
        buttons: [
            { type: 'reply', text: '✋ انضم', id: `${CMD}:join` },
            { type: 'reply', text: '▶️ ابدأ', id: `${CMD}:start` },
            { type: 'reply', text: '❌ إلغاء', id: `${CMD}:cancel` }
        ]
    }, { mentions: mentionsOf(game), fallbackText: `${body}\n\n${P}${CMD} join · ${P}${CMD} start · ${P}${CMD} end` }).catch(() => say(game, [body]));
};

const identify = async (sock, message) => {
    const id = message.identity?.isResolved ? message.identity : await resolveIdentity(sock, {
        jid: message.sender, senderNumber: message.senderNumber, senderLid: message.senderLid,
        participantAlt: message.raw?.key?.participantAlt
    }).catch(() => null);
    return { number: digits(id?.number || message.senderNumber), lid: digits(id?.lid || message.senderLid) };
};

const addPlayer = async (game, sock, message, { quiet = false } = {}) => {
    if (game.phase !== 'lobby') return message.reply(frame(['⛔ بدأت اللعبة بالفعل. انتظر الجولة القادمة.']));
    if (findPlayer(game, message)) return quiet ? null : message.reply(frame(['✅ أنت مشارك بالفعل.']));
    if (game.order.length >= LIMITS.max) return message.reply(frame([`🚫 اكتمل العدد (${LIMITS.max}).`]));
    const who = await identify(sock, message);
    const keys = [...new Set([who.number, who.lid, ...keysOf(message)].filter(Boolean))];
    if (!keys.length) return message.reply(frame(['تعذر التعرف على رقمك. أعد المحاولة.']));
    if (findPlayer(game, { senderNumber: who.number, senderLid: who.lid })) return null;
    if (game.joining.has(keys[0])) return null; // a double tap while the first join is still running
    game.joining.add(keys[0]);
    try {
        if (!(await chargeStake(game, who, message))) return null;
    } finally {
        game.joining.delete(keys[0]);
    }
    if (game.phase !== 'lobby') { addCoins(who, game.stake); return null; }
    const id = keys[0];
    game.order.push(id);
    game.names[id] = (message.pushName || `لاعب ${game.order.length}`).slice(0, 20);
    game.who[id] = { number: who.number, lid: who.lid };
    game.mentionJid[id] = message.sender;
    game.points[id] = 0;
    game.passes[id] = 0;
    if (game.stake) game.paid[id] = game.stake;
    for (const k of keys) game.byKey[k] = id;
    if (quiet) return null;
    return say(game, [
        `✋ انضم ${tag(game, id)} (${game.order.length}/${LIMITS.max}).`,
        game.stake ? `💰 المجمّع: ${pot(game)} عملة` : null,
        `👥 ${game.order.map((p) => tag(game, p)).join(' ')}`
    ], mentionsOf(game));
};

const createGame = async (sock, message, args = []) => {
    if (!message.isGroup) return message.reply(frame(['هذه اللعبة للمجموعات فقط.']));
    if (games.has(message.chat)) return message.reply(frame([`توجد لعبة قائمة هنا. ${P}${CMD} status`]));
    const stake = parseStake(args.join(' '));
    if (stake === null) return message.reply(frame([`💰 الرهان من ${STAKE.min} إلى ${STAKE.max} عملة. مثال: ${P}${CMD} new 100`]));
    const game = {
        sock, chat: message.chat, phase: 'lobby', hostKeys: keysOf(message), stake, paid: {}, joining: new Set(),
        order: [], names: {}, who: {}, mentionJid: {}, byKey: {}, points: {}, passes: {},
        alive: [], out: [], holder: null, lastFrom: null, timer: null, warnTimer: null, deadline: 0
    };
    games.set(game.chat, game);
    game.lobbyTimer = setTimeout(async () => {
        if (game.phase !== 'lobby') return;
        await abort(game, ['⏰ أُغلقت الردهة لعدم البدء خلال 10 دقائق.']);
    }, LOBBY_MS);
    game.lobbyTimer.unref?.();
    await addPlayer(game, sock, message, { quiet: true });
    if (!game.order.length) { destroy(game); return null; } // the host could not cover the stake
    return lobbyCard(game, true);
};

const isHost = (game, message) => keysOf(message).some((k) => game.hostKeys.includes(k));

// ── Play ─────────────────────────────────────────────────────────────────

const startGame = async (game, message, access) => {
    if (game.phase !== 'lobby') return message.reply(frame(['اللعبة بدأت بالفعل.']));
    const admin = access?.isOwner || (await access?.isAdmin?.().catch(() => false));
    if (!isHost(game, message) && !admin) return message.reply(frame(['المضيف (أو مشرف) وحده يبدأ اللعبة.']));
    if (game.order.length < LIMITS.min) return message.reply(frame([`نحتاج ${LIMITS.min} لاعبين على الأقل (الآن ${game.order.length}).`]));
    clearTimeout(game.lobbyTimer);
    game.phase = 'play';
    game.alive = [...game.order];
    await say(game, [
        `🎬 بدأت اللعبة بـ ${game.order.length} لاعبين!`,
        `👥 ${game.order.map((id) => tag(game, id)).join(' ')}`,
        '',
        '📜 القواعد:',
        '• من معه القنبلة يمررها بمنشن لاعب مشارك (أو بالرد على رسالته).',
        '• لا يجوز إعادتها فوراً لمن أعطاك إياها ما دام في اللعبة أكثر من لاعبَين.',
        '• إذا انتهى الوقت انفجرت فيمن يحملها وخرج من اللعبة.',
        '• كلما قلّ العدد قصر الفتيل. آخر من يبقى يفوز.'
    ], mentionsOf(game));
    return giveBomb(game, randomOf(game.alive), null, 'start');
};

/** Hands the bomb to `to` and lights a fresh fuse (sized for the players left). */
const giveBomb = async (game, to, from, how) => {
    clearTimers(game);
    game.holder = to;
    game.lastFrom = from;
    const seconds = fuseSeconds(game.alive.length);
    game.deadline = Date.now() + seconds * SEC;
    const lines = how === 'pass'
        ? [fill(pick(PASSES), { from: tag(game, from), to: tag(game, to) })]
        : [how === 'start' ? `🎯 وقعت القنبلة عشوائياً في يد ${tag(game, to)}!` : `🎯 قنبلة جديدة… هذه المرة في يد ${tag(game, to)}!`];
    lines.push(`⏱️ أمامك ${seconds} ثانية لتمريرها بمنشن لاعب آخر.`);
    const mentions = [game.mentionJid[to]];
    if (from) mentions.push(game.mentionJid[from]);
    // Arm the fuse before sending, so a slow send never steals the holder's time.
    const holdToken = Symbol('hold');
    game.holdToken = holdToken;
    game.timer = setTimeout(() => game.holdToken === holdToken && explode(game), seconds * SEC);
    game.timer.unref?.();
    if (seconds > WARN_AT + 5) {
        game.warnTimer = setTimeout(() => {
            if (game.holdToken === holdToken && game.phase === 'play') say(game, [`⏳ ${WARN_AT} ثوانٍ فقط يا ${tag(game, to)}! تخلص منها!`], [game.mentionJid[to]]);
        }, (seconds - WARN_AT) * SEC);
        game.warnTimer.unref?.();
    }
    await say(game, lines, mentions);
};

const explode = async (game) => {
    if (game.phase !== 'play') return;
    const victim = game.holder;
    game.holdToken = null;
    clearTimers(game);
    game.alive = game.alive.filter((id) => id !== victim);
    game.out.push(victim);
    for (const id of game.alive) game.points[id] += POINTS.survive;
    const lines = [fill(pick(EXPLOSIONS), { p: tag(game, victim) }), `☠️ خرج من اللعبة. بقي ${game.alive.length}.`];
    if (game.alive.length <= 1) {
        await say(game, lines, [game.mentionJid[victim]]);
        return finish(game);
    }
    lines.push(`🔥 الفتيل التالي: ${fuseSeconds(game.alive.length)} ثانية.`);
    await say(game, lines, [game.mentionJid[victim]]);
    return giveBomb(game, randomOf(game.alive), null, 'new');
};

const REASONS = {
    stranger: (t) => `🚫 ${t} ليس مشاركاً في اللعبة! مرّرها لأحد المشاركين.`,
    self: () => '🙃 لا يمكنك تمريرها لنفسك!',
    out: (t) => `🚫 ${t} خرج من اللعبة. اختر لاعباً ما زال فيها.`,
    back: (t) => `↩️ لا يجوز إعادتها فوراً إلى ${t}! اختر شخصاً آخر.`
};

/** The holder tries to pass to `targetJid`. Returns true when the bomb moved. */
const tryPass = async (game, sock, message, targetJid) => {
    const from = findPlayer(game, message);
    if (game.phase !== 'play' || !from || from !== game.holder) return false;
    const to = await resolveMention(sock, game, targetJid);
    if (game.holder !== from || game.phase !== 'play') return false; // the fuse went off meanwhile
    const reason = passBlock({ alive: game.alive, from, to, lastFrom: game.lastFrom, isPlayer: Boolean(to) });
    if (reason) {
        const who = to ? tag(game, to) : `@${targetJid.split('@')[0]}`;
        await message.reply({ text: frame([REASONS[reason](who)]), mentions: [targetJid] }).catch(() => null);
        return false;
    }
    game.passes[from] += 1;
    game.points[from] += POINTS.pass;
    await giveBomb(game, to, from, 'pass');
    return true;
};

const finish = async (game) => {
    game.phase = 'over';
    clearTimers(game);
    const winner = game.alive[0];
    if (winner) game.points[winner] += POINTS.win;
    const ranking = finalRanking(game.alive, game.out);
    const prizes = prizesFor(ranking);
    // Anti-farming: the bot's own prize needs a real game, at least one pass per player.
    const totalPasses = Object.values(game.passes).reduce((a, b) => a + b, 0);
    const earned = totalPasses >= ranking.length;
    if (!earned) for (const p of prizes) { p.coins = 0; p.xp = 0; }
    const stakes = pot(game);
    const potPrizes = potShares(stakes, ranking);
    for (const p of prizes) p.coins += potPrizes[p.id] || 0;
    for (const [id, coins] of Object.entries(potPrizes)) if (!prizes.some((p) => p.id === id)) prizes.push({ id, coins, xp: 0 });
    const prizeOf = Object.fromEntries(prizes.map((p) => [p.id, p]));
    const lines = [
        `🏆 الفائز: ${tag(game, winner)}! نجا من كل الانفجارات.`,
        '',
        '📊 الترتيب النهائي:',
        ...ranking.map((id, i) => {
            const medal = MEDALS[i] || `${i + 1}.`;
            const prize = prizeOf[id]?.coins ? ` · 💰 ${prizeOf[id].coins} عملة + ${prizeOf[id].xp} XP` : '';
            return `${medal} ${tag(game, id)} — ${game.points[id]} نقطة (${game.passes[id]} تمريرة)${prize}`;
        }),
        '',
        stakes ? `💰 مجمّع الرهانات: ${stakes} عملة، يُضاف إلى جائزة البوت.` : null,
        earned
            ? `🎁 جائزة البوت: ${prizePool(ranking.length).coins} عملة، تُقسم على ${['الفائز وحده', 'الأول والثاني', 'المراكز الثلاثة الأولى'][prizeShares(ranking.length).length - 1]}.`
            : `🎁 لا جائزة من البوت: التمريرات (${totalPasses}) أقل من عدد اللاعبين (${ranking.length}).`,
        `🔁 لعبة جديدة؟ ${P}${CMD} new`
    ];
    for (const p of prizes) {
        try { rewardWin(game.who[p.id], { coins: p.coins, xp: p.xp, name: game.names[p.id] }); } catch { /* rewards never break the game */ }
    }
    game.paid = {}; // the pot is paid out: nothing left to refund
    await say(game, lines, mentionsOf(game, ranking));
    destroy(game);
};

const leave = async (game, message) => {
    const id = findPlayer(game, message);
    if (!id) return message.reply(frame(['لست مشاركاً في هذه اللعبة.']));
    if (game.phase === 'lobby') {
        const back = refund(game, id);
        game.order = game.order.filter((p) => p !== id);
        for (const k of Object.keys(game.byKey)) if (game.byKey[k] === id) delete game.byKey[k];
        return say(game, [
            `👋 غادر ${tag(game, id)} الردهة (${game.order.length}/${LIMITS.max}).`,
            back ? `💸 أُعيد إليه رهانه (${back} عملة).` : null
        ], [game.mentionJid[id]]);
    }
    if (!game.alive.includes(id)) return message.reply(frame(['أنت خارج اللعبة بالفعل.']));
    const wasHolder = game.holder === id;
    if (wasHolder) { game.holdToken = null; clearTimers(game); }
    game.alive = game.alive.filter((p) => p !== id);
    game.out.push(id);
    await say(game, [
        `🏳️ انسحب ${tag(game, id)} من اللعبة. بقي ${game.alive.length}.`,
        game.paid[id] ? '💰 رهانه يبقى في المجمّع.' : null
    ], [game.mentionJid[id]]);
    if (game.alive.length <= 1) return finish(game);
    if (wasHolder) return giveBomb(game, randomOf(game.alive), null, 'new');
    return null;
};

const status = (game) => {
    if (game.phase === 'lobby') return lobbyCard(game);
    const left = Math.max(0, Math.ceil((game.deadline - Date.now()) / SEC));
    return say(game, [
        `💣 القنبلة مع ${tag(game, game.holder)} — بقي ${left} ثانية.`,
        game.stake ? `💰 المجمّع: ${pot(game)} عملة` : null,
        `🟢 في اللعبة (${game.alive.length}): ${game.alive.map((id) => tag(game, id)).join(' ')}`,
        game.out.length ? `☠️ خرجوا: ${game.out.map((id) => tag(game, id)).join(' ')}` : null
    ], mentionsOf(game));
};

const HELP = frame([
    `${P}${CMD} new — افتح ردهة بلا رهان`,
    `${P}${CMD} new 100 — افتح ردهة برهان 100 عملة على كل لاعب`,
    `${P}${CMD} join — انضم`,
    `${P}${CMD} start — ابدأ (المضيف أو مشرف)`,
    `${P}${CMD} status — من يحمل القنبلة والوقت المتبقي`,
    `${P}${CMD} leave — انسحب`,
    `${P}${CMD} end — أنهِ اللعبة (المضيف أو مشرف)`,
    '',
    `💰 الرهان من ${STAKE.min} إلى ${STAKE.max} عملة: يُخصم عند الانضمام، ويُعاد عند المغادرة قبل البدء أو الإلغاء، ويُقسم المجمّع على الفائزين.`,
    '💣 لتمرير القنبلة: اكتب أي رسالة فيها منشن لاعب مشارك، أو رد على رسالته.',
    `⏱️ الفتيل: ${fuseSeconds(13)} ثانية مع 13 لاعباً فأكثر، وينزل حتى ${fuseSeconds(2)} ثانية مع آخر لاعبَين.`
]);

// ── Entry points ─────────────────────────────────────────────────────────

const SUBS = {
    new: 'new', create: 'new', جديد: 'new', جديدة: 'new',
    join: 'join', انضم: 'join', دخول: 'join',
    start: 'start', ابدأ: 'start', ابدا: 'start',
    status: 'status', حالة: 'status',
    leave: 'leave', غادر: 'leave', انسحب: 'leave',
    end: 'end', stop: 'end', إنهاء: 'end', انهاء: 'end',
    pass: 'pass', مرر: 'pass', help: 'help', مساعدة: 'help'
};

const execute = async (sock, message, args, ctx = {}) => {
    const sub = SUBS[(args[0] || '').toLowerCase()] || (/[0-9٠-٩۰-۹]/.test(args[0] || '') ? 'stake' : args[0] ? 'help' : null);
    const game = games.get(message.chat);
    if (game) game.sock = sock;
    if (!sub) return game ? status(game) : createGame(sock, message);
    if (sub === 'stake') return game ? status(game) : createGame(sock, message, args);
    if (sub === 'help') return message.reply(HELP);
    if (sub === 'new') return createGame(sock, message, args.slice(1));
    if (!message.isGroup) return message.reply(frame(['هذه اللعبة للمجموعات فقط.']));
    if (!game) return message.reply(frame([`لا توجد لعبة هنا. افتح واحدة: ${P}${CMD} new`]));
    switch (sub) {
        case 'join': return addPlayer(game, sock, message);
        case 'start': return startGame(game, message, ctx.access);
        case 'status': return status(game);
        case 'leave': return leave(game, message);
        case 'pass': {
            const target = targetOf(sock, message);
            return target ? tryPass(game, sock, message, target) : message.reply(frame(['منشن اللاعب الذي تريد إعطاءه القنبلة.']));
        }
        case 'end': {
            const admin = ctx.access?.isOwner || (await ctx.access?.isAdmin?.().catch(() => false));
            if (!isHost(game, message) && !admin) return message.reply(frame(['المضيف (أو مشرف) وحده ينهي اللعبة.']));
            return abort(game, ['🛑 أُوقفت اللعبة وأُبطلت القنبلة.']);
        }
    }
};

const onSelect = async (sock, message, parts, ctx = {}) => {
    const game = games.get(message.chat);
    if (!game) return message.reply(frame(['انتهت هذه اللعبة.']));
    game.sock = sock;
    const [action] = parts;
    if (action === 'join') return addPlayer(game, sock, message);
    if (action === 'start') return startGame(game, message, ctx.access);
    if (action === 'cancel') {
        if (game.phase !== 'lobby') return null;
        if (!isHost(game, message)) return message.reply(frame(['المضيف وحده يلغي الردهة.']));
        return abort(game, ['🛑 أُلغيت الردهة.']);
    }
    return null;
};

/** Any group message from the holder that mentions someone (or replies to someone) passes the bomb. */
const onMessage = async ({ sock, message }, api) => {
    if (!message.isGroup || message.fromMe || message.selectionId) return;
    const game = games.get(message.chat);
    if (!game || game.phase !== 'play') return;
    if (message.text?.startsWith(P)) return; // `.bomb pass @x` goes through execute
    const from = findPlayer(game, message);
    if (!from || from !== game.holder) return;
    const target = targetOf(sock, message);
    if (!target) return;
    if (api && !api.allows(sock, message)) return;
    game.sock = sock;
    await tryPass(game, sock, message, target);
};

export const _internals = { games, createGame, addPlayer, startGame, tryPass, explode, finish, execute, onSelect, onMessage, destroy };

export default {
    name: 'bomb',
    version: config.bot.version,
    author: 'NEO BOT',
    description: 'القنبلة الموقوتة: لعبة جماعية يمرر فيها اللاعبون قنبلة بالمنشن قبل أن تنفجر.',
    commands: [
        {
            name: CMD,
            aliases: ['قنبلة', 'القنبلة', 'bombgame', 'hotpotato'],
            category: 'games',
            description: 'القنبلة الموقوتة: مرّر القنبلة بالمنشن قبل أن تنفجر. آخر من يبقى يفوز.',
            usage: 'new [رهان] | join | start | status | leave | end',
            examples: ['new', 'new 100', 'join', 'start'],
            permission: 'public',
            scope: 'group',
            cooldown: 1,
            execute,
            onSelect
        }
    ],
    hooks: { message: onMessage },
    async onUnload() {
        for (const game of [...games.values()]) { refundAll(game); destroy(game); }
    }
};
