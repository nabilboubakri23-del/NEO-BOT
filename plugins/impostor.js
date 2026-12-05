import config from '../config/config.js';
import { rewardWin } from '../systems/economy/economyStore.js';
import { sendButtons, sendListMenu } from '../systems/menus/interactiveMenu.js';
import {
    LIMITS, MODES, ROLES, ROLE_INFO, SABOTAGES, TASKS_PER_ROUND, REACTOR_TASKS,
    alivePlayers, aliveImpostors, checkTaskAnswer, checkWin, impostors, isAlive, leaksWord,
    makeTask, normalize, progressBar, resolveNight, roleOf, sameWord, setupGame, shuffle,
    tallyVotes, team, winnersOf, wordFor
} from '../systems/games/impostor/engine.js';
import { playerStats, recordGame, topPlayers } from '../systems/games/impostor/stats.js';
import { NARRATOR, line } from '../systems/games/impostor/story.js';
import { resolveIdentity } from '../systems/identity/identityResolver.js';

/**
 * 🚀 سفينة الظلال — Impostor × Among Us, one game per group.
 *
 * Lobby and joining happen in the group (the bot mentions every player); the identity system
 * resolves each player's number and LID so DMs and mentions reach the right person. Each round:
 *   1. clues      every living player, in turn, sends a one-to-three word clue in the group
 *   2. discussion tasks (DM mini puzzles fill the ship's task bar) and impostor sabotages
 *   3. vote       interactive list in the group (in private during a blackout)
 *   4. night      impostors kill, the medic protects, the detective inspects (classic mode)
 * Extras: task-bar victory, one-shot word guess for impostors, three sabotages,
 * jester, emergency vote, "undercover" mode, lifetime stats and coin/XP rewards.
 */

const P = config.bot.prefix;
const CMD = 'impostor';
const SEC = 1000;
const TIME = Object.freeze({ lobby: 10 * 60 * SEC, clue: 40 * SEC, discuss: 75 * SEC, vote: 45 * SEC, night: 40 * SEC, reactor: 90 * SEC, task: 30 * SEC });
const PRIZE = Object.freeze({ win: { coins: 80, xp: 150 }, jester: { coins: 150, xp: 250 } });
const TITLE = '🚀 سفينة الظلال';

const games = new Map(); // group chat → game
const byCode = new Map(); // code → group chat
const byKey = new Map(); // person key (number or LID) → { chat, id }

// ── Identity helpers ─────────────────────────────────────────────────────

const digits = (v) => String(v || '').replace(/\D/g, '');
const keysOf = (m) => [...new Set([m.senderNumber, m.senderLid, m.identity?.number, m.identity?.lid].map(digits).filter(Boolean))];
const findPlayer = (m) => {
    for (const k of keysOf(m)) {
        const hit = byKey.get(k);
        if (hit && games.get(hit.chat)?.names[hit.id] !== undefined) return { game: games.get(hit.chat), id: hit.id };
    }
    return null;
};
const tag = (game, id) => `@${game.mentionJid[id].split('@')[0]}`;
const nameOf = (game, id) => game.names[id];
const allMentions = (game) => game.order.map((id) => game.mentionJid[id]);
const newCode = () => {
    let code;
    do code = String(Math.floor(1000 + Math.random() * 9000));
    while (byCode.has(code));
    return code;
};

// ── Sending ──────────────────────────────────────────────────────────────

const frame = (title, lines) => [`*${title}*`, '━━━━━━━━━━━━', ...lines.filter((l) => l !== null && l !== undefined)].join('\n');

const say = (game, lines, mentions = []) =>
    game.sock.sendMessage(game.chat, { text: frame(TITLE, lines), mentions }).catch(() => null);

const dm = async (game, id, lines) => {
    try {
        await game.sock.sendMessage(game.dm[id], { text: frame(TITLE, lines) });
        return true;
    } catch {
        return false;
    }
};

const dmList = (game, id, menu, fallback) =>
    sendListMenu(game.sock, game.dm[id], menu, { fallbackText: frame(TITLE, fallback) }).catch(() => null);

// ── Timers ───────────────────────────────────────────────────────────────

const clearTimer = (game, name = 'phase') => {
    clearTimeout(game.timers[name]);
    delete game.timers[name];
};

/** Runs `fn` after `ms` unless the phase changed in between. */
const schedule = (game, ms, fn, name = 'phase') => {
    clearTimer(game, name);
    const token = game.token;
    game.timers[name] = setTimeout(() => {
        if (games.get(game.chat) !== game) return;
        if (name === 'phase' && token !== game.token) return;
        Promise.resolve(fn()).catch(() => {});
    }, ms);
    game.timers[name].unref?.();
};

const enter = (game, phase) => {
    game.phase = phase;
    game.token += 1;
};

// ── Lobby ────────────────────────────────────────────────────────────────

const lobbyCard = (game, intro = false) => {
    const body = frame(TITLE, [
        intro ? `${NARRATOR}: ${line('lobby')}` : null,
        intro ? '' : null,
        `🎮 الردهة مفتوحة — النمط: ${game.mode === MODES.undercover ? '🎭 المتخفي (الدخيل لا يعلم أنه دخيل)' : '🔪 الكلاسيكي (قتل ليلي وتخريب)'}`,
        '',
        `👥 الطاقم (${game.order.length}/${LIMITS.max}):`,
        ...(game.order.length ? game.order.map((id, i) => `${i + 1}. ${tag(game, id)}`) : ['— لا أحد بعد —']),
        '',
        `✋ للانضمام: اضغط «انضم» أو اكتب ${P}${CMD} join`,
        `▶️ يبدأ المضيف عند اكتمال ${LIMITS.min} لاعبين على الأقل.`
    ]);
    return sendButtons(game.sock, game.chat, {
        body,
        footer: 'Impostor × Among Us',
        mentions: allMentions(game),
        buttons: [
            { type: 'reply', text: '✋ انضم', id: `${CMD}:join:${game.code}` },
            { type: 'reply', text: '▶️ ابدأ الرحلة', id: `${CMD}:start:${game.code}` },
            { type: 'reply', text: '❌ إلغاء', id: `${CMD}:cancel:${game.code}` }
        ]
    }, { fallbackText: `${body}\n\n${P}${CMD} join · ${P}${CMD} start · ${P}${CMD} end` }).catch(() => say(game, [body]));
};

/** The player's identity through the identity system: number, LID, and the JIDs to reach them. */
const identify = async (sock, message) => {
    const id = message.identity?.isResolved ? message.identity : await resolveIdentity(sock, {
        jid: message.sender,
        senderNumber: message.senderNumber,
        senderLid: message.senderLid,
        participantAlt: message.raw?.key?.participantAlt
    }).catch(() => null);
    return {
        number: digits(id?.number || message.senderNumber),
        lid: digits(id?.lid || message.senderLid),
        pnJid: id?.pnJid || null,
        lidJid: id?.lidJid || null
    };
};

