import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rolesFor, beginGame, submitNightAction, resolveNight, submitVote, resolveVote, winner, findPlayer } from '../systems/games/valdoraEngine.js';
import command from '../commands/games/mafia.js';
import docStore from '../systems/database/docStore.js';

const fixture = (roles = { a: 'infiltrator', b: 'doctor', c: 'scout', d: 'sailor' }) => ({
  phase: 'night', players: Object.keys(roles), names: Object.fromEntries(Object.keys(roles).map((p) => [p, p])), roles,
  alive: Object.fromEntries(Object.keys(roles).map((p) => [p, true])), actions: {}, votes: {}, danger: 0, round: 1,
  heirSaved: {}, reviverUsed: {}, guardUsed: {}
});

test('Valdora role distribution supports 4–15 people and exactly one role per player', () => {
  for (let n = 4; n <= 15; n++) assert.equal(rolesFor(n).length, n);
  assert.throws(() => rolesFor(3), RangeError);
  assert.throws(() => rolesFor(16), RangeError);
});

test('start assigns unique shuffled roles and initializes the game state', () => {
  const game = { phase: 'lobby', players: ['a', 'b', 'c', 'd'], names: { a: 'A', b: 'B', c: 'C', d: 'D' } };
  beginGame(game, () => 0.2);
  assert.equal(game.phase, 'night'); assert.equal(Object.keys(game.roles).length, 4);
  assert.deepEqual(Object.keys(game.alive).sort(), ['a', 'b', 'c', 'd']);
});

test('private actions resolve attack, doctor protection, and detective result', () => {
  const game = fixture({ a: 'infiltrator', b: 'doctor', c: 'scout', d: 'sailor' });
  submitNightAction(game, 'a', 'kill', 'd'); submitNightAction(game, 'b', 'heal', 'd'); submitNightAction(game, 'c', 'check', 'a');
  const events = resolveNight(game);
  assert.equal(game.alive.d, true); assert.equal(game.phase, 'day');
  assert.ok(events.some((e) => e.privateTo === 'c' && /متسلل/.test(e.text)));
});

test('invalid role action is rejected and votes can be changed without duplicate weight', () => {
  const game = fixture();
  assert.throws(() => submitNightAction(game, 'd', 'kill', 'a'));
  game.phase = 'day'; submitVote(game, 'b', 'a'); submitVote(game, 'b', 'd');
  assert.equal(resolveVote(game).eliminated, 'd');
});

test('mafia parity wins; no mafia means good win; heir can be spared once', () => {
  const g = fixture({ a: 'infiltrator', b: 'sailor' });
  assert.equal(winner(g), 'evil');
  g.alive.a = false; assert.equal(winner(g), 'good');
  const h = fixture({ a: 'infiltrator', b: 'heir', c: 'sailor', d: 'doctor' }); h.phase = 'day';
  submitVote(h, 'a', 'b'); submitVote(h, 'c', 'b');
  assert.equal(resolveVote(h).spared, 'b'); assert.equal(h.alive.b, true);
  assert.equal(findPlayer(h, ' B '), 'b');
});

test('Valdora command: lobby, secret role delivery, private action, and phase resolution', async () => {
  const docs = new Map();
  await docStore.init({ kind: 'memory', async init() {}, async read(k) { return docs.get(k); }, async write(k, v) { docs.set(k, structuredClone(v)); }, async close() {} });
  const sent = [];
  const sock = { async sendMessage(chat, content) { sent.push({ chat, content }); } };
  const group = 'valdora-test@g.us';
  const message = (id, isGroup) => ({ chat: isGroup ? group : `${id}@s.whatsapp.net`, isGroup, senderNumber: id, senderJid: `${id}@s.whatsapp.net`, sender: `${id}@s.whatsapp.net`, pushName: `Player ${id}`, async reply(text) { sent.push({ chat: this.chat, content: { text } }); } });
  const call = async (id, groupChat, args) => command.execute(sock, message(id, groupChat), args, { prefix: '.' });
  await call('1001', true, ['create']);
  for (const id of ['1002', '1003', '1004']) await call(id, true, ['join', `Player ${id}`]);
  await call('1001', true, ['start']);
  const game = docs.get('valdora-games').games[group];
  assert.equal(game.phase, 'night');
  assert.equal(sent.filter((x) => x.chat.endsWith('@s.whatsapp.net') && /بطاقة سرية/.test(x.content.text)).length, 4);
  const mafia = game.players.find((p) => game.roles[p] === 'infiltrator');
  const target = game.players.find((p) => game.roles[p] !== 'infiltrator');
  await command.execute(sock, message(mafia, false), ['kill', game.names[target]], { prefix: '.' });
  assert.equal(Boolean(docs.get('valdora-games').games[group].actions.kill), true);
  await call('1001', true, ['resolve']);
  const saved = docs.get('valdora-games').games[group];
  assert.equal(saved.phase, 'day'); assert.equal(saved.alive[target], false);
});
