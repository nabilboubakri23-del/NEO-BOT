/**
 * Impostor game engine: pure rules with no WhatsApp and no timers, so it is fully testable.
 *
 * A game mixes the word "impostor" party game with Among Us:
 *   - crewmates share a secret word; impostors only know its category
 *     (or, in "undercover" mode, receive a close decoy word without knowing they are impostors)
 *   - rounds: clues → discussion (tasks, sabotage) → vote → night (kills, medic, detective)
 *   - extras: task bar, one-shot word guess, sabotages, jester, detective, medic
 */
import { pickWord } from './words.js';

export const LIMITS = Object.freeze({ min: 4, max: 12 });
export const MODES = Object.freeze({ classic: 'classic', undercover: 'undercover' });
export const ROLES = Object.freeze({
    crew: 'crew',
    impostor: 'impostor',
    detective: 'detective',
    medic: 'medic',
    jester: 'jester'
});
export const ROLE_INFO = Object.freeze({
    crew: { name: 'فرد الطاقم', emoji: '👨‍🚀', team: 'crew' },
    impostor: { name: 'المحتال', emoji: '🔪', team: 'impostor' },
    detective: { name: 'المحقق', emoji: '🕵️', team: 'crew' },
    medic: { name: 'الطبيب', emoji: '🩺', team: 'crew' },
    jester: { name: 'المهرج', emoji: '🃏', team: 'jester' }
});
export const SABOTAGES = Object.freeze({
    blackout: { name: 'انقطاع الكهرباء', emoji: '🌑', info: 'التصويت القادم سري عبر الخاص، ولا تُكشف أسماء المصوّتين.' },
    comms: { name: 'تشويش الاتصالات', emoji: '📡', info: 'تُرسل تلميحات الجولة القادمة في الخاص وتُنشر دون أسماء.' },
    reactor: { name: 'انهيار المفاعل', emoji: '☢️', info: 'على الطاقم إنجاز 3 مهام خلال 90 ثانية وإلا فاز المحتالون.' }
});
export const TASKS_PER_CREW = 2;
export const TASKS_PER_ROUND = 2;
export const REACTOR_TASKS = 3;
export const MAX_ROUNDS = 8;

// ── Text helpers ─────────────────────────────────────────────────────────

/** Arabic-aware normalisation: no diacritics/tatweel, unified alef, ya and ta marbuta, no "ال". */
export const normalize = (text) =>
    String(text || '')
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
        .replace(/[إأآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/ؤ/g, 'و')
        .replace(/ئ/g, 'ي')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
        .join(' ');

export const sameWord = (a, b) => normalize(a) !== '' && normalize(a) === normalize(b);

/** True when a clue gives the secret word away (contains it, or one of its words). */
export const leaksWord = (clue, word) => {
    const c = ` ${normalize(clue)} `;
    const parts = normalize(word).split(' ').filter((w) => w.length >= 2);
    return parts.some((w) => c.includes(` ${w} `)) || c.replace(/\s/g, '').includes(normalize(word).replace(/\s/g, ''));
};

export const shuffle = (list, rand = Math.random) => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rand() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
};

// ── Setup ────────────────────────────────────────────────────────────────

export const impostorCount = (n) => (n >= 7 ? 2 : 1);

/** Special roles unlocked by player count. */
export const specialRoles = (n, mode) => {
    const roles = [];
    if (n >= 5) roles.push(ROLES.detective);
    if (n >= 6 && mode === MODES.classic) roles.push(ROLES.medic);
    if (n >= 7) roles.push(ROLES.jester);
    return roles;
};

/** Assigns roles and the word. Mutates and returns `game`. */
export const setupGame = (game, rand = Math.random) => {
    const ids = game.order;
    if (ids.length < LIMITS.min) throw new Error(`تحتاج اللعبة إلى ${LIMITS.min} لاعبين على الأقل.`);
    if (ids.length > LIMITS.max) throw new Error(`الحد الأقصى ${LIMITS.max} لاعباً.`);
    const pool = shuffle(ids, rand);
    const roles = {};
    const imp = impostorCount(ids.length);
    pool.slice(0, imp).forEach((id) => { roles[id] = ROLES.impostor; });
    const specials = specialRoles(ids.length, game.mode);
    pool.slice(imp, imp + specials.length).forEach((id, i) => { roles[id] = specials[i]; });
    pool.slice(imp + specials.length).forEach((id) => { roles[id] = ROLES.crew; });

    const pick = pickWord(rand, game.category);
    Object.assign(game, {
        roles,
        category: pick.category,
        word: pick.word,
        decoy: pick.decoy,
        alive: Object.fromEntries(ids.map((id) => [id, true])),
        tasksDone: 0,
        tasksNeeded: Math.max(4, ids.filter((id) => team(game, id) === 'crew').length * TASKS_PER_CREW),
        round: 0,
        guessUsed: false,
        sabotageUsed: false,
        emergencyUsed: {},
        lastProtected: null,
        stats: Object.fromEntries(ids.map((id) => [id, { tasks: 0, kills: 0, rightVotes: 0, silent: 0 }]))
    });
    return game;
};

export const roleOf = (game, id) => game.roles?.[id];
export const team = (game, id) => ROLE_INFO[game.roles?.[id]]?.team;
export const isAlive = (game, id) => Boolean(game.alive?.[id]);
export const alivePlayers = (game) => game.order.filter((id) => game.alive[id]);
export const aliveImpostors = (game) => alivePlayers(game).filter((id) => roleOf(game, id) === ROLES.impostor);
export const impostors = (game) => game.order.filter((id) => roleOf(game, id) === ROLES.impostor);