const createGame = async (sock, message, args) => {
    if (!message.isGroup) return message.reply(frame(TITLE, ['أنشئ الردهة من داخل مجموعة.']));
    if (games.has(message.chat)) return message.reply(frame(TITLE, [`توجد لعبة قائمة هنا. ${P}${CMD} status`]));
    if (findPlayer(message)) return message.reply(frame(TITLE, ['أنت مسجل في لعبة أخرى.']));
    const mode = /خفي|متخفي|undercover|uc/i.test(args.join(' ')) ? MODES.undercover : MODES.classic;
    const game = {
        sock, chat: message.chat, code: newCode(), mode, phase: 'lobby', token: 0, timers: {},
        host: null, hostKeys: keysOf(message),
        order: [], names: {}, who: {}, dm: {}, mentionJid: {}, clues: [], votes: {}, night: {},
        pendingTask: {}, roundTasks: {}, emergencyUsed: {}, sabotageNext: null, reactor: null
    };
    games.set(game.chat, game);
    byCode.set(game.code, game.chat);
    schedule(game, TIME.lobby, async () => {
        await say(game, ['⏰ أُغلقت الردهة لعدم البدء خلال 10 دقائق.']);
        destroy(game);
    });
    await addPlayer(game, sock, message, { quiet: true });
    await lobbyCard(game, true);
};

const isHost = (game, m) => keysOf(m).some((k) => game.hostKeys.includes(k));

const addPlayer = async (game, sock, message, { quiet = false } = {}) => {
    if (game.phase !== 'lobby') return message.reply(frame(TITLE, ['⛔ أقلعت السفينة بالفعل. انتظر الرحلة القادمة.']));
    const already = findPlayer(message);
    if (already) {
        return message.reply(frame(TITLE, [already.game === game ? '✅ أنت على متن السفينة بالفعل.' : 'أنت مسجل في لعبة في مجموعة أخرى.']));
    }
    if (game.order.length >= LIMITS.max) return message.reply(frame(TITLE, [`🚫 امتلأت السفينة (${LIMITS.max}).`]));
    const who = await identify(sock, message);
    const keys = [...new Set([who.number, who.lid, ...keysOf(message)].filter(Boolean))];
    if (!keys.length) return message.reply(frame(TITLE, ['تعذر التعرف على رقمك. أعد المحاولة.']));
    const id = keys[0];
    let name = (message.pushName || `رائد ${game.order.length + 1}`).slice(0, 20);
    if (game.order.some((p) => normalize(game.names[p]) === normalize(name))) name = `${name} ${game.order.length + 1}`;
    game.order.push(id);
    game.names[id] = name;
    game.who[id] = { number: who.number, lid: who.lid };
    // Mention with the JID the group itself uses for this member; DM the phone JID when known.
    game.mentionJid[id] = message.sender || who.pnJid || who.lidJid;
    game.dm[id] = who.pnJid || who.lidJid || message.sender;
    for (const k of keys) byKey.set(k, { chat: game.chat, id });
    if (!game.host && keys.some((k) => game.hostKeys.includes(k))) game.host = id;
    if (quiet) return;
    await say(game, [`🧑‍🚀 صعد ${tag(game, id)} إلى السفينة (${game.order.length}/${LIMITS.max}).`, `👥 ${game.order.map((p) => tag(game, p)).join(' ')}`], allMentions(game));
};

const joinGame = async (sock, message) => {
    if (!message.isGroup) return message.reply(frame(TITLE, ['🚪 الانضمام من داخل المجموعة: اكتب هناك ' + `${P}${CMD} join`]));
    const game = games.get(message.chat);
    if (!game) return message.reply(frame(TITLE, [`لا توجد ردهة. افتح واحدة: ${P}${CMD} new`]));
    game.sock = sock;
    return addPlayer(game, sock, message);
};

const leaveGame = async (message) => {
    const found = findPlayer(message);
    if (!found) return message.reply(frame(TITLE, ['لست في أي لعبة.']));
    const { game, id } = found;
    if (game.phase === 'lobby') {
        game.order = game.order.filter((p) => p !== id);
        for (const [k, v] of byKey) if (v.id === id && v.chat === game.chat) byKey.delete(k);
        delete game.names[id];
        await message.reply(frame(TITLE, ['👋 غادرت الردهة.']));
        return say(game, [`🚪 غادر لاعب الردهة (${game.order.length}/${LIMITS.max}).`]);
    }
    if (!isAlive(game, id)) return message.reply(frame(TITLE, ['أنت شبح بالفعل 👻.']));
    game.alive[id] = false;
    await say(game, [`🏃 انسحب ${tag(game, id)} من السفينة وأصبح شبحاً.`], [game.mentionJid[id]]);
    return afterDeath(game);
};

// ── Start & role cards ───────────────────────────────────────────────────

const roleLines = (game, id) => {
    const role = roleOf(game, id);
    const info = ROLE_INFO[role];
    const word = wordFor(game, id);
    const lines = [`${info.emoji} دورك: *${role === ROLES.impostor && game.mode === MODES.undercover ? ROLE_INFO.crew.name : info.name}*`, `📂 الفئة: ${game.category}`];
    if (word) lines.push(`🔑 الكلمة السرية: *${word}*`);
    else lines.push('🔑 لا تعرف الكلمة! استمع للتلميحات وتظاهر بأنك تعرفها.');
    lines.push('');
    if (role === ROLES.impostor && game.mode === MODES.classic) {
        const mates = impostors(game).filter((p) => p !== id).map((p) => nameOf(game, p));
        if (mates.length) lines.push(`🤝 شريكك: ${mates.join('، ')}`);
        lines.push('🎯 هدفك: البقاء دون كشف، والقتل ليلاً، حتى يتساوى عددكم مع الطاقم.');
        lines.push(`🧠 تخمين واحد: ${P}${CMD} guess <الكلمة> — إن أصبت فزتم فوراً، وإن أخطأت كُشفت!`);
        lines.push(`⚠️ تخريب واحد: ${P}${CMD} sabotage (كهرباء | اتصالات | مفاعل)`);
    } else if (role === ROLES.detective) {
        lines.push('🔍 كل ليلة تفحص لاعباً واحداً لتعرف إن كان مريباً.');
    } else if (role === ROLES.medic) {
        lines.push('🩺 كل ليلة تحمي لاعباً من القتل (لا تحمِ الشخص نفسه مرتين متتاليتين).');
    } else if (role === ROLES.jester) {
        lines.push('🃏 تفوز وحدك إذا طردك الطاقم بالتصويت! تصرّف بغرابة… لكن بذكاء.');
    } else {
        lines.push('🎯 هدفك: اكشف المحتال بالتصويت، أو أكمل شريط المهام.');
    }
    if (team(game, id) !== 'impostor' || game.mode === MODES.undercover) lines.push(`📋 المهام: ${P}${CMD} task (حتى ${TASKS_PER_ROUND} في كل جولة، والأشباح أيضاً).`);
    lines.push('', '💡 التلميح: كلمة إلى ثلاث كلمات، ولا تذكر الكلمة نفسها وإلا رُفض.');
    return lines;
};

