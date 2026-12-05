import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend, fakeSock, msg, allText, GROUP } from './helpers.js';

const engine = await import('../systems/games/bomb/engine.js');
const docStore = (await import('../systems/database/docStore.js')).default;

let plugin;
let economy;
before(async () => {
    await docStore.init(new MemoryBackend());
    economy = await import('../systems/economy/economyStore.js');
    await economy.loadEconomy();
    plugin = await import('../plugins/bomb.js');
});

const jid = (n) => `${n}@s.whatsapp.net`;

test('fuse shortens as players drop and stays within bounds', () => {
    assert.equal(engine.fuseSeconds(2), 12);
    assert.equal(engine.fuseSeconds(5), 21);
    assert.equal(engine.fuseSeconds(30), 45);
    for (let n = 2; n < 20; n++) assert.ok(engine.fuseSeconds(n) <= engine.fuseSeconds(n + 1));
});

test('prizes: winner only for small tables, top 2 or 3 for big ones, first always largest', () => {
    assert.equal(engine.prizesFor(['a', 'b', 'c']).length, 1);
    assert.equal(engine.prizesFor(Array.from({ length: 7 }, (_, i) => `p${i}`)).length, 2);
    const big = engine.prizesFor(Array.from({ length: 12 }, (_, i) => `p${i}`));
    assert.equal(big.length, 3);
    assert.ok(big[0].coins > big[1].coins && big[1].coins > big[2].coins);
    assert.deepEqual(engine.finalRanking(['w'], ['a', 'b', 'c']), ['w', 'c', 'b', 'a']);
});

test('pass rules: strangers, self, eliminated players and instant pass-back are refused', () => {
    const alive = ['a', 'b', 'c'];
    assert.equal(engine.passBlock({ alive, from: 'a', to: null, isPlayer: false }), 'stranger');
    assert.equal(engine.passBlock({ alive, from: 'a', to: 'a', isPlayer: true }), 'self');
    assert.equal(engine.passBlock({ alive, from: 'a', to: 'd', isPlayer: true }), 'out');
    assert.equal(engine.passBlock({ alive, from: 'a', to: 'b', lastFrom: 'b', isPlayer: true }), 'back');
    assert.equal(engine.passBlock({ alive: ['a', 'b'], from: 'a', to: 'b', lastFrom: 'b', isPlayer: true }), null);
    assert.equal(engine.passBlock({ alive, from: 'a', to: 'c', lastFrom: 'b', isPlayer: true }), null);
});

test('full game: group join with mentions, passing by mention, explosions, ranking and prizes', async () => {
    const { _internals: I } = plugin;
    const sock = fakeSock();
    const ctx = { access: { isOwner: false, isAdmin: async () => false } };
    const nums = ['212600000201', '212600000202', '212600000203', '212600000204'];
    const stranger = '212600000299';

    await I.execute(sock, msg(sock, '.bomb new', { number: nums[0], group: true }), ['new'], ctx);
    const game = I.games.get(GROUP);
    assert.ok(game);
    assert.equal(game.order.length, 1, 'the host is in from the start');

    await I.execute(sock, msg(sock, '.bomb start', { number: nums[0], group: true }), ['start'], ctx);
    assert.equal(game.phase, 'lobby', 'needs three players');

    await I.execute(sock, msg(sock, '.bomb join', { number: nums[1], group: true }), ['join'], ctx);
    await I.onSelect(sock, msg(sock, '', { number: nums[2], group: true }), ['join'], ctx);
    await I.execute(sock, msg(sock, '.bomb join', { number: nums[3], group: true }), ['join'], ctx);
    await I.execute(sock, msg(sock, '.bomb join', { number: nums[3], group: true }), ['join'], ctx);
    assert.equal(game.order.length, 4);
    assert.ok(sock.sent.some((s) => s.content?.mentions?.length === 4), 'joins mention every player');

    await I.execute(sock, msg(sock, '.bomb start', { number: nums[1], group: true }), ['start'], ctx);
    assert.equal(game.phase, 'lobby', 'only the host starts');
    await I.execute(sock, msg(sock, '.bomb start', { number: nums[0], group: true }), ['start'], ctx);
    assert.equal(game.phase, 'play');
    assert.ok(game.alive.includes(game.holder));

    // A non-holder's mention does nothing; a stranger is refused; a proper mention passes.
    const holder = game.holder;
    const other = game.alive.find((id) => id !== holder);
    await I.onMessage({ sock, message: msg(sock, 'خذها', { number: other, group: true, mentions: [jid(holder)] }) });
    assert.equal(game.holder, holder);
    await I.onMessage({ sock, message: msg(sock, 'خذها', { number: holder, group: true, mentions: [jid(stranger)] }) });
    assert.equal(game.holder, holder);
    assert.match(allText(sock), /ليس مشاركاً/);
    await I.onMessage({ sock, message: msg(sock, 'خذها', { number: holder, group: true, mentions: [jid(other)] }) });
    assert.equal(game.holder, other);
    assert.equal(game.passes[holder], 1);

    // Passing straight back is refused while 3+ remain.
    await I.onMessage({ sock, message: msg(sock, 'رجعتها', { number: other, group: true, mentions: [jid(holder)] }) });
    assert.equal(game.holder, other);

    // Explosions until one remains.
    const firstOut = game.holder;
    await I.explode(game);
    assert.ok(!game.alive.includes(firstOut));
    assert.equal(game.alive.length, 3);
    await I.explode(game);
    await I.explode(game);
    assert.equal(I.games.has(GROUP), false, 'the game ends with one survivor');

    const text = allText(sock);
    assert.match(text, /الفائز/);
    assert.match(text, /🥇/);
    const winner = game.alive[0];
    const finalMsg = sock.sent.filter((s) => /الترتيب النهائي/.test(s.content?.text || '')).at(-1);
    assert.equal(finalMsg.content.mentions[0], jid(winner), 'the ranking starts from the winner');
    assert.equal(finalMsg.content.mentions.at(-1), jid(firstOut), 'and ends with the first out');
    assert.ok(economy.getAccount({ number: winner })?.wins >= 1, 'the win is counted');
    assert.match(text, /لا جائزة من البوت/, 'one pass among four players earns no bot prize');
});

