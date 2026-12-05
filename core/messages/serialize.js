import {
    getContentType,
    isJidGroup,
    jidNormalizedUser,
    normalizeMessageContent
} from 'baileys';
import { unwrapContent } from '../../utils/media.js';
import { isSelf } from '../../utils/targets.js';
import { resolveMessageTarget } from '../../systems/identity/identityResolver.js';

const MEDIA_TYPES = {
    imageMessage: 'image',
    videoMessage: 'video',
    audioMessage: 'audio',
    documentMessage: 'document',
    stickerMessage: 'sticker'
};

export const extractText = (content, type) => {
    switch (type) {
        case 'conversation': return content.conversation;
        case 'extendedTextMessage': return content.extendedTextMessage?.text;
        case 'imageMessage': return content.imageMessage?.caption;
        case 'videoMessage': return content.videoMessage?.caption;
        case 'documentMessage': return content.documentMessage?.caption;
        default: return '';
    }
};

export const extractExtraText = (content, type) => {
    const value = content[type] || {};
    switch (type) {
        case 'pollCreationMessage':
        case 'pollCreationMessageV2':
        case 'pollCreationMessageV3':
        case 'pollCreationMessageV5':
            return [value.name, ...(value.options || []).map((option) => option.optionName)].filter(Boolean).join('\n');
        case 'eventMessage': return [value.name, value.description, value.location?.name].filter(Boolean).join('\n');
        case 'locationMessage':
        case 'liveLocationMessage': return [value.name, value.address, value.comment, value.caption].filter(Boolean).join('\n');
        case 'documentMessage': return value.fileName || '';
        case 'contactMessage': return value.displayName || '';
        case 'contactsArrayMessage': return [value.displayName, ...(value.contacts || []).map((contact) => contact.displayName)].filter(Boolean).join('\n');
        case 'groupInviteMessage': return [value.groupName, value.caption].filter(Boolean).join('\n');
        default: return '';
    }
};

export const extractSelection = (content, type) => {
    switch (type) {
        case 'interactiveResponseMessage': {
            const params = content.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
            if (!params) return null;
            try {
                return JSON.parse(params).id ?? null;
            } catch {
                return null;
            }
        }
        case 'listResponseMessage': return content.listResponseMessage?.singleSelectReply?.selectedRowId ?? null;
        case 'buttonsResponseMessage': return content.buttonsResponseMessage?.selectedButtonId ?? null;
        case 'templateButtonReplyMessage': return content.templateButtonReplyMessage?.selectedId ?? null;
        default: return null;
    }
};

export const serializeMessage = (sock, raw) => {
    const content = unwrapContent(raw.message);
    if (!content) return null;
    const type = getContentType(content);
    if (!type || type === 'protocolMessage' || type === 'reactionMessage') return null;

    const chat = raw.key.remoteJid;
    const isGroup = isJidGroup(chat);
    const sender = jidNormalizedUser(isGroup ? raw.key.participant : chat);
    const senderPn = jidNormalizedUser(isGroup ? raw.key.participantAlt || raw.key.participant : raw.key.remoteJidAlt || chat);
    let mediaType = MEDIA_TYPES[type] || null;
    const context = content[type]?.contextInfo || null;
    const quoted = context?.quotedMessage
        ? {
              id: context.stanzaId,
              sender: context.participant ? jidNormalizedUser(context.participant) : chat,
              senderNumber: context.participantAlt && !String(context.participantAlt).endsWith('@lid') ? jidNormalizedUser(context.participantAlt).split('@')[0] : '',
              senderLid: String(context.participant || '').endsWith('@lid') ? jidNormalizedUser(context.participant).split('@')[0] : String(context.participantAlt || '').endsWith('@lid') ? jidNormalizedUser(context.participantAlt).split('@')[0] : '',
              participantAlt: context.participantAlt || null,
              message: context.quotedMessage,
              type: getContentType(context.quotedMessage),
              text: (extractText(context.quotedMessage, getContentType(context.quotedMessage)) || '').trim(),
              key: {
                  remoteJid: chat,
                  id: context.stanzaId,
                  fromMe: isSelf(sock, context.participant || (isGroup ? '' : chat)),
                  ...(isGroup && context.participant ? { participant: context.participant } : {})
              }
          }
        : null;
    if (type === 'audioMessage' && content.audioMessage?.ptt) mediaType = 'voice';

    const message = {
        raw,
        id: raw.key.id,
        chat,
        isGroup,
        sender,
        fromMe: Boolean(raw.key.fromMe),
        senderNumber: senderPn && (senderPn.endsWith('@s.whatsapp.net') || senderPn.endsWith('@c.us')) ? senderPn.split('@')[0] : '',
        senderLid: sender.endsWith('@lid') ? sender.split('@')[0] : senderPn.endsWith('@lid') ? senderPn.split('@')[0] : '',
        senderJid: sender,
        pushName: raw.pushName || '',
        type,
        mediaType,
        text: (extractText(content, type) || '').trim(),
        extraText: extractExtraText(content, type),
        selectionId: extractSelection(content, type),
        quoted,
        mentions: (context?.mentionedJid || []).map((jid) => jidNormalizedUser(jid)),
        timestamp: Number(raw.messageTimestamp || 0),
        receivedAt: Date.now(),
        reply: (payload) => sock.sendMessage(chat, typeof payload === 'string' ? { text: payload } : payload, { quoted: raw }),
        send: (payload) => sock.sendMessage(chat, typeof payload === 'string' ? { text: payload } : payload),
        react: (emoji) => sock.sendMessage(chat, { react: { text: emoji, key: raw.key } })
    };
    message.resolveTarget = (arg) => resolveMessageTarget(sock, message, arg);
    return message;
};

const EDIT_TYPE = 14;

export const serializeEdit = (sock, raw) => {
    const content = normalizeMessageContent(raw.message);
    const proto = content?.protocolMessage;
    if (!proto || proto.type !== EDIT_TYPE || !proto.editedMessage || !proto.key) return null;
    const original = {
        ...proto.key,
        remoteJid: raw.key.remoteJid,
        ...(raw.key.participant ? { participant: raw.key.participant } : {}),
        ...(raw.key.participantAlt ? { participantAlt: raw.key.participantAlt } : {})
    };
    const message = serializeMessage(sock, { ...raw, key: { ...raw.key, ...original }, message: proto.editedMessage });
    if (message) message.isEdit = true;
    return message;
};