/** The word a player sees (null = impostor in classic mode, who only knows the category). */
export const wordFor = (game, id) => {
    if (roleOf(game, id) !== ROLES.impostor) return game.word;
    return game.mode === MODES.undercover ? game.decoy : null;
};

// ── Votes ────────────────────────────────────────────────────────────────

/** votes: { voter: target | 'skip' }. Plurality wins; a tie or "skip" on top ejects nobody. */
export const tallyVotes = (game, votes) => {
    const counts = {};
    for (const [voter, target] of Object.entries(votes)) {
        if (!isAlive(game, voter)) continue;
        if (target !== 'skip' && !isAlive(game, target)) continue;
        counts[target] = (counts[target] || 0) + 1;
    }
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (!ranked.length) return { ejected: null, counts, reason: 'novotes' };
    if (ranked[1] && ranked[1][1] === ranked[0][1]) return { ejected: null, counts, reason: 'tie' };
    if (ranked[0][0] === 'skip') return { ejected: null, counts, reason: 'skip' };
    return { ejected: ranked[0][0], counts, reason: 'majority' };
};

// ── Night ────────────────────────────────────────────────────────────────

/** actions: { kill, protect, inspect }. Returns what happened; mutates `alive`. */
export const resolveNight = (game, actions) => {
    const out = { killed: null, saved: null, inspected: null };
    if (actions.inspect && isAlive(game, actions.inspect)) {
        out.inspected = { id: actions.inspect, suspicious: team(game, actions.inspect) === 'impostor' };
    }
    if (actions.kill && isAlive(game, actions.kill)) {
        if (actions.protect === actions.kill) out.saved = actions.kill;
        else {
            game.alive[actions.kill] = false;
            out.killed = actions.kill;
            if (actions.killer && game.stats[actions.killer]) game.stats[actions.killer].kills += 1;
        }
    }
    game.lastProtected = actions.protect || null;
    return out;
};

// ── Winning ──────────────────────────────────────────────────────────────

/** Returns { winner: 'crew'|'impostor'|'jester', reason } or null. */
export const checkWin = (game, { ejected = null } = {}) => {
    if (ejected && roleOf(game, ejected) === ROLES.jester) return { winner: 'jester', reason: 'jester', who: ejected };
    if (game.tasksDone >= game.tasksNeeded) return { winner: 'crew', reason: 'tasks' };
    const imps = aliveImpostors(game).length;
    if (imps === 0) return { winner: 'crew', reason: 'ejected' };
    const others = alivePlayers(game).length - imps;
    if (imps >= others) return { winner: 'impostor', reason: 'outnumber' };
    if (game.round >= MAX_ROUNDS) return { winner: 'impostor', reason: 'rounds' };
    return null;
};

export const winnersOf = (game, result) => {
    if (!result) return [];
    if (result.winner === 'jester') return [result.who];
    return game.order.filter((id) => team(game, id) === result.winner);
};

// ── Tasks (mini puzzles) ─────────────────────────────────────────────────

const TASK_WORDS = ['محرك', 'مفاعل', 'كابينة', 'رادار', 'بوصلة', 'مخزن', 'وقود', 'هوائي', 'درع', 'نجمة'];

/** A random mini task: { kind, prompt, answer }. */
export const makeTask = (rand = Math.random) => {
    const kind = ['math', 'scramble', 'sequence', 'wires'][Math.floor(rand() * 4)];
    const n = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
    if (kind === 'math') {
        const a = n(12, 49);
        const b = n(3, 9);
        const c = n(5, 30);
        return { kind, prompt: `🔧 أصلح المولّد: احسب ${a} × ${b} + ${c}`, answer: String(a * b + c) };
    }
    if (kind === 'scramble') {
        const word = TASK_WORDS[n(0, TASK_WORDS.length - 1)];
        let mixed = word;
        for (let i = 0; i < 5 && mixed === word; i += 1) mixed = shuffle([...word], rand).join('');
        return { kind, prompt: `🧩 فك تشفير الكلمة: ${[...mixed].join(' ')}`, answer: word };
    }
    if (kind === 'sequence') {
        const start = n(2, 9);
        const step = n(2, 7);
        const seq = Array.from({ length: 4 }, (_, i) => start + i * step);
        return { kind, prompt: `📶 أكمل إشارة الرادار: ${seq.join(' ، ')} ، ؟`, answer: String(start + 4 * step) };
    }
    const colors = ['أحمر', 'أزرق', 'أصفر', 'أخضر'];
    const order = shuffle(colors, rand);
    const target = n(0, 3);
    return {
        kind: 'wires',
        prompt: `🔌 وصّل الأسلاك: الترتيب هو ${order.join(' - ')}. ما لون السلك رقم ${target + 1}؟`,
        answer: order[target]
    };
};

export const checkTaskAnswer = (task, text) => {
    const a = normalize(text).replace(/\s/g, '');
    const toLatin = (s) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    return toLatin(a) === toLatin(normalize(task.answer).replace(/\s/g, ''));
};

export const progressBar = (done, needed, width = 10) => {
    const ratio = Math.max(0, Math.min(1, needed ? done / needed : 0));
    const full = Math.round(ratio * width);
    return `${'🟩'.repeat(full)}${'⬜'.repeat(width - full)} ${Math.round(ratio * 100)}%`;
};
