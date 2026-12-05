/**
 * 💣 القنبلة الموقوتة — pure rules (no WhatsApp I/O), so they can be tested alone.
 */

export const LIMITS = Object.freeze({ min: 3, max: 20 });
export const POINTS = Object.freeze({ survive: 10, pass: 2, win: 25 });

/** The fuse shortens as players drop: 2 left → 12s … 13+ left → 45s. */
export const fuseSeconds = (alive) => Math.max(12, Math.min(45, 6 + 3 * alive));

/** Prize pool grows with the table; more players share it among more winners, first place always largest. */
export const prizeShares = (players) => (players >= 10 ? [0.55, 0.3, 0.15] : players >= 6 ? [0.65, 0.35] : [1]);

export const prizePool = (players) => ({ coins: Math.max(100, 25 * players), xp: Math.max(150, 40 * players) });

/** Prizes for the final ranking (winner first). Returns [{ id, coins, xp }] for the paid places. */
export const prizesFor = (ranking) => {
    const pool = prizePool(ranking.length);
    return prizeShares(ranking.length).map((share, i) => ({
        id: ranking[i],
        coins: Math.round(pool.coins * share),
        xp: Math.round(pool.xp * share)
    })).filter((p) => p.id !== undefined);
};

/** Final order: the survivor, then the eliminated from last out to first out. */
export const finalRanking = (alive, eliminated) => [...alive, ...[...eliminated].reverse()];

export const randomOf = (list, rand = Math.random, exclude = null) => {
    const pool = list.length > 1 && exclude ? list.filter((x) => x !== exclude) : list;
    return pool[Math.floor(rand() * pool.length)];
};

/**
 * Can `from` pass to `to`? Returns null when allowed, otherwise the reason.
 * `lastFrom` is who handed the bomb to `from`: passing straight back is not allowed while 3+ remain.
 */
export const passBlock = ({ alive, from, to, lastFrom, isPlayer }) => {
    if (!isPlayer) return 'stranger';
    if (to === from) return 'self';
    if (!alive.includes(to)) return 'out';
    if (alive.length > 2 && to === lastFrom) return 'back';
    return null;
};