const startGame = async (game, message) => {
    if (game.phase !== 'lobby') return;
    if (message && !isHost(game, message)) return message.reply(frame(TITLE, ['المضيف وحده يبدأ اللعبة.']));
    try {
        setupGame(game);
    } catch (error) {
        return say(game, [`⛔ ${error.message}`]);
    }
    clearTimer(game);
    const failed = [];
    for (const id of game.order) {
        const ok = await dm(game, id, roleLines(game, id));
        if (!ok) failed.push(id);
        else if (team(game, id) !== 'impostor' || game.mode === MODES.undercover) await sendTaskButton(game, id);
    }
    const n = game.order.length;
    await say(game, [
        `${NARRATOR}: ${line('launch', { count: n })}`,
        '',
        `🚀 الطاقم: ${game.order.map((id) => tag(game, id)).join(' ')}`,
        `🔪 المحتالون: ${aliveImpostors(game).length} · 📂 الفئة: ${game.category}`,
        `🎭 أدوار خاصة: ${game.order.map((id) => roleOf(game, id)).filter((r) => ![ROLES.crew, ROLES.impostor].includes(r)).map((r) => ROLE_INFO[r].emoji + ' ' + ROLE_INFO[r].name).join('، ') || 'لا يوجد'}`,
        `🛠️ شريط المهام: ${progressBar(game.tasksDone, game.tasksNeeded)}`,
        failed.length ? `⚠️ لم تصل البطاقة إلى: ${failed.map((id) => tag(game, id)).join(' ')} — أرسلوا للبوت ${P}${CMD} role في الخاص.` : '📩 تحقق كل لاعب من بطاقته في الخاص.'
    ], allMentions(game));
    return nextRound(game);
};

const sendTaskButton = (game, id) =>
    sendButtons(game.sock, game.dm[id], {
        body: '🛠️ ساعد السفينة: أنجز مهمة قصيرة لتملأ شريط المهام.',
        buttons: [{ type: 'reply', text: '📋 مهمة جديدة', id: `${CMD}:task:${game.code}` }]
    }, { fallbackText: `🛠️ للمهام: ${P}${CMD} task` }).catch(() => null);

// ── Round: clues ─────────────────────────────────────────────────────────

const nextRound = async (game) => {
    game.round += 1;
    game.clues = [];
    game.roundTasks = {};
    game.comms = game.sabotageNext === 'comms';
    if (game.comms) game.sabotageNext = null;
    game.turnOrder = shuffle(alivePlayers(game));
    game.turn = -1;
    enter(game, 'clues');
    await say(game, [
        line('round', { round: game.round }),
        '',
        `🔔 الجولة ${game.round} — مرحلة التلميحات`,
        game.comms ? '📡 الاتصالات مشوّشة! أرسل تلميحك للبوت في الخاص عند دورك.' : 'يكتب كل لاعب تلميحه في المجموعة عند دوره.',
        `الترتيب: ${game.turnOrder.map((id) => nameOf(game, id)).join(' ← ')}`
    ]);
    return nextTurn(game);
};

const nextTurn = async (game) => {
    game.turn += 1;
    if (game.turn >= game.turnOrder.length) return endClues(game);
    const id = game.turnOrder[game.turn];
    if (!isAlive(game, id)) return nextTurn(game);
    enter(game, 'clues');
    await say(game, [`🎙️ دورك يا ${tag(game, id)}: أرسل تلميحك (${TIME.clue / SEC} ثانية).`], [game.mentionJid[id]]);
    if (game.comms) await dm(game, id, ['📡 أرسل تلميحك هنا الآن (كلمة إلى ثلاث كلمات).']);
    const turn = game.turn;
    schedule(game, TIME.clue, async () => {
        if (!claimTurn(game, turn)) return;
        game.stats[id].silent += 1;
        game.clues.push({ id, text: '🤐 (صمت)' });
        await say(game, [`⏳ انتهى وقت ${tag(game, id)} دون تلميح… صمت مريب 🤨`], [game.mentionJid[id]]);
        return nextTurn(game);
    });
};

/** One clue (or one timeout) per turn, even when messages and the timer race each other. */
const claimTurn = (game, turn) => {
    if (game.turn !== turn || game.claimed === `${game.round}:${turn}`) return false;
    game.claimed = `${game.round}:${turn}`;
    clearTimer(game);
    return true;
};

const submitClue = async (game, id, text, message) => {
    const clean = text.trim().replace(/\s+/g, ' ');
    const words = clean.split(' ');
    if (words.length > 3 || clean.length > 40) {
        return message.reply(frame(TITLE, ['✋ التلميح من كلمة إلى ثلاث كلمات فقط (40 حرفاً كحد أقصى).']));
    }
    if (!claimTurn(game, game.turn)) return;
    // Only check against the word this player was given: rejecting an impostor's lucky guess would confirm it.
    const ownWord = wordFor(game, id);
    if (ownWord && leaksWord(clean, ownWord)) {
        game.stats[id].silent += 1;
        game.clues.push({ id, text: '⛔ (تلميح مرفوض)' });
        await say(game, [`⛔ تلميح ${tag(game, id)} كشف الكلمة فرُفض وحُذف من السجل!`], [game.mentionJid[id]]);
        return nextTurn(game);
    }
    game.clues.push({ id, text: clean, ok: true });
    if (game.comms) await message.reply(frame(TITLE, ['📡 استُلم تلميحك.']));
    else await message.react('✅').catch(() => {});
    return nextTurn(game);
};

const endClues = async (game) => {
    const lines = game.comms
        ? shuffle(game.clues).map((c) => `• ${c.text}`)
        : game.clues.map((c) => `• ${nameOf(game, c.id)}: ${c.text}`);
    await say(game, [`📝 تلميحات الجولة ${game.round}${game.comms ? ' (مجهولة المصدر 📡)' : ''}:`, ...lines]);
    return startDiscussion(game);
};

// ── Round: discussion ────────────────────────────────────────────────────

