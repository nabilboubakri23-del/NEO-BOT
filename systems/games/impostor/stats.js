import docStore from '../../database/docStore.js';

/** Lifetime Impostor stats per player (docStore: MongoDB `documents` or data/impostor-stats.json). */
const DOC = 'impostor-stats';
const blank = () => ({ name: '', games: 0, wins: 0, impostorWins: 0, crewWins: 0, jesterWins: 0, kills: 0, tasks: 0, rightVotes: 0 });

const open = () => docStore.open(DOC, () => ({ players: {} }));

export const recordGame = async (game, winners) => {
    const doc = await open();
    doc.players ||= {};
    const winSet = new Set(winners);
    for (const id of game.order) {
        const p = (doc.players[id] ||= blank());
        const s = game.stats[id] || {};
        p.name = game.names[id] || p.name;
        p.games += 1;
        p.kills += s.kills || 0;
        p.tasks += s.tasks || 0;
        p.rightVotes += s.rightVotes || 0;
        if (winSet.has(id)) {
            p.wins += 1;
            const role = game.roles[id];
            if (role === 'impostor') p.impostorWins += 1;
            else if (role === 'jester') p.jesterWins += 1;
            else p.crewWins += 1;
        }
    }
    docStore.touch(DOC);
};

export const playerStats = async (id) => (await open()).players?.[id] || null;

export const topPlayers = async (limit = 10) =>
    Object.entries((await open()).players || {})
        .map(([id, p]) => ({ id, ...p }))
        .sort((a, b) => b.wins - a.wins || b.games - a.games)
        .slice(0, limit);
