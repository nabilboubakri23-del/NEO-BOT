const ROLE_META = Object.freeze({
  infiltrator: { name: 'متسلل', team: 'evil' }, doctor: { name: 'طبيب السفينة', team: 'good' },
  scout: { name: 'كاشف الأثر', team: 'good' }, guardian: { name: 'حارس السطح', team: 'good' },
  heir: { name: 'الوريث', team: 'good' }, reviver: { name: 'حارس المنارة', team: 'good' },
  captain: { name: 'القبطان', team: 'good' }, sailor: { name: 'بحّار', team: 'good' }
});

export const roleName = (role) => ROLE_META[role]?.name || 'مجهول';
export const teamOf = (role) => ROLE_META[role]?.team || 'good';
const shuffle = (a, random = Math.random) => {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
};

export function rolesFor(count) {
  if (!Number.isInteger(count) || count < 4 || count > 15) throw new RangeError('اللعبة تحتاج من 4 إلى 15 لاعباً.');
  const pool = ['infiltrator', ...(count >= 6 ? ['infiltrator'] : []), 'doctor', 'scout'];
  if (count >= 5) pool.push('guardian');
  if (count >= 7) pool.push('heir');
  if (count >= 8) pool.push('captain');
  if (count >= 9) pool.push('reviver');
  while (pool.length < count) pool.push('sailor');
  return pool.slice(0, count);
}

export function beginGame(game, random = Math.random) {
  if (game.phase !== 'lobby') throw new Error('بدأت اللعبة بالفعل.');
  if (game.players.length < 4) throw new Error('يلزم أربعة لاعبين على الأقل.');
  const roles = shuffle(rolesFor(game.players.length), random);
  game.players = shuffle(game.players, random);
  game.roles = Object.fromEntries(game.players.map((p, i) => [p, roles[i]]));
  game.alive = Object.fromEntries(game.players.map((p) => [p, true]));
  game.phase = 'night'; game.round = 1; game.actions = {}; game.votes = {}; game.danger = 0;
  game.heirSaved = {}; game.reviverUsed = {}; game.guardUsed = {};
  return game;
}

export function findPlayer(game, query) {
  const q = String(query || '').normalize('NFKC').toLocaleLowerCase('ar').trim().replace(/^@/, '');
  if (!q) return null;
  const matches = game.players.filter((id) => game.names[id].normalize('NFKC').toLocaleLowerCase('ar').replace(/^@/, '') === q);
  return matches.length === 1 ? matches[0] : null;
}

export function alive(game) { return game.players.filter((p) => game.alive[p]); }
export function winner(game) {
  const mafia = alive(game).filter((p) => game.roles[p] === 'infiltrator').length;
  const good = alive(game).length - mafia;
  if (!mafia) return 'good';
  if (mafia >= good || game.danger >= 5) return 'evil';
  return null;
}

export function submitNightAction(game, actor, kind, target) {
  if (game.phase !== 'night') throw new Error('ليست مرحلة الليل.');
  if (!game.alive[actor]) throw new Error('لا يستطيع الموتى استخدام الأوامر.');
  const allowed = { kill: 'infiltrator', heal: 'doctor', check: 'scout', guard: 'guardian', revive: 'reviver' };
  if (game.roles[actor] !== allowed[kind]) throw new Error('هذا الفعل ليس من صلاحيات دورك.');
  if (!game.players.includes(target)) throw new Error('الهدف غير موجود في الرحلة.');
  if (kind === 'revive') {
    if (game.alive[target]) throw new Error('الإحياء يستهدف لاعباً ميتاً.');
    if (game.reviverUsed[actor]) throw new Error('استخدمت قدرتك الفريدة بالفعل.');
  } else {
    if (!game.alive[target]) throw new Error('الهدف ميت.');
    if (kind === 'guard' && game.guardUsed[actor]) throw new Error('استخدمت حراستك الفريدة بالفعل.');
    if (kind === 'guard' && target === actor) throw new Error('لا يمكنك حراسة نفسك.');
  }
  game.actions[kind] = { actor, target };
}

export function resolveNight(game) {
  if (game.phase !== 'night') throw new Error('ليست مرحلة الليل.');
  const events = [];
  const kill = game.actions.kill?.target;
  const protectedTarget = game.actions.heal?.target === kill || game.actions.guard?.target === kill;
  if (kill && !protectedTarget) {
    if (game.roles[kill] === 'heir' && !game.heirSaved[kill]) {
      game.heirSaved[kill] = true; game.danger = Math.min(5, game.danger + 1); events.push(`⚔️ نجا ${game.names[kill]} من الموت بفضل دمٍ ملكي غامض.`);
    } else { game.alive[kill] = false; game.danger = Math.min(5, game.danger + (game.roles[kill] === 'captain' ? 2 : 1)); events.push(`☠️ عُثر على ${game.names[kill]} بين ألواح السفينة.`); }
  } else if (kill && protectedTarget) events.push('🛡️ هُزم الهجوم الليلي، لكن أحدهم كان قريباً من الموت.');
  if (game.actions.guard) game.guardUsed[game.actions.guard.actor] = true;
  if (game.actions.revive) {
    const { actor, target } = game.actions.revive;
    if (!game.alive[target]) { game.alive[target] = true; game.reviverUsed[actor] = true; events.push(`✨ عاد ${game.names[target]} إلى الحياة مع أول ضوء.`); }
  }
  if (game.actions.check) {
    const { actor, target } = game.actions.check;
    events.push({ privateTo: actor, text: `🔎 تقرير الكاشف: ${game.names[target]} ${game.roles[target] === 'infiltrator' ? 'متسلل' : 'ليس متسللاً'}.` });
  }
  game.actions = {}; game.phase = 'day';
  return events.length ? events : ['🌫️ انقضت الليلة بلا جريمة معلنة؛ غير أن الصمت لا يعني الأمان.'];
}

export function submitVote(game, voter, target) {
  if (game.phase !== 'day') throw new Error('التصويت غير متاح الآن.');
  if (!game.alive[voter] || !game.alive[target]) throw new Error('يجب أن يكون الناخب والهدف على قيد الحياة.');
  game.votes[voter] = target;
}

export function resolveVote(game) {
  if (game.phase !== 'day') throw new Error('ليست مرحلة التصويت.');
  const counts = {};
  for (const [voter, target] of Object.entries(game.votes)) if (game.alive[voter] && game.alive[target]) counts[target] = (counts[target] || 0) + 1;
  const max = Math.max(0, ...Object.values(counts));
  const leaders = Object.keys(counts).filter((p) => counts[p] === max);
  game.votes = {};
  if (max === 0 || leaders.length !== 1) return { eliminated: null, tied: leaders.length > 1 };
  const target = leaders[0];
  if (game.roles[target] === 'heir' && !game.heirSaved[target]) {
    game.heirSaved[target] = true; game.danger = Math.min(5, game.danger + 1);
    return { eliminated: null, spared: target };
  }
  game.alive[target] = false; game.danger = Math.min(5, game.danger + 1);
  const result = { eliminated: target, role: game.roles[target] };
  if (!winner(game)) { game.phase = 'night'; game.round++; }
  return result;
}