const startDiscussion = async (game) => {
    enter(game, 'discuss');
    const body = frame(TITLE, [
        `${NARRATOR}: ${line('discuss')}`,
        '',
        `💬 النقاش — ${TIME.discuss / SEC} ثانية`,
        `🛠️ المهام: ${progressBar(game.tasksDone, game.tasksNeeded)}`,
        `🚨 لكل لاعب حي «تصويت فوري» واحد في اللعبة كلها.`
    ]);
    await sendButtons(game.sock, game.chat, {
        body,
        buttons: [{ type: 'reply', text: '🚨 تصويت فوري', id: `${CMD}:emergency:${game.code}` }]
    }, { fallbackText: `${body}\n🚨 ${P}${CMD} emergency` }).catch(() => null);
    schedule(game, TIME.discuss, () => startVote(game));
};

const emergency = async (game, id, message) => {
    if (game.phase !== 'discuss') return message.reply(frame(TITLE, ['التصويت الفوري متاح أثناء النقاش فقط.']));
    if (!isAlive(game, id)) return message.reply(frame(TITLE, ['الأشباح لا يضغطون الزر 👻.']));
    if (game.emergencyUsed[id] && !isHostId(game, id)) return message.reply(frame(TITLE, ['استخدمت زرك الطارئ من قبل.']));
    game.emergencyUsed[id] = true;
    await say(game, [`🚨 ضغط ${tag(game, id)} زر الطوارئ! إلى التصويت فوراً.`], [game.mentionJid[id]]);
    return startVote(game);
};

const isHostId = (game, id) => game.host === id;

// ── Round: vote ──────────────────────────────────────────────────────────

const voteMenu = (game, title) => ({
    title,
    body: 'اختر من تظنه المحتال، أو تخطَّ التصويت. يمكنك تغيير صوتك قبل انتهاء الوقت.',
    buttonText: '🗳️ صوّت',
    sections: [{
        title: 'اللاعبون الأحياء',
        rows: [
            ...alivePlayers(game).map((id) => ({ id: `${CMD}:vote:${game.code}:${game.order.indexOf(id)}`, title: nameOf(game, id) })),
            { id: `${CMD}:vote:${game.code}:skip`, title: '⏭️ تخطي التصويت' }
        ]
    }]
});

const voteFallback = (game) => [
    '🗳️ للتصويت اكتب:',
    ...alivePlayers(game).map((id) => `${P}${CMD} vote ${game.order.indexOf(id) + 1} ← ${nameOf(game, id)}`),
    `${P}${CMD} vote skip ← تخطي`
];

const startVote = async (game) => {
    if (game.phase === 'vote' || game.phase === 'over') return;
    enter(game, 'vote');
    game.votes = {};
    game.blackout = game.sabotageNext === 'blackout';
    if (game.blackout) game.sabotageNext = null;
    if (game.blackout) {
        await say(game, [`🌑 انقطعت الكهرباء! التصويت سري في الخاص (${TIME.vote / SEC} ثانية).`]);
        for (const id of alivePlayers(game)) await dmList(game, id, voteMenu(game, '🌑 تصويت في الظلام'), voteFallback(game));
    } else {
        const menu = voteMenu(game, `🗳️ التصويت — الجولة ${game.round}`);
        await sendListMenu(game.sock, game.chat, menu, { fallbackText: frame(TITLE, voteFallback(game)) }).catch(() => null);
        await say(game, [`${NARRATOR}: ${line('vote')}`, `⏱️ أمامكم ${TIME.vote / SEC} ثانية للتصويت.`]);
    }
    schedule(game, TIME.vote, () => endVote(game));
};

const castVote = async (game, id, target, message) => {
    if (game.phase !== 'vote') return message.reply(frame(TITLE, ['لا يوجد تصويت الآن.']));
    if (!isAlive(game, id)) return message.reply(frame(TITLE, ['الأشباح لا يصوّتون 👻.']));
    let choice = 'skip';
    if (target !== 'skip') {
        const t = game.order[Number(target)];
        if (!t || !isAlive(game, t)) return message.reply(frame(TITLE, ['اختيار غير صالح.']));
        if (t === id) return message.reply(frame(TITLE, ['لا يمكنك التصويت ضد نفسك.']));
        choice = t;
    }
    const changed = game.votes[id] !== undefined;
    game.votes[id] = choice;
    if (game.blackout) await message.reply(frame(TITLE, ['🔒 سُجّل صوتك سراً.']));
    else await say(game, [`🗳️ ${nameOf(game, id)} ${changed ? 'غيّر صوته' : 'صوّت'}. (${Object.keys(game.votes).length}/${alivePlayers(game).length})`]);
    if (alivePlayers(game).every((p) => game.votes[p] !== undefined)) return endVote(game);
};

const endVote = async (game) => {
    if (game.phase !== 'vote') return;
    enter(game, 'tally');
    clearTimer(game);
    if (!game.clues.some((c) => c.ok) && !Object.keys(game.votes).length) {
        game.idleRounds = (game.idleRounds || 0) + 1;
        if (game.idleRounds >= 2) {
            await say(game, ['💤 لا أحد يلعب منذ جولتين… عادت السفينة إلى المرفأ.', `🔑 الكلمة كانت: ${game.word}`]);
            return destroy(game);
        }
    } else game.idleRounds = 0;
    const result = tallyVotes(game, game.votes);
    const lines = ['📊 نتيجة التصويت:'];
    const counts = Object.entries(result.counts).sort((a, b) => b[1] - a[1]);
    for (const [t, c] of counts) lines.push(`• ${t === 'skip' ? '⏭️ تخطي' : nameOf(game, t)}: ${'🟥'.repeat(c)} ${c}`);
    if (!game.blackout) {
        lines.push('', ...Object.entries(game.votes).map(([v, t]) => `${nameOf(game, v)} ← ${t === 'skip' ? 'تخطي' : nameOf(game, t)}`));
    }
    lines.push('');
    if (!result.ejected) {
        lines.push({ tie: '⚖️ تعادل! لم يُطرد أحد.', skip: '⏭️ قرر الطاقم التخطي.', novotes: '🦗 لم يصوّت أحد.' }[result.reason]);
        lines.push(`${NARRATOR}: ${line('noEject')}`);
        await say(game, lines);
        return afterVote(game, null);
    }
    const ej = result.ejected;
    game.alive[ej] = false;
    for (const [v, t] of Object.entries(game.votes)) if (t === ej && team(game, ej) === 'impostor') game.stats[v].rightVotes += 1;
    const role = roleOf(game, ej);
    const beat = role === ROLES.impostor ? 'ejectImpostor' : role === ROLES.jester ? 'ejectJester' : 'ejectInnocent';
    lines.push(`${NARRATOR}: ${line(beat, { name: tag(game, ej) })}`);
    lines.push(role === ROLES.impostor ? `🔪 كان *محتالاً*! (${aliveImpostors(game).length} متبقٍ)` : role === ROLES.jester ? '🃏 كان *المهرج*… وهذا ما أراده تماماً!' : `😇 لم يكن محتالاً، بل ${ROLE_INFO[role].name}.`);
    await say(game, lines, [game.mentionJid[ej]]);
    return afterVote(game, ej);
};

