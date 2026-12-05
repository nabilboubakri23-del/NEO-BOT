// commands/channel.js — NEO-BOT channel (newsletter) control center
// Requires: raoltech/baileys (newsletter API). Owner-only.
import { downloadMediaMessage } from 'baileys';
import { writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Selected channel per sender (in-memory; resets on restart)
const selected = new Map();

const NL = '@newsletter';
const isJid = (s) => typeof s === 'string' && s.endsWith(NL);
const inviteCode = (s) => s?.match(/whatsapp\.com\/channel\/([\w-]+)/i)?.[1] || null;
const looksLikeRef = (s) => !!s && (isJid(s) || !!inviteCode(s));

const HELP = `*NEO CHANNEL CONTROL*

*إدارة*
.ch create <اسم> | <وصف>
.ch info [قناة]
.ch subs [قناة]
.ch admins [قناة]
.ch mine
.ch delete [قناة] confirm

*اشتراك*
.ch follow <رابط/ID>
.ch unfollow [قناة]
.ch mute [قناة] / .ch unmute [قناة]

*إعدادات*
.ch name [قناة] <اسم>
.ch desc [قناة] <وصف>
.ch pic [قناة]   (صورة أو رد على صورة)
.ch rmpic [قناة]

*رسائل*
.ch send [قناة] <نص>
.ch fetch [قناة] [عدد]
.ch react [قناة] <serverId> <إيموجي|off>
.ch live [قناة]

*مشرفون*
.ch demote [قناة] @شخص/رقم
.ch owner [قناة] @شخص/رقم confirm

*اختيار قناة افتراضية*
.ch use <رابط/ID>

[قناة] = رابط القناة أو ID (...@newsletter)، وتُهمَل إذا اخترت قناة بـ .ch use`;

export default {
  name: 'channel',
  aliases: ['ch', 'قناة', 'قنوات'], // adjust to your alias field name if different
  category: 'owner',
  description: 'تحكم كامل بقنوات واتساب (Newsletter)',
  usage: '.ch help',
  minArgs: 0,
  cooldown: 2,
  permission: 'owner',

  async execute(sock, wrapper, argsIn, ctx) {
    // Resolve the raw Baileys message (the one that has .key) from whatever the bot passes
    const message = [wrapper, wrapper?.raw, wrapper?.msg, wrapper?.m, wrapper?.message, ctx?.message, ctx?.raw, ctx?.msg]
      .find((x) => x?.key?.remoteJid);
    const args = Array.isArray(argsIn) ? argsIn : ctx?.args || wrapper?.args || [];
    if (!message) {
      console.log('[channel debug] arg keys:', Object.keys(wrapper || {}), 'ctx keys:', Object.keys(ctx || {}));
      throw new Error('channel: raw message with key not found (see debug log)');
    }
    const chat = message.key.remoteJid;
    const sender = message.key.participant || chat;
    const reply = (text) =>
      typeof wrapper?.reply === 'function'
        ? wrapper.reply(text)
        : sock.sendMessage(chat, { text }, { quoted: message });

    const sub = (args[0] || 'help').toLowerCase();
    let rest = args.slice(1);

    // ---- helpers -----------------------------------------------------
    // Takes optional channel ref from rest[0]; falls back to selected channel.
    const takeRef = async () => {
      let ref = null;
      if (looksLikeRef(rest[0])) ref = rest.shift();
      else ref = selected.get(sender);
      if (!ref) throw new Error('حدد القناة: ضع الرابط/ID أو استعمل .ch use <رابط>');
      if (isJid(ref)) return ref;
      const code = inviteCode(ref);
      const meta = await sock.newsletterMetadata('invite', code);
      if (!meta?.id) throw new Error('تعذر الوصول للقناة من الرابط');
      return meta.id;
    };

    const takeUser = () => {
      const mentioned =
        message.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      if (mentioned) return mentioned;
      const digits = rest.find((a) => /^\+?\d{7,15}$/.test(a));
      if (!digits) throw new Error('حدد الشخص بمنشن أو برقم');
      return `${digits.replace('+', '')}@s.whatsapp.net`;
    };

    const confirmed = () => {
      const i = rest.findIndex((a) => ['confirm', 'تأكيد'].includes(a.toLowerCase()));
      if (i === -1) return false;
      rest.splice(i, 1);
      return true;
    };

    const getImageBuffer = async () => {
      const ctxInfo = message.message?.extendedTextMessage?.contextInfo;
      const quoted = ctxInfo?.quotedMessage;
      const imageMessage = message.message?.imageMessage || quoted?.imageMessage;
      if (!imageMessage) throw new Error('أرسل صورة مع الأمر أو رد على صورة');
      const key = message.message?.imageMessage
        ? message.key
        : { remoteJid: chat, id: ctxInfo.stanzaId, participant: ctxInfo.participant };
      return downloadMediaMessage(
        { key, message: { imageMessage } },
        'buffer',
        {},
        { reuploadRequest: sock.updateMediaMessage },
      );
    };

    const fmtMeta = (m) =>
      [
        `*${m.name || '—'}*`,
        `ID: ${m.id}`,
        m.description ? `الوصف: ${m.description}` : null,
        m.subscribers != null ? `المشتركون: ${m.subscribers}` : null,
        m.verification ? `التوثيق: ${m.verification}` : null,
        m.mute_state ? `الكتم: ${m.mute_state}` : null,
        m.invite ? `الرابط: https://whatsapp.com/channel/${m.invite}` : null,
      ]
        .filter(Boolean)
        .join('\n');

    // newsletterMetadata key type differs between forks ('jid' upstream, 'id' in README)
    const getMeta = async (jid) => {
      let lastErr;
      for (const type of ['jid', 'id']) {
        try {
          const m = await sock.newsletterMetadata(type, jid);
          if (m) return m;
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error('تعذر جلب بيانات القناة');
    };

    // ---- commands ----------------------------------------------------
    try {
      switch (sub) {
        case 'help':
        case 'مساعدة':
          return reply(HELP);

        case 'use':
        case 'اختيار': {
          const ref = rest[0];
          if (!looksLikeRef(ref)) throw new Error('ضع رابط القناة أو ID');
          rest = [ref];
          const jid = await takeRef();
          selected.set(sender, jid);
          return reply(`تم اختيار القناة:\n${jid}`);
        }

        case 'create':
        case 'انشاء': {
          const [name, ...d] = rest.join(' ').split('|').map((s) => s.trim());
          if (!name) throw new Error('الاستعمال: .ch create <اسم> | <وصف>');
          const r = await sock.newsletterCreate(name, d.join('|') || '');
          if (r?.id) selected.set(sender, r.id);
          return reply(`تم إنشاء القناة\n\n${fmtMeta(r || {})}`);
        }

        case 'info':
        case 'معلومات': {
          const jid = await takeRef();
          return reply(fmtMeta(await getMeta(jid)));
        }

        case 'subs':
        case 'مشتركين': {
          const jid = await takeRef();
          let n = null;
          try {
            n = await sock.newsletterSubscribers(jid);
          } catch {}
          if (n == null) n = (await getMeta(jid)).subscribers;
          return reply(`المشتركون: ${n ?? 'غير متاح'}`);
        }

        case 'admins':
        case 'مشرفين': {
          const jid = await takeRef();
          const n = await sock.newsletterAdminCount(jid);
          return reply(
            n == null
              ? 'غير متاح: يتطلب أن يكون حساب البوت مالك القناة أو مشرفًا فيها.'
              : `عدد المشرفين: ${n}`,
          );
        }

        case 'mine':
        case 'قنواتي': {
          if (typeof sock.newsletterFetchAllSubscribe !== 'function')
            throw new Error('newsletterFetchAllSubscribe غير متوفرة في نسختك من المكتبة');
          const list = await sock.newsletterFetchAllSubscribe();
          if (!list?.length) return reply('لا توجد قنوات.');
          return reply(
            list.map((c, i) => `${i + 1}. ${c.name || '—'}\n${c.id}`).join('\n\n'),
          );
        }

        case 'delete':
        case 'حذف': {
          const ok = confirmed();
          const jid = await takeRef();
          if (!ok) return reply(`⚠️ حذف القناة نهائي.\nأعد الأمر مع confirm:\n.ch delete ${jid} confirm`);
          await sock.newsletterDelete(jid);
          if (selected.get(sender) === jid) selected.delete(sender);
          return reply('تم حذف القناة.');
        }

        case 'follow':
        case 'متابعة': {
          const jid = await takeRef();
          await sock.newsletterFollow(jid);
          return reply('تمت المتابعة.');
        }
        case 'unfollow':
        case 'الغاء': {
          await sock.newsletterUnfollow(await takeRef());
          return reply('تم إلغاء المتابعة.');
        }
        case 'mute':
        case 'كتم': {
          await sock.newsletterMute(await takeRef());
          return reply('تم الكتم.');
        }
        case 'unmute':
        case 'الغاء_كتم': {
          await sock.newsletterUnmute(await takeRef());
          return reply('تم إلغاء الكتم.');
        }

        case 'name':
        case 'اسم': {
          const jid = await takeRef();
          const v = rest.join(' ').trim();
          if (!v) throw new Error('اكتب الاسم الجديد');
          await sock.newsletterUpdateName(jid, v);
          return reply('تم تغيير الاسم.');
        }
        case 'desc':
        case 'وصف': {
          const jid = await takeRef();
          const v = rest.join(' ').trim();
          if (!v) throw new Error('اكتب الوصف الجديد');
          await sock.newsletterUpdateDescription(jid, v);
          return reply('تم تغيير الوصف.');
        }
        case 'pic':
        case 'صورة': {
          const jid = await takeRef();
          const buf = await getImageBuffer();
          const tmp = join(tmpdir(), `neo-ch-${Date.now()}.jpg`);
          await writeFile(tmp, buf);
          try {
            await sock.newsletterUpdatePicture(jid, { url: tmp });
          } finally {
            await unlink(tmp).catch(() => {});
          }
          return reply('تم تغيير الصورة.');
        }
        case 'rmpic':
        case 'حذف_صورة': {
          await sock.newsletterRemovePicture(await takeRef());
          return reply('تمت إزالة الصورة.');
        }

        case 'send':
        case 'نشر': {
          const jid = await takeRef();
          const text = rest.join(' ').trim();
          if (!text) throw new Error('اكتب النص');
          await sock.sendMessage(jid, { text });
          return reply('تم النشر.');
        }
        case 'fetch':
        case 'رسائل': {
          const jid = await takeRef();
          const count = Math.min(parseInt(rest[0], 10) || 5, 20);
          const msgs = await sock.newsletterFetchMessages(jid, count);
          if (!msgs?.length) return reply('لا توجد رسائل.');
          const lines = msgs.map((m, i) => {
            const id = m.server_id ?? m.serverId ?? m.id ?? '?';
            const body = m.message || {};
            const t =
              body.conversation ||
              body.extendedTextMessage?.text ||
              body.imageMessage?.caption ||
              body.videoMessage?.caption ||
              '[وسائط]';
            return `${i + 1}. [${id}] ${String(t).slice(0, 80)}`;
          });
          return reply(lines.join('\n'));
        }
        case 'react':
        case 'تفاعل': {
          const jid = await takeRef();
          const [serverId, emoji] = rest;
          if (!serverId || !emoji) throw new Error('.ch react [قناة] <serverId> <إيموجي|off>');
          await sock.newsletterReactMessage(jid, serverId, emoji === 'off' ? null : emoji);
          return reply('تم.');
        }
        case 'live':
        case 'مباشر': {
          const r = await sock.subscribeNewsletterUpdates(await takeRef());
          return reply(r ? `تم الاشتراك في التحديثات (${r.duration}s).` : 'تعذر الاشتراك.');
        }

        case 'demote':
        case 'تنزيل': {
          const jid = await takeRef();
          await sock.newsletterDemote(jid, takeUser());
          return reply('تم تنزيل المشرف.');
        }
        case 'owner':
        case 'نقل': {
          const ok = confirmed();
          const jid = await takeRef();
          const user = takeUser();
          if (!ok)
            return reply('⚠️ نقل الملكية يفقدك التحكم بالقناة.\nأعد الأمر مع confirm في آخره.');
          await sock.newsletterChangeOwner(jid, user);
          return reply('تم نقل الملكية.');
        }

        default:
          return reply(HELP);
      }
    } catch (err) {
      return reply(`❌ ${err?.message || err}`);
    }
  },
};
