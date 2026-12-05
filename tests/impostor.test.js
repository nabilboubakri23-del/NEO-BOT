// Impostor (سفينة الظلال): engine rules and a full game driven through the plugin. Offline.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend, fakeSock, msg, allText, GROUP } from './helpers.js';

const engine = await import('../systems/games/impostor/engine.js');
const { CATEGORIES, pickWord } = await import('../systems/games/impostor/words.js');
const docStore = (await import('../systems/database/docStore.js')).default;

let plugin;
let economy;
before(async () => {
    await docStore.init(new MemoryBackend());
    economy = await import('../systems/economy/economyStore.js');
    await economy.loadEconomy();
    plugin = await import('../plugins/impostor.js');
});

const seq = (values) => { let i = 0; return () => values[i++ % values.length]; };
const baseGame = (n, mode = 'classic') => ({ order: Array.from({ length: n }, (_, i) => `p${i}`), mode, names: {} });

test('normalize and leak detection handle Arabic spelling variants', () => {
    assert.equal(engine.normalize('الإسْتِشفاءُ'), engine.normalize('استشفاء'));
    assert.ok(engine.sameWord('مستشفى', 'المستشفي'));
    assert.ok(engine.sameWord('كرة القدم', 'كره القدم'));
    assert.ok(engine.leaksWord('أحب الأسد كثيراً', 'أسد'));
    assert.ok(engine.leaksWord('كرة', 'كرة القدم'));
    assert.ok(!engine.leaksWord('ملك الغابة', 'أسد'));
});

test('word bank pairs are distinct and pickWord respects a category', () => {
    for (const [cat, list] of Object.entries(CATEGORIES)) {
        assert.ok(list.length >= 8, cat);
        for (const [w, d] of list) assert.ok(!engine.sameWord(w, d), `${w}/${d}`);
    }
    assert.equal(pickWord(Math.random, 'دول').category, 'دول');
});

test('roles scale with player count', () => {
    const g4 = engine.setupGame(baseGame(4), seq([0.1, 0.5, 0.9, 0.3]));
    assert.equal(engine.impostors(g4).length, 1);
    assert.deepEqual(Object.values(g4.roles).filter((r) => !['crew', 'impostor'].includes(r)), []);
    const g7 = engine.setupGame(baseGame(7));
    assert.equal(engine.impostors(g7).length, 2);
    const roles = Object.values(g7.roles);
    for (const r of ['detective', 'medic', 'jester']) assert.ok(roles.includes(r), r);
    const uc = engine.setupGame(baseGame(7, 'undercover'));
    assert.ok(!Object.values(uc.roles).includes('medic'));
    assert.throws(() => engine.setupGame(baseGame(3)));
});

test('words: crew sees the word, classic impostor sees nothing, undercover impostor sees the decoy', () => {
    const g = engine.setupGame(baseGame(5));
    const imp = engine.impostors(g)[0];
    const crew = g.order.find((id) => id !== imp);
    assert.equal(engine.wordFor(g, crew), g.word);
    assert.equal(engine.wordFor(g, imp), null);
    g.mode = 'undercover';
    assert.equal(engine.wordFor(g, imp), g.decoy);
});

test('votes: plurality ejects, ties and skip do not, dead votes are ignored', () => {
    const g = engine.setupGame(baseGame(5));
    assert.equal(engine.tallyVotes(g, { p0: 'p1', p2: 'p1', p3: 'p4' }).ejected, 'p1');
    assert.equal(engine.tallyVotes(g, { p0: 'p1', p2: 'p3' }).reason, 'tie');
    assert.equal(engine.tallyVotes(g, { p0: 'skip', p2: 'skip', p3: 'p1' }).reason, 'skip');
    g.alive.p0 = false;
    assert.equal(engine.tallyVotes(g, { p0: 'p1', p2: 'p3', p3: 'p3' }).ejected, 'p3');
});

test('night: medic saves, otherwise the target dies', () => {
    const g = engine.setupGame(baseGame(6));
    assert.equal(engine.resolveNight(g, { kill: 'p1', protect: 'p1' }).saved, 'p1');
    assert.ok(engine.isAlive(g, 'p1'));
    const out = engine.resolveNight(g, { kill: 'p2', protect: 'p1', inspect: 'p3' });
    assert.equal(out.killed, 'p2');
    assert.equal(out.inspected.id, 'p3');
    assert.ok(!engine.isAlive(g, 'p2'));
});

test('win conditions', () => {
    const g = engine.setupGame(baseGame(5));
    const imp = engine.impostors(g)[0];
    assert.equal(engine.checkWin(g), null);
    g.tasksDone = g.tasksNeeded;
    assert.equal(engine.checkWin(g).reason, 'tasks');
    g.tasksDone = 0;
    const others = g.order.filter((id) => id !== imp);
    others.slice(0, 3).forEach((id) => { g.alive[id] = false; });
    assert.equal(engine.checkWin(g).winner, 'impostor');
    others.slice(0, 3).forEach((id) => { g.alive[id] = true; });
    g.alive[imp] = false;
    assert.equal(engine.checkWin(g).winner, 'crew');
    g.roles.p0 = 'jester';
    assert.equal(engine.checkWin(g, { ejected: 'p0' }).winner, 'jester');
});

test('tasks have checkable answers (Arabic digits accepted)', () => {
    for (let i = 0; i < 40; i += 1) {
        const t = engine.makeTask();
        assert.ok(t.prompt && t.answer);
        assert.ok(engine.checkTaskAnswer(t, t.answer));
        assert.ok(!engine.checkTaskAnswer(t, 'xyz'));
    }
    const t = { answer: '123' };
    assert.ok(engine.checkTaskAnswer(t, '١٢٣'));
});