const afterVote = async (game, ejected) => {
    const win = checkWin(game, { ejected });
    if (win) return finish(game, win);
    if (game.mode === MODES.classic && aliveImpostors(game).length) return startNight(game);
    return nextRound(game);
};

// ── Night ────────────────────────────────────────────────────────────────

const targetMenu = (game, action, title, ids) => ({
    title,
    body: 'اختر لاعباً.',
    buttonText: 'اختر',
    sections: [{ title: 'الأحياء', rows: ids.map((id) => ({ id: `${CMD}:${action}:${game.code}:${game.order.indexOf(id)}`, title: nameOf(game, id) })) }]
});

const targetFallback = (game, action, ids) => ids.map((id) => `${P}${CMD} ${action} ${game.order.indexOf(id) + 1} ← ${nameOf(game, id)}`);

const nightRoles = (game) => ({
    killers: aliveImpostors(game),
    medic: alivePlayers(game).find((id) => roleOf(game, id) === ROLES.medic) || null,
    detective: alivePlayers(game).find((id) => roleOf(game, id) === ROLES.detective) || null
});

const startNight = async (game) => {
    enter(game, 'night');
    game.night = {};
    const { killers, medic, detective } = nightRoles(game);
    await say(game, [`${NARRATOR}: ${line('night')}`, `⏱️ ${TIME.night / SEC} ثانية — أصحاب الأدوار: تحققوا من الخاص.`]);
    const victims = alivePlayers(game).filter((id) => team(game, id) !== 'impostor');
    for (const k of killers) await dmList(game, k, targetMenu(game, 'kill', '🔪 من ستقتل الليلة؟', victims), ['🔪 من ستقتل؟', ...targetFallback(game, 'kill', victims)]);
    if (medic) {
        const ids = alivePlayers(game).filter((id) => id !== game.lastProtected);
        await dmList(game, medic, targetMenu(game, 'protect', '🩺 من ستحمي الليلة؟', ids), ['🩺 من ستحمي؟', ...targetFallback(game, 'protect', ids)]);
    }
    if (detective) {
        const ids = alivePlayers(game).filter((id) => id !== detective);
        await dmList(game, detective, targetMenu(game, 'inspect', '🕵️ من ستفحص الليلة؟', ids), ['🕵️ من ستفحص؟', ...targetFallback(game, 'inspect', ids)]);
    }
    schedule(game, TIME.night, () => endNight(game));
};

const nightAction = async (game, id, action, index, message) => {
    if (game.phase !== 'night') return message.reply(frame(TITLE, ['هذا متاح ليلاً فقط.']));
    const target = game.order[Number(index)];
    if (!target || !isAlive(game, target)) return message.reply(frame(TITLE, ['اختيار غير صالح.']));
    const { killers, medic, detective } = nightRoles(game);
    if (action === 'kill') {
        if (!killers.includes(id)) return message.reply(frame(TITLE, ['لست محتالاً 🙂.']));
        if (team(game, target) === 'impostor') return message.reply(frame(TITLE, ['لا يمكنك قتل شريكك.']));
        game.night.kill = target;
        game.night.killer = id;
        for (const k of killers) if (k !== id) await dm(game, k, [`🤝 شريكك اختار: ${nameOf(game, target)}`]);
    } else if (action === 'protect') {
        if (id !== medic) return message.reply(frame(TITLE, ['لست الطبيب.']));
        if (target === game.lastProtected) return message.reply(frame(TITLE, ['لا تحمِ الشخص نفسه مرتين متتاليتين.']));
        game.night.protect = target;
    } else if (action === 'inspect') {
        if (id !== detective) return message.reply(frame(TITLE, ['لست المحقق.']));
        game.night.inspect = target;
        game.night.detective = id;
    }
    await message.reply(frame(TITLE, [`🔒 سُجّل اختيارك: ${nameOf(game, target)}`]));
    const done = game.night.kill && (!medic || game.night.protect) && (!detective || game.night.inspect);
    if (done) return endNight(game);
};

const endNight = async (game) => {
    if (game.phase !== 'night') return;
    enter(game, 'dawn');
    clearTimer(game);
    if (game.night.killer && !isAlive(game, game.night.killer)) delete game.night.kill;
    const out = resolveNight(game, game.night);
    if (out.inspected && game.night.detective) {
        await dm(game, game.night.detective, [`🕵️ نتيجة الفحص: ${nameOf(game, out.inspected.id)} ${out.inspected.suspicious ? 'مريب جداً 🔴' : 'يبدو بريئاً 🟢'}`]);
    }
    const lines = [];
    if (out.killed) lines.push(`${NARRATOR}: ${line('body', { name: tag(game, out.killed) })}`, '👻 أصبح شبحاً، ويستطيع إنجاز المهام.');
    else if (out.saved) lines.push(`${NARRATOR}: ${line('saved')}`);
    else lines.push(`${NARRATOR}: ${line('quiet')}`);
    await say(game, lines, out.killed ? [game.mentionJid[out.killed]] : []);
    if (out.killed) await dm(game, out.killed, ['👻 لقد قُتلت. لا تكشف شيئاً في المجموعة، لكن يمكنك مساعدة الطاقم بالمهام.']);
    const win = checkWin(game);
    if (win) return finish(game, win);
    return nextRound(game);
};

const afterDeath = async (game) => {
    const win = checkWin(game);
    if (win) return finish(game, win);
    if (game.phase === 'clues' && !isAlive(game, game.turnOrder[game.turn])) return nextTurn(game);
    if (game.phase === 'vote' && alivePlayers(game).every((p) => game.votes[p] !== undefined)) return endVote(game);
};

// ── Tasks ────────────────────────────────────────────────────────────────

const giveTask = async (game, id, message) => {
    if (['lobby', 'over'].includes(game.phase)) return message.reply(frame(TITLE, ['لا توجد مهام الآن.']));
    if (message.isGroup) return message.reply(frame(TITLE, ['المهام في الخاص فقط 🤫.']));
    if (roleOf(game, id) === ROLES.impostor && game.mode === MODES.classic) {
        return message.reply(frame(TITLE, ['🔪 أنت محتال: تظاهر بأنك تنجز المهام، فهي لا تُحسب لك.']));
    }
    const used = game.roundTasks[id] || 0;
    if (used >= TASKS_PER_ROUND && !game.reactor) return message.reply(frame(TITLE, [`أنجزت ${TASKS_PER_ROUND} مهام في هذه الجولة. انتظر الجولة القادمة.`]));
    const task = makeTask();
    game.pendingTask[id] = { ...task, until: Date.now() + TIME.task };
    return message.reply(frame(TITLE, [task.prompt, '', `✍️ أرسل الجواب هنا خلال ${TIME.task / SEC} ثانية.`]));
};

