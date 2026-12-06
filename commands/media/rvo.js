// src/commands/tools/viewonce.js
// Command: .vv (reply to a view-once message)
// Description: Recovers view-once media (image, video, audio) and resends it.

import {
  downloadMediaMessage,
  downloadContentFromMessage,
  normalizeMessageContent
} from 'baileys'; // Adjust package name if using raoltech/baileys
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('viewonce');
const panel = (title, lines) => box(title, lines);

// ============================================================
// Helpers
// ============================================================
function getChatJid(message) {
  return (
    message?.key?.remoteJid ||
    message?.chat ||
    message?.from ||
    message?.jid ||
    message?.msg?.key?.remoteJid ||
    null
  );
}

// استخراج contextInfo بشكل آمن ليتوافق مع جميع أشكال رسائل البوت
function extractContextInfo(message) {
  // 1. من البنية الخام (message.message)
  const rawMsg = message?.message || message?.msg?.message || {};
  const normalized = normalizeMessageContent(rawMsg) || {};
  
  let ctx = Object.values(normalized).find(
    (v) => v && typeof v === 'object' && v.contextInfo?.stanzaId
  )?.contextInfo;

  // 2. من message.msg
  if (!ctx?.stanzaId && message?.msg?.contextInfo) {
    ctx = message.msg.contextInfo;
  }

  // 3. من message.quoted (البنية الشائعة في النيو بوت)
  if (!ctx?.stanzaId && message?.quoted) {
    const q = message.quoted;
    // بعض المكتبات تخزن الـ stanzaId مباشرة في m.quoted
    if (q.id || q.key?.id) {
      ctx = {
        stanzaId: q.id || q.key?.id,
        participant: q.sender || q.key?.participant,
        quotedMessage: q.message || q.msg?.message
      };
    }
  }

  return ctx || null;
}

function unwrapViewOnce(message) {
  let cur = message;
  let viewOnce = false;

  for (let i = 0; i < 6 && cur; i++) {
    const vo =
      cur.viewOnceMessage ||
      cur.viewOnceMessageV2 ||
      cur.viewOnceMessageV2Extension;
    if (vo?.message) {
      viewOnce = true;
      cur = vo.message;
      continue;
    }
    const wrap = cur.ephemeralMessage || cur.documentWithCaptionMessage;
    if (wrap?.message) {
      cur = wrap.message;
      continue;
    }
    break;
  }

  const type = cur?.imageMessage
    ? 'image'
    : cur?.videoMessage
      ? 'video'
      : cur?.audioMessage
        ? 'audio'
        : null;

  const media = type ? cur[`${type}Message`] : null;
  if (media?.viewOnce) viewOnce = true;

  return { cur, type, media, viewOnce };
}

async function safeReply(sock, message, chatJid, text) {
  try {
    if (typeof message?.reply === 'function') return await message.reply(text);
    if (chatJid) return await sock.sendMessage(chatJid, { text }, { quoted: message });
  } catch (err) {
    log.error({ err: err.message }, 'safeReply failed');
  }
}

// ============================================================
// Command
// ============================================================
export default {
  name: 'vv',
  aliases: ['vo', 'viewonce', 'viewmedia', 'rvo'],
  category: 'tools',
  description: 'Recovers view-once media (image, video, audio) and resends it.',
  usage: '(reply to a view-once message)',
  permission: 'vip',
  cooldown: 5,

  async execute(sock, message, args, ctx) {
    const chatJid = getChatJid(message);
    if (!chatJid) return;

    const notes = [];

    try {
      const contextInfo = extractContextInfo(message);

      // طباعة للتشخيص في السيرفر
      log.info({ 
        hasCtx: !!contextInfo, 
        stanzaId: contextInfo?.stanzaId,
        hasQuoted: !!message.quoted,
        hasMsg: !!message.msg
      }, 'Context check for view-once');

      if (!contextInfo?.stanzaId) {
        return safeReply(sock, message, chatJid, panel('VIEW ONCE', [
          '❌ Reply to a view-once image, video, or voice note with `.vv`'
        ]));
      }

      const key = {
        remoteJid: chatJid,
        id: contextInfo.stanzaId,
        ...(contextInfo.participant ? { participant: contextInfo.participant } : {}),
        ...(message.key?.remoteJidAlt ? { remoteJidAlt: message.key.remoteJidAlt } : {})
      };

      const storedOriginal =
        typeof global.getStoredWAMessage === 'function'
          ? global.getStoredWAMessage(key)
          : null;

      // توسيع نطاق المصادر لتشمل m.quoted مباشرة
      const sources = [
        ['original copy', storedOriginal],
        ['quoted copy', contextInfo.quotedMessage || message.quoted?.message || message.msg?.message]
      ].filter(([, msg]) => Boolean(msg));

      if (!sources.length) {
        return safeReply(sock, message, chatJid, panel('VIEW ONCE', [
          '❌ No copy of this message found in bot memory (likely sent before the bot started).'
        ]));
      }

      let buffer = null;
      let found = null;

      for (const [label, source] of sources) {
        const u = unwrapViewOnce(source);
        if (!u.type || !u.media) {
          notes.push(`${label}: No media found`);
          continue;
        }

        notes.push(
          `${label}: ${u.type}${u.viewOnce ? ' (view-once)' : ''}, mediaKey ${u.media.mediaKey ? 'yes' : 'NO'}, directPath ${u.media.directPath ? 'yes' : 'NO'}`
        );

        try {
          buffer = await downloadMediaMessage(
            { key, message: u.cur },
            'buffer',
            {},
            {
              logger: sock.logger,
              reuploadRequest: (msg) => sock.updateMediaMessage(msg)
            }
          );
        } catch (e1) {
          notes.push(`${label} downloadMediaMessage error: ${e1?.message || e1}`);
          try {
            const stream = await downloadContentFromMessage(u.media, u.type);
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            buffer = Buffer.concat(chunks);
          } catch (e2) {
            notes.push(`${label} fallback error: ${e2?.message || e2}`);
            buffer = null;
          }
        }

        if (Buffer.isBuffer(buffer) && buffer.length > 0) {
          found = u;
          break;
        }
        buffer = null;
      }

      if (!found || !buffer) {
        throw new Error('Failed to download media');
      }

      const caption = found.media.caption || '';

      if (found.type === 'image') {
        await sock.sendMessage(
          chatJid,
          { image: buffer, caption, mimetype: found.media.mimetype || 'image/jpeg' },
          { quoted: message.raw || message }
        );
      } else if (found.type === 'video') {
        await sock.sendMessage(
          chatJid,
          { video: buffer, caption, mimetype: found.media.mimetype || 'video/mp4' },
          { quoted: message.raw || message }
        );
      } else {
        await sock.sendMessage(
          chatJid,
          {
            audio: buffer,
            mimetype: found.media.mimetype || 'audio/ogg; codecs=opus',
            ptt: Boolean(found.media.ptt)
          },
          { quoted: message.raw || message }
        );
      }
    } catch (error) {
      log.error({ err: error.message }, 'View-once recovery failed');
      await safeReply(
        sock,
        message,
        chatJid,
        panel('VIEW ONCE', [
          `❌ Failed to recover media: ${error?.message || error}`,
          '',
          '🔎 Details:',
          ...(notes.length ? notes : ['(none)']),
          '',
          '💡 Reply to the message before opening it on your phone.'
        ])
      );
    }
  }
};