test('the holder leaving hands a new bomb to someone else', async () => {
    const { _internals: I } = plugin;
    const sock = fakeSock();
    const ctx = { access: { isOwner: true } };
    const nums = ['212600000301', '212600000302', '212600000303'];
    await I.execute(sock, msg(sock, '.bomb new', { number: nums[0], group: true }), ['new'], ctx);
    for (const n of nums.slice(1)) await I.execute(sock, msg(sock, '.bomb join', { number: n, group: true }), ['join'], ctx);
    await I.execute(sock, msg(sock, '.bomb start', { number: nums[0], group: true }), ['start'], ctx);
    const game = I.games.get(GROUP);
    const holder = game.holder;
    await I.execute(sock, msg(sock, '.bomb leave', { number: holder, group: true }), ['leave'], ctx);
    assert.equal(game.alive.length, 2);
    assert.notEqual(game.holder, holder);
    I.destroy(game);
});

test('stakes: parsed with Arabic digits, charged on join, refunded on cancel, pot paid to the top', async () => {
    assert.equal(engine.parseStake(''), 0);
    assert.equal(engine.parseStake('رهان ١٠٠'), 100);
    assert.equal(engine.parseStake('5'), null);
    assert.deepEqual(engine.potShares(301, ['a', 'b', 'c']), { a: 301 });
    const split = engine.potShares(1000, Array.from({ length: 10 }, (_, i) => `p${i}`));
    assert.equal(Object.values(split).reduce((a, b) => a + b, 0), 1000);

    const { _internals: I } = plugin;
    const ctx = { access: { isOwner: true } };
    const nums = ['212600000501', '212600000502', '212600000503', '212600000504'];
    for (const n of nums) economy.addCoins({ number: n }, 500);
    const poor = '212600000509';

    // Cancel refunds everyone.
    let sock = fakeSock();
    await I.execute(sock, msg(sock, '.bomb new 200', { number: nums[0], group: true }), ['new', '200'], ctx);
    let game = I.games.get(GROUP);
    assert.equal(game.stake, 200);
    await I.execute(sock, msg(sock, '.bomb join', { number: nums[1], group: true }), ['join'], ctx);
    await I.execute(sock, msg(sock, '.bomb join', { number: poor, group: true }), ['join'], ctx);
    assert.equal(game.order.length, 2, 'a player who cannot pay stays out');
    assert.match(allText(sock), /رصيدك/);
    assert.equal(economy.getAccount({ number: nums[1] }).coins, 300);
    await I.onSelect(sock, msg(sock, '', { number: nums[0], group: true }), ['cancel'], ctx);
    assert.equal(economy.getAccount({ number: nums[0] }).coins, 500);
    assert.equal(economy.getAccount({ number: nums[1] }).coins, 500);

    // A played game pays the whole pot (plus the bot prize) to the winner of a small table.
    sock = fakeSock();
    await I.execute(sock, msg(sock, '.bomb new 100', { number: nums[0], group: true }), ['new', '100'], ctx);
    game = I.games.get(GROUP);
    for (const n of nums.slice(1)) await I.execute(sock, msg(sock, '.bomb join', { number: n, group: true }), ['join'], ctx);
    for (const n of nums) assert.equal(economy.getAccount({ number: n }).coins, 400);
    await I.execute(sock, msg(sock, '.bomb start', { number: nums[0], group: true }), ['start'], ctx);
    while (I.games.has(GROUP)) await I.explode(game);
    const winner = game.alive[0];
    // Nobody passed, so the bot adds nothing: the winner takes the 400-coin pot only.
    assert.equal(economy.getAccount({ number: winner }).coins, 400 + 400);
    assert.match(allText(sock), /لا جائزة من البوت/);
    for (const n of nums.filter((x) => x !== winner)) assert.equal(economy.getAccount({ number: n }).coins, 400);
    assert.match(allText(sock), /مجمّع الرهانات: 400/);
});