const answerTask = async (game, id, text, message) => {
    const task = game.pendingTask[id];
    delete game.pendingTask[id];
    if (Date.now() > task.until) return message.reply(frame(TITLE, ['⏰ انتهى وقت المهمة. اطلب واحدة جديدة.']));
    if (!checkTaskAnswer(task, text)) return message.reply(frame(TITLE, [`❌ خطأ! الجواب: ${task.answer}`]));
    game.roundTasks[id] = (game.roundTasks[id] || 0) + 1;
    game.stats[id].tasks += 1;
    const before = Math.floor((game.tasksDone / game.tasksNeeded) * 4);
    game.tasksDone += 1;
    await message.reply(frame(TITLE, ['✅ أُنجزت المهمة!', progressBar(game.tasksDone, game.tasksNeeded)]));
    if (game.reactor) {
        game.reactor.done += 1;
        if (game.reactor.done >= REACTOR_TASKS) {
            clearTimer(game, 'reactor');
            game.reactor = null;
            await say(game, ['✅ أُصلح المفاعل! نجت السفينة… هذه المرة.']);
        } else await say(game, [`☢️ إصلاح المفاعل: ${game.reactor.done}/${REACTOR_TASKS}`]);
    }
    const win = checkWin(game);
    if (win?.reason === 'tasks') return finish(game, win);
    if (Math.floor((game.tasksDone / game.tasksNeeded) * 4) > before) await say(game, [`🛠️ تقدّم المهام: ${progressBar(game.tasksDone, game.tasksNeeded)}`]);
};

// ── Impostor powers ──────────────────────────────────────────────────────

const SAB_ALIASES = { blackout: 'blackout', كهرباء: 'blackout', الكهرباء: 'blackout', comms: 'comms', اتصالات: 'comms', الاتصالات: 'comms', reactor: 'reactor', مفاعل: 'reactor', المفاعل: 'reactor' };

const SAB_N = Object.fromEntries(Object.entries(SAB_ALIASES).map(([k, v]) => [normalize(k).replace(/\s/g, ''), v]));

const sabotage = async (game, id, kind, message) => {
    if (message.isGroup) return message.reply(frame(TITLE, ['التخريب سري؛ استخدمه في الخاص.']));
    if (roleOf(game, id) !== ROLES.impostor || game.mode !== MODES.classic) return message.reply(frame(TITLE, ['هذه قدرة المحتال فقط.']));
    if (!isAlive(game, id)) return message.reply(frame(TITLE, ['الأشباح لا يخرّبون.']));
    if (game.sabotageUsed) return message.reply(frame(TITLE, ['استُخدم التخريب في هذه اللعبة.']));
    const type = SAB_ALIASES[String(kind).trim().toLowerCase()] || SAB_N[normalize(kind).replace(/\s/g, '')];
    if (!type) {
        return sendListMenu(game.sock, message.chat, {
            title: '⚠️ اختر التخريب',
            body: 'تخريب واحد في اللعبة كلها.',
            buttonText: 'تخريب',
            sections: [{ title: 'التخريبات', rows: Object.entries(SABOTAGES).map(([k, s]) => ({ id: `${CMD}:sabotage:${game.code}:${k}`, title: `${s.emoji} ${s.name}`, description: s.info })) }]
        }, { fallbackText: frame(TITLE, Object.entries(SABOTAGES).map(([k, s]) => `${P}${CMD} sabotage ${k} ← ${s.name}: ${s.info}`)) });
    }
    if (!['clues', 'discuss'].includes(game.phase)) return message.reply(frame(TITLE, ['التخريب متاح أثناء التلميحات أو النقاش فقط.']));
    if (type === 'reactor' && game.phase !== 'discuss') return message.reply(frame(TITLE, ['المفاعل يُخرَّب أثناء النقاش فقط.']));
    game.sabotageUsed = true;
    const s = SABOTAGES[type];
    await message.reply(frame(TITLE, [`😈 تم تفعيل ${s.emoji} ${s.name}.`]));
    if (type === 'reactor') {
        game.reactor = { done: 0 };
        await say(game, [`${s.emoji} *إنذار: ${s.name}!*`, s.info, `📋 كل لاعب: ${P}${CMD} task في الخاص — بسرعة!`], allMentions(game));
        schedule(game, TIME.reactor, async () => {
            if (!game.reactor) return;
            game.reactor = null;
            return finish(game, { winner: 'impostor', reason: 'reactor' });
        }, 'reactor');
        return;
    }
    game.sabotageNext = type;
    return say(game, [`${s.emoji} *تخريب: ${s.name}!*`, s.info]);
};

const guessWord = async (game, id, guess, message) => {
    if (message.isGroup) return message.reply(frame(TITLE, ['التخمين سري؛ أرسله في الخاص.']));
    if (roleOf(game, id) !== ROLES.impostor || game.mode !== MODES.classic) return message.reply(frame(TITLE, ['التخمين قدرة المحتال فقط.']));
    if (!isAlive(game, id)) return message.reply(frame(TITLE, ['الأشباح لا يخمّنون.']));
    if (game.guessUsed) return message.reply(frame(TITLE, ['استُخدم التخمين في هذه اللعبة.']));
    if (!guess.trim()) return message.reply(frame(TITLE, [`اكتب: ${P}${CMD} guess <الكلمة>`]));
    game.guessUsed = true;
    if (sameWord(guess, game.word)) {
        await say(game, [`🧠 خمّن ${tag(game, id)} الكلمة السرية «${game.word}» بنجاح!`], [game.mentionJid[id]]);
        return finish(game, { winner: 'impostor', reason: 'guess' });
    }
    game.alive[id] = false;
    await say(game, [`🤦 حاول ${tag(game, id)} تخمين الكلمة فقال «${guess.trim()}»… خطأ!`, '🔪 انكشف أنه *محتال* وطُرد من السفينة.'], [game.mentionJid[id]]);
    return afterDeath(game);
};

// ── End ──────────────────────────────────────────────────────────────────

const REASONS = {
    tasks: '🛠️ أكمل الطاقم شريط المهام!',
    ejected: '🚀 طُرد كل المحتالين!',
    outnumber: '🔪 تساوى المحتالون مع الطاقم!',
    rounds: '⌛ نفدت الجولات ونجا المحتالون!',
    guess: '🧠 خمّن المحتال الكلمة السرية!',
    reactor: '☢️ انفجر المفاعل!',
    jester: '🃏 طُرد المهرج… وهذا انتصاره!'
};

