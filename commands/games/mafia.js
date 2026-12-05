import { beginGame, findPlayer, alive, roleName, winner, submitNightAction, resolveNight, submitVote, resolveVote } from '../../systems/games/valdoraEngine.js';
import { gamesDocument, persistGames } from '../../systems/games/valdoraStore.js';
import { intro, launch, roleCard, help } from '../../systems/games/valdoraStory.js';

const playerKey = (m) => String(m.senderNumber || m.sender || '').replace(/:\d+@/, '@');
const makeGame = (chat, captain, name) => ({ chat, captain, players: [captain], names: { [captain]: name || 'القبطان' }, jids: { [captain]: captain.includes('@') ? captain : `${captain}@s.whatsapp.net` }, phase: 'lobby', createdAt: Date.now() });
const reply = (m, text) => m.reply(text);

export default {
  name: 'mafia', aliases: ['valdora'], category: 'games', description: 'لعبة فالدورا السردية: مافيا وأدوار سرية على سفينة غامضة.',
  usage: 'create|join|start|status|vote|resolve|end|role|help', permission: 'public', cooldown: 1,
  async execute(sock, message, args, ctx) {
    const data = await gamesDocument();
    const sub = String(args[0] || 'help').toLocaleLowerCase('ar');
    const who = playerKey(message);
    if (!who) return reply(message, 'تعذر تحديد هويتك. أعد المحاولة أو أبلغ مالك البوت.');
    let game = message.isGroup ? data.games[message.chat] : Object.values(data.games).find((g) => g.phase !== 'lobby' && g.players.includes(who));

    if (sub === 'help') return reply(message, help(ctx.prefix));
    if (sub === 'create') {
      if (!message.isGroup) return reply(message, 'أنشئ الردهة من داخل المجموعة.');
      if (game) return reply(message, 'هناك رحلة قائمة بالفعل في هذه المجموعة.');
      game = makeGame(message.chat, who, message.pushName);
      data.games[message.chat] = game; await persistGames(data);
      return reply(message, intro(game.names[who]));
    }
    if (!game) return reply(message, `لا توجد لعبة نشطة مرتبطة بك. ابدأ في مجموعة: ${ctx.prefix}mafia create`);
    const isCaptain = who === game.captain;
    if (sub === 'join') {
      if (!message.isGroup || game.phase !== 'lobby') return reply(message, 'الانضمام متاح في ردهة المجموعة فقط.');
      if (game.players.includes(who)) return reply(message, 'أنت مسجل في الرحلة بالفعل.');
      if (game.players.length >= 15) return reply(message, 'اكتمل عدد الركاب (15).');
      const nick = args.slice(1).join(' ').trim() || message.pushName || `بحّار ${game.players.length + 1}`;
      if (game.players.some((p) => game.names[p].toLocaleLowerCase('ar') === nick.toLocaleLowerCase('ar'))) return reply(message, 'هذا اللقب مستخدم؛ اختر لقباً فريداً.');
      game.players.push(who); game.names[who] = nick; game.jids[who] = message.senderJid || message.sender || `${who}@s.whatsapp.net`;
      await persistGames(data); return reply(message, `🌊 صعد ${nick} إلى السفينة. عدد الركاب: ${game.players.length}`);
    }
    if (sub === 'start') {
      if (!message.isGroup || !isCaptain) return reply(message, 'القبطان وحده يبدأ اللعبة من المجموعة.');
      try { beginGame(game); } catch (e) { return reply(message, e.message); }
      await persistGames(data);
      for (const id of game.players) {
        try { await sock.sendMessage(game.jids[id], { text: roleCard(game.roles[id], game.names[id]) }); }
        catch { /* game continues; private delivery failure is explained publicly below */ }
      }
      return reply(message, `${launch(game.players.length)}\nتحقق من الخاص؛ إن لم تصلك بطاقة، أرسل للبوت رسالة خاصة أولاً.`);
    }
    if (sub === 'status') {
      const living = alive(game).map((p) => `• ${game.names[p]}`).join('\n') || 'لا أحد';
      return reply(message, `🚢 فالدورا — الجولة ${game.round || 0}\nالمرحلة: ${game.phase}\nالخطر: ${game.danger || 0}/5\nالأحياء (${alive(game).length}):\n${living}`);
    }
    if (sub === 'role') {
      if (message.isGroup) return reply(message, 'حفاظاً على السرية، اطلب بطاقتك في الخاص.');
      if (!game.roles?.[who]) return reply(message, 'لم تُوزع الأدوار بعد.');
      return reply(message, roleCard(game.roles[who], game.names[who]));
    }
    if (sub === 'vote') {
      const target = findPlayer(game, args.slice(1).join(' '));
      if (!target) return reply(message, 'لم أجد لقباً مطابقاً وفريداً للاعب حي.');
      try { submitVote(game, who, target); } catch (e) { return reply(message, e.message); }
      await persistGames(data); return reply(message, `🗳️ سُجّل تصويتك ضد ${game.names[target]}. يمكنك التصويت مجدداً لتغيير اختيارك.`);
    }
    if (sub === 'resolve') {
      if (!message.isGroup || !isCaptain) return reply(message, 'القبطان يحسم المرحلة من المجموعة باستخدام الأمر.');
      if (game.phase === 'night') {
        let events; try { events = resolveNight(game); } catch (e) { return reply(message, e.message); }
        for (const e of events) if (typeof e === 'object' && e.privateTo) await sock.sendMessage(game.jids[e.privateTo], { text: e.text }).catch(() => {});
        const publicEvents = events.filter((e) => typeof e === 'string');
        const win = winner(game);
        if (win) { const text = `🏁 انتهت الرحلة: ${win === 'good' ? 'انتصار الطاقم!' : 'انتصار المتسللين.'}`; delete data.games[game.chat]; await persistGames(data); return reply(message, `${publicEvents.join('\n')}\n${text}`); }
        game.phase = 'day'; await persistGames(data); return reply(message, `☀️ انبلج النهار — الجولة ${game.round}.\n${publicEvents.join('\n')}\nناقشوا ثم استخدموا .mafia vote [اللقب].`);
      }
      if (game.phase === 'day') {
        const result = resolveVote(game);
        const text = result.tied ? '⚖️ تعادل؛ لم يُقصَ أحد.' : result.spared ? `⚔️ نجا ${game.names[result.spared]} بفضل حصانة الوريث.` : result.eliminated ? `🌊 أُقصي ${game.names[result.eliminated]} — كان دوره ${roleName(result.role)}.` : 'لم تُسجل أصوات صالحة.';
        const win = winner(game);
        if (win) { delete data.games[game.chat]; await persistGames(data); return reply(message, `${text}\n🏁 ${win === 'good' ? 'انتصار الطاقم!' : 'انتصار المتسللين.'}`); }
        if (game.phase !== 'night') game.phase = 'night';
        await persistGames(data); return reply(message, `${text}\n🌘 حلّ الليل من جديد. أصحاب الأدوار، أرسلوا أوامركم في الخاص ثم يكتب القبطان .mafia resolve.`);
      }
      return reply(message, 'لا توجد مرحلة قابلة للحسم الآن.');
    }
    if (sub === 'end') {
      if (!message.isGroup || !isCaptain) return reply(message, 'القبطان وحده ينهي الرحلة من المجموعة.');
      delete data.games[game.chat]; await persistGames(data); return reply(message, '⚓ طُويت أشرعة فالدورا وانتهت اللعبة.');
    }

    const actionMap = { kill: 'kill', قتل: 'kill', heal: 'heal', علاج: 'heal', check: 'check', تحقق: 'check', guard: 'guard', حراسة: 'guard', revive: 'revive', إحياء: 'revive', احياء: 'revive' };
    const action = actionMap[sub];
    if (action) {
      if (message.isGroup) return reply(message, 'أفعال الأدوار سرية؛ أرسل هذا الأمر في الخاص مع البوت.');
      const target = findPlayer(game, args.slice(1).join(' '));
      if (!target) return reply(message, 'اكتب لقباً كاملاً وفريداً للاعب.');
      try { submitNightAction(game, who, action, target); } catch (e) { return reply(message, e.message); }
      await persistGames(data); return reply(message, `🔒 تم تسجيل فعلك سراً على ${game.names[target]}. سيحسم القبطان الليل من المجموعة.`);
    }
    return reply(message, help(ctx.prefix));
  }
};