test('full game through the plugin: lobby, DM join, roles, clues, vote and crew victory', async () => {
    const { _internals: I } = plugin;
    const sock = fakeSock();
    const ctx = { access: { isOwner: false, isAdmin: async () => false }, prefix: '.' };
    const api = { allows: () => true };
    const numbers = ['212600000001', '212600000002', '212600000003', '212600000004'];

    await I.execute(sock, msg(sock, '.impostor new', { number: numbers[0], group: true }), ['new'], ctx);
    const game = I.games.get(GROUP);
    assert.ok(game && game.phase === 'lobby');

    assert.equal(game.order.length, 1, 'the host is aboard from the start');
    // Joining happens in the group; a private join is refused.
    await I.execute(sock, msg(sock, '.impostor join', { number: numbers[1] }), ['join'], ctx);
    assert.equal(game.order.length, 1);
    await I.execute(sock, msg(sock, '.impostor join', { number: numbers[1], group: true }), ['join'], ctx);
    await I.onSelect(sock, msg(sock, '', { number: numbers[2], group: true }), ['join', game.code]);
    await I.execute(sock, msg(sock, '.impostor join', { number: numbers[3], group: true }), ['join'], ctx);
    await I.execute(sock, msg(sock, '.impostor join', { number: numbers[3], group: true }), ['join'], ctx);
    assert.equal(game.order.length, 4);
    const joinNote = sock.sent.filter((s) => s.jid === GROUP && s.content?.mentions?.length === 4);
    assert.ok(joinNote.length, 'the bot mentions every player when someone joins');

    // Only the host can start.
    await I.execute(sock, msg(sock, '.impostor start', { number: numbers[1], group: true }), ['start'], ctx);
    assert.equal(game.phase, 'lobby');
    await I.execute(sock, msg(sock, '.impostor start', { number: numbers[0], group: true }), ['start'], ctx);
    assert.equal(game.phase, 'clues');
    const imp = engine.impostors(game)[0];
    const crewDm = sock.sent.find((s) => s.jid === `${game.order.find((id) => id !== imp)}@s.whatsapp.net` && s.content?.text?.includes(game.word));
    assert.ok(crewDm, 'crewmates receive the secret word in private');
    const impDm = sock.sent.filter((s) => s.jid === `${imp}@s.whatsapp.net`).map((s) => s.content?.text || '').join('\n');
    assert.ok(!impDm.includes(`*${game.word}*`), 'the impostor never receives the word');

    // A leaking clue is refused; a double message cannot use two turns; the others are accepted.
    const first = game.turnOrder[0];
    const crewFirst = engine.team(game, first) === 'crew';
    await Promise.all([
        I.onMessage({ sock, message: msg(sock, crewFirst ? game.word : 'كلمة عادية', { number: first, group: true }) }, api),
        I.onMessage({ sock, message: msg(sock, 'ثانية', { number: first, group: true }) }, api)
    ]);
    assert.equal(game.turn, 1, 'one clue per turn');
    for (const id of game.turnOrder.slice(1)) await I.onMessage({ sock, message: msg(sock, 'تلميح', { number: id, group: true }) }, api);
    assert.equal(game.phase, 'discuss');
    if (crewFirst) assert.match(allText(sock), /رُفض/);

    // Emergency → vote; everyone votes the impostor.
    await I.execute(sock, msg(sock, '.imp emergency', { number: first, group: true }), ['emergency'], ctx);
    assert.equal(game.phase, 'vote');
    const impIndex = String(game.order.indexOf(imp));
    const crewIds = game.order.filter((id) => id !== imp);
    for (const id of crewIds) await I.onSelect(sock, msg(sock, '', { number: id, group: true }), ['vote', game.code, impIndex]);
    await I.onSelect(sock, msg(sock, '', { number: imp, group: true }), ['vote', game.code, String(game.order.indexOf(crewIds[0]))]);

    assert.ok(!I.games.has(GROUP), 'game ends when the only impostor is ejected');
    assert.match(allText(sock), /فاز الطاقم/);
    assert.ok(economy.getAccount({ number: crewIds[0] })?.wins >= 1, 'winners are paid');
});

test('impostor word guess: right guess wins, wrong guess exposes', async () => {
    const { _internals: I } = plugin;
    const ctx = { access: { isOwner: false, isAdmin: async () => false }, prefix: '.' };
    const numbers = ['212600000011', '212600000012', '212600000013', '212600000014', '212600000015'];
    for (const correct of [true, false]) {
        const sock = fakeSock();
        await I.execute(sock, msg(sock, '.imp new', { number: numbers[0], group: true }), ['new'], ctx);
        const game = I.games.get(GROUP);
        for (const n of numbers.slice(1)) await I.execute(sock, msg(sock, '.imp join', { number: n, group: true }), ['join'], ctx);
        await I.execute(sock, msg(sock, '.imp start', { number: numbers[0], group: true }), ['start'], ctx);
        const imp = engine.impostors(game)[0];
        const guess = correct ? game.word : 'كلمة خاطئة';
        await I.execute(sock, msg(sock, `.imp guess ${guess}`, { number: imp }), ['guess', ...guess.split(' ')], ctx);
        if (correct) {
            assert.ok(!I.games.has(GROUP));
            assert.match(allText(sock), /فاز المحتالون/);
        } else {
            assert.match(allText(sock), /خطأ/);
            assert.ok(!I.games.has(GROUP), 'the only impostor exposed → crew wins');
        }
    }
});

test('story beats fill their placeholders', async () => {
    const { BEATS, line } = await import('../systems/games/impostor/story.js');
    for (const beat of Object.keys(BEATS)) {
        const text = line(beat, { name: '@x', round: 2, count: 5 });
        assert.ok(text.length > 10, beat);
        assert.ok(!/\{\w+\}/.test(text), beat);
    }
});