const finish = async (game, result) => {
    if (game.phase === 'over') return;
    enter(game, 'over');
    const winners = winnersOf(game, result);
    const prize = result.winner === 'jester' ? PRIZE.jester : PRIZE.win;
    for (const id of winners) {
        try { rewardWin(game.who[id], { ...prize, name: nameOf(game, id) }); } catch { /* rewards never break the game */ }
    }
    await recordGame(game, winners).catch(() => {});
    const winnerTitle = { crew: '👨‍🚀 فاز الطاقم!', impostor: '🔪 فاز المحتالون!', jester: '🃏 فاز المهرج!' }[result.winner];
    const mvp = [...game.order].sort((a, b) => (game.stats[b].tasks + game.stats[b].kills * 2 + game.stats[b].rightVotes) - (game.stats[a].tasks + game.stats[a].kills * 2 + game.stats[a].rightVotes))[0];
    await say(game, [
        `🏁 ${winnerTitle}`,
        REASONS[result.reason] || '',
        '',
        `${NARRATOR}: ${line(result.reason === 'tasks' ? 'taskWin' : { crew: 'crewWin', impostor: 'impostorWin', jester: 'jesterWin' }[result.winner])}`,
        '',
        `🔑 الكلمة السرية: *${game.word}*${game.mode === MODES.undercover ? ` · الكلمة المزيفة: *${game.decoy}*` : ''}`,
        '',
        '🎭 الأدوار:',
        ...game.order.map((id) => `${ROLE_INFO[roleOf(game, id)].emoji} ${nameOf(game, id)} — ${ROLE_INFO[roleOf(game, id)].name}${isAlive(game, id) ? '' : ' 👻'}`),
        '',
        `⭐ نجم المباراة: ${nameOf(game, mvp)}`,
        `🏆 الفائزون: +🪙 ${prize.coins} · +${prize.xp} XP`,
        `🔁 لعبة جديدة: ${P}${CMD} new`
    ], allMentions(game));
    destroy(game);
};

const destroy = (game) => {
    for (const name of Object.keys(game.timers)) clearTimer(game, name);
    games.delete(game.chat);
    byCode.delete(game.code);
    for (const [k, v] of byKey) if (v.chat === game.chat) byKey.delete(k);
};

// ── Status, stats, help ──────────────────────────────────────────────────

const PHASES = { lobby: 'الردهة', clues: 'التلميحات', discuss: 'النقاش', vote: 'التصويت', night: 'الليل', tally: 'فرز الأصوات', dawn: 'الفجر' };

const status = (game) => [
    `📍 المرحلة: ${PHASES[game.phase] || game.phase}${game.round ? ` · الجولة ${game.round}` : ''}`,
    `🧭 النمط: ${game.mode === MODES.undercover ? 'المتخفي' : 'الكلاسيكي'} · الرمز ${game.code}`,
    ...(game.phase === 'lobby'
        ? [`👥 ${game.order.length} لاعبين: ${game.order.map((id) => nameOf(game, id)).join('، ') || '—'}`]
        : [
            `🛠️ المهام: ${progressBar(game.tasksDone, game.tasksNeeded)}`,
            `🧑‍🚀 الأحياء (${alivePlayers(game).length}): ${alivePlayers(game).map((id) => nameOf(game, id)).join('، ')}`,
            `👻 الأشباح: ${game.order.filter((id) => !isAlive(game, id)).map((id) => nameOf(game, id)).join('، ') || '—'}`
        ])
];

const HELP = [
    '🎮 *Impostor × Among Us*',
    '',
    `${P}${CMD} new [خفي] — ردهة جديدة (النمط المتخفي اختياري)`,
    `${P}${CMD} join — انضم من داخل المجموعة`,
    `${P}${CMD} start — يبدأ المضيف (${LIMITS.min}–${LIMITS.max} لاعبين)`,
    `${P}${CMD} status · leave · end`,
    `${P}${CMD} task — مهمة قصيرة في الخاص`,
    `${P}${CMD} role — أعد إرسال بطاقتك`,
    `${P}${CMD} guess <كلمة> · sabotage — قدرات المحتال`,
    `${P}${CMD} stats [top] — إحصائياتك وأفضل اللاعبين`,
    '',
    '📜 كل جولة: تلميحات ← نقاش ← تصويت ← ليل.',
    '🏆 يفوز الطاقم بطرد المحتالين أو بإكمال المهام، ويفوز المحتالون بالتساوي العددي أو بتخمين الكلمة أو بتفجير المفاعل.',
    '🎭 أدوار: 🕵️ المحقق (5+) · 🩺 الطبيب (6+) · 🃏 المهرج (7+) · محتالان من 7 لاعبين.'
];

const showStats = async (message, args) => {
    if (['top', 'الأفضل', 'ترتيب'].includes(String(args[1] || '').toLowerCase())) {
        const top = await topPlayers(10);
        return message.reply(frame('🏆 أفضل لاعبي سفينة الظلال', top.length ? top.map((p, i) => `${i + 1}. ${p.name || '؟'} — ${p.wins} فوز / ${p.games} لعبة`) : ['لا توجد مباريات بعد.']));
    }
    const s = await playerStats(keysOf(message)[0]);
    if (!s) return message.reply(frame(TITLE, ['لم تلعب أي مباراة بعد.']));
    const rate = s.games ? Math.round((s.wins / s.games) * 100) : 0;
    return message.reply(frame(`📊 إحصائيات ${s.name}`, [
        `🎮 المباريات: ${s.games} · 🏆 الانتصارات: ${s.wins} (${rate}%)`,
        `👨‍🚀 طاقماً: ${s.crewWins} · 🔪 محتالاً: ${s.impostorWins} · 🃏 مهرجاً: ${s.jesterWins}`,
        `🗡️ القتلى: ${s.kills} · 🛠️ المهام: ${s.tasks} · 🎯 أصوات صائبة: ${s.rightVotes}`
    ]));
};

// ── Routing ──────────────────────────────────────────────────────────────

const SUBS = {
    new: 'new', جديد: 'new', create: 'new', انشاء: 'new',
    join: 'join', انضم: 'join',
    start: 'start', ابدا: 'start',
    leave: 'leave', انسحب: 'leave', خروج: 'leave',
    end: 'end', stop: 'end', انهاء: 'end', الغاء: 'end',
    status: 'status', حاله: 'status',
    task: 'task', مهمه: 'task',
    role: 'role', دوري: 'role', بطاقه: 'role',
    guess: 'guess', خمن: 'guess', تخمين: 'guess',
    sabotage: 'sabotage', تخريب: 'sabotage',
    vote: 'vote', صوت: 'vote',
    kill: 'kill', قتل: 'kill', protect: 'protect', حمايه: 'protect', inspect: 'inspect', فحص: 'inspect',
    emergency: 'emergency', طوارئ: 'emergency',
    stats: 'stats', احصاءيات: 'stats', احصائيات: 'stats',
    help: 'help', مساعده: 'help'
};

const SUBS_N = Object.fromEntries(Object.entries(SUBS).map(([k, v]) => [normalize(k).replace(/\s/g, ''), v]));

const requirePlayer = (message) => {
    const found = findPlayer(message);
    if (!found) message.reply(frame(TITLE, ['لست في أي لعبة جارية.'])).catch(() => {});
    return found;
};

const endGame = async (message, ctx) => {
    const game = message.isGroup ? games.get(message.chat) : findPlayer(message)?.game;
    if (!game) return message.reply(frame(TITLE, ['لا توجد لعبة لإنهائها.']));
    const allowed = isHost(game, message) || ctx.access?.isOwner || (message.isGroup && (await ctx.access?.isAdmin?.()));
    if (!allowed) return message.reply(frame(TITLE, ['المضيف أو مشرفو المجموعة فقط.']));
    if (game.phase !== 'lobby' && game.word) {
        await say(game, ['🛑 أُنهيت اللعبة.', `🔑 الكلمة كانت: ${game.word}`, `🔪 المحتالون: ${impostors(game).map((id) => nameOf(game, id)).join('، ')}`]);
    } else await say(game, ['🛑 أُلغيت الردهة.']);
    destroy(game);
};

const execute = async (sock, message, args, ctx) => {
    const raw = String(args[0] || '').toLowerCase();
    const sub = SUBS[raw] || SUBS_N[normalize(raw).replace(/\s/g, '')] || (raw ? null : 'auto');
    const rest = args.slice(1);
    const found = findPlayer(message);
    if (found) found.game.sock = sock;

    switch (sub) {
        case 'auto': {
            if (message.isGroup && games.has(message.chat)) return message.reply(frame(TITLE, status(games.get(message.chat))));
            if (message.isGroup) return createGame(sock, message, rest);
            return message.reply(frame(TITLE, HELP));
        }
        case 'new': return createGame(sock, message, rest);
        case 'join': return joinGame(sock, message);
        case 'start': {
            const game = games.get(message.chat);
            if (!game) return message.reply(frame(TITLE, [`لا توجد ردهة. ${P}${CMD} new`]));
            game.sock = sock;
            return startGame(game, message);
        }
        case 'leave': return leaveGame(message);
        case 'end': return endGame(message, ctx);
        case 'status': {
            const game = message.isGroup ? games.get(message.chat) : found?.game;
            if (!game) return message.reply(frame(TITLE, [`لا توجد لعبة. ابدأ في مجموعة: ${P}${CMD} new`]));
            return message.reply(frame(TITLE, status(game)));
        }
        case 'stats': return showStats(message, args);
        case 'help': return message.reply(frame(TITLE, HELP));
    }
    if (!sub) return message.reply(frame(TITLE, HELP));

    const player = requirePlayer(message);
    if (!player) return;
    const { game, id } = player;
    if (game.phase === 'lobby' && sub !== 'role') return message.reply(frame(TITLE, ['لم تبدأ اللعبة بعد.']));
    switch (sub) {
        case 'role':
            if (message.isGroup) return message.reply(frame(TITLE, ['اطلب بطاقتك في الخاص 🤫.']));
            if (!game.roles) return message.reply(frame(TITLE, ['لم تُوزع الأدوار بعد.']));
            return dm(game, id, roleLines(game, id));
        case 'task': return giveTask(game, id, message);
        case 'guess': return guessWord(game, id, rest.join(' '), message);
        case 'sabotage': return sabotage(game, id, rest.join(' '), message);
        case 'vote': return castVote(game, id, /^(skip|تخطي)$/i.test(rest[0] || '') ? 'skip' : String(Number(rest[0]) - 1), message);
        case 'kill': case 'protect': case 'inspect': return nightAction(game, id, sub, String(Number(rest[0]) - 1), message);
        case 'emergency': return emergency(game, id, message);
    }
};

/** Interactive ids: impostor:<action>:<code>[:<arg>] */
const onSelect = async (sock, message, parts) => {
    const [action, code, arg] = parts;
    const chat = byCode.get(code);
    const game = chat && games.get(chat);
    if (!game) return message.reply(frame(TITLE, ['انتهت هذه اللعبة.']));
    game.sock = sock;
    if (action === 'join') return message.chat === game.chat ? addPlayer(game, sock, message) : null;
    if (action === 'start') return startGame(game, message);
    if (action === 'cancel') {
        if (!isHost(game, message)) return message.reply(frame(TITLE, ['المضيف وحده يلغي الردهة.']));
        if (game.phase !== 'lobby') return;
        await say(game, ['🛑 أُلغيت الردهة.']);
        return destroy(game);
    }
    const found = findPlayer(message);
    if (!found || found.game !== game) return message.reply(frame(TITLE, ['لست لاعباً في هذه اللعبة.']));
    const { id } = found;
    if (action === 'vote') return castVote(game, id, arg, message);
    if (['kill', 'protect', 'inspect'].includes(action)) return nightAction(game, id, action, arg, message);
    if (action === 'task') return giveTask(game, id, message);
    if (action === 'sabotage') return sabotage(game, id, arg, message);
    if (action === 'emergency') return emergency(game, id, message);
};

/** Plain messages: clues in the group (or in private during comms) and task answers in private. */
const onMessage = async ({ sock, message }, api) => {
    if (!message.text || message.fromMe || message.text.startsWith(P) || message.selectionId) return;
    const found = findPlayer(message);
    if (!found) return;
    const { game, id } = found;
    if (!api.allows(sock, message)) return;
    game.sock = sock;
    if (!message.isGroup && game.pendingTask[id]) return answerTask(game, id, message.text, message);
    if (game.phase !== 'clues' || game.turnOrder?.[game.turn] !== id) return;
    const rightChat = game.comms ? !message.isGroup : message.chat === game.chat;
    if (!rightChat) return;
    return submitClue(game, id, message.text, message);
};

export const _internals = { games, byCode, byKey, createGame, joinGame, startGame, execute, onSelect, onMessage, finish, destroy };

export default {
    name: 'impostor',
    version: config.bot.version,
    author: 'NEO BOT',
    description: 'سفينة الظلال: لعبة إمبوستر جماعية ممزوجة بـ Among Us (تلميحات، مهام، قتل ليلي، تخريب، أدوار خاصة).',
    commands: [
        {
            name: CMD,
            aliases: ['imp', 'امبوستر', 'إمبوستر', 'among', 'amongus'],
            category: 'games',
            description: 'سفينة الظلال: إمبوستر × Among Us للمجموعات.',
            usage: 'new [خفي] | join | start | status | task | guess <word> | sabotage | stats [top] | end',
            examples: ['new', 'new خفي', 'join', 'stats top'],
            permission: 'public',
            cooldown: 1,
            execute,
            onSelect
        }
    ],
    hooks: { message: onMessage },
    async onUnload() {
        for (const game of [...games.values()]) destroy(game);
    }
};
