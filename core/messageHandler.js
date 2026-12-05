import {
    getContentType,
    isJidBroadcast,
    isJidGroup,
    isJidNewsletter,
    isJidStatusBroadcast,
    jidNormalizedUser,
    normalizeMessageContent
} from 'baileys';
import { unwrapContent } from '../utils/media.js';
import config from '../config/config.js';
import commandHandler from './commandHandler.js';
import { child } from './logger.js';
import { describeError } from '../utils/errors.js';
import { isOwner, learnIdentity } from '../systems/owners/ownerStore.js';
import { learnRankIdentity } from '../systems/permissions/rankStore.js';
import { isDuplicate, isOwnMessage, rememberOwnMessage } from '../systems/security/dedupe.js';
import { getSetting } from '../systems/settings/settingsStore.js';
import { trackMessage } from '../systems/users/userStore.js';
import { countMessage } from '../systems/stats/statsStore.js';
import { pokemonStore } from '../systems/pokemon/pokemonStore.js';
import { battleManager } from '../systems/pokemon/battleManager.js';
import { dispatchBattleControl } from '../systems/pokemon/battleInput.js';
import events from './events.js';
import { isSelf, personKey } from '../utils/targets.js';
import { resolveIdentity, resolveMessageTarget } from '../systems/identity/identityResolver.js';
import governor from '../systems/antiban/index.js';

const log = child('messages');

const BOOT_TIME = Math.floor(Date.now() / 1000);
const MAX_AGE_SECONDS = 60;

// Kept here so existing imports keep working
export { rememberOwnMessage };

// FIXED: Initialize battle message sender
battleManager.setBattleMessageSender(async (groupId, text) => {
    try {
        const sock = globalThis.neoBotSock;
        if (sock) {
            await sock.sendMessage(groupId, { text });
        }
    } catch (err) {
        log.error(`Battle message send failed: ${err?.message || err}`);
    }
});

const extractText = (content, type) => {
    switch (type) {
        case 'conversation': return content.conversation;
        case 'extendedTextMessage': return content.extendedTextMessage?.text;
        case 'imageMessage': return content.imageMessage?.caption;
        case 'videoMessage': return content.videoMessage?.caption;
        case 'documentMessage': return content.documentMessage?.caption;
        default: return '';
    }
};

const extractExtraText = (content, type) => {
    const c = content[type] || {};
    switch (type) {
        case 'pollCreationMessage':
        case 'pollCreationMessageV2':
        case 'pollCreationMessageV3':
        case 'pollCreationMessageV5':
            return [c.name, ...(c.options || []).map((o) => o.optionName)].filter(Boolean).join('\n');
        case 'eventMessage': return [c.name, c.description, c.location?.name].filter(Boolean).join('\n');
        case 'locationMessage':
        case 'liveLocationMessage': return [c.name, c.address, c.comment, c.caption].filter(Boolean).join('\n');
        case 'documentMessage': return c.fileName || '';
        case 'contactMessage': return c.displayName || '';
        case 'contactsArrayMessage': return [c.displayName, ...(c.contacts || []).map((x) => x.displayName)].filter(Boolean).join('\n');
        case 'groupInviteMessage': return [c.groupName, c.caption].filter(Boolean).join('\n');
        default: return '';
    }
};

const extractSelection = (content, type) => {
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

const MEDIA_TYPES = {
    imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio',
    documentMessage: 'document', stickerMessage: 'sticker'
};

const serialize = (sock, raw) => {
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
        mentions: (context?.mentionedJid || []).map((j) => jidNormalizedUser(j)),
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

const serializeEdit = (sock, raw) => {
    const content = normalizeMessageContent(raw.message);
    const proto = content?.protocolMessage;
    if (!proto || proto.type !== EDIT_TYPE || !proto.editedMessage || !proto.key) return null;
    const original = {
        ...proto.key,
        remoteJid: raw.key.remoteJid,
        ...(raw.key.participant ? { participant: raw.key.participant } : {}),
        ...(raw.key.participantAlt ? { participantAlt: raw.key.participantAlt } : {})
    };
    const message = serialize(sock, { ...raw, key: { ...raw.key, ...original }, message: proto.editedMessage });
    if (message) message.isEdit = true;
    return message;
};

const resolvePhoneNumber = async (sock, message) => {
    const alt = message.isGroup ? message.raw.key.participantAlt : message.raw.key.remoteJidAlt;
    const identity = await resolveIdentity(sock, {
        jid: message.sender,
        senderNumber: message.senderNumber,
        senderLid: message.senderLid,
        participantAlt: alt
    });
    message.identity = identity;
    message.personKey = personKey(identity);
    message.senderNumber = identity.number || '';
    message.senderLid = identity.lid || '';
    message.senderJid = identity.jid || message.sender;
    message.username = identity.username;
};

const announcePokemonSpawn = async (sock, groupId, spawn) => {
    if (!spawn?.name) return;

    let spawnText =
        `🌿 *A wild ${spawn.name} appeared!* 🌿\n\n` +
        `Type \`${config.bot.prefix}catch ${spawn.name}\` to catch it!\n\n` +
        `⏳ _Hurry! It will flee in 2 minutes!_`;

    if (spawn.rarity === 'easter egg') {
        spawnText =
            `\n` +
            `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  👑  *:･ﾟ✧*:･ﾟ✧\n` +
            `⠀⠀⠀⠀ *MYSTERIOUS ANOMALY*\n` +
            `⠀⠀⠀ ✧･ﾟ: *✧･ﾟ:*  💎  *:･ﾟ✧*:･ﾟ✧\n\n` +
            `ꕥ 𝗘𝗡𝗧𝗜𝗧𝗬 »  *${spawn.name.toUpperCase()}*\n` +
            `ꕥ 𝗥𝗔𝗥𝗜𝗧𝗬 »  🌟 EASTER EGG 🌟\n\n` +
            `> _Type \`${config.bot.prefix}catch ${spawn.name}\` to claim this divine artifact!_\n\n` +
            `⏳ _Hurry before it vanishes into the void!_`;
    }

    try {
        if (spawn.cardImage) {
            await sock.sendMessage(groupId, {
                image: { url: spawn.cardImage },
                caption: spawnText
            });
        } else {
            await sock.sendMessage(groupId, { text: spawnText });
        }
        pokemonStore.markSpawnSent(groupId);
    } catch (err) {
        log.warn(`Pokemon spawn image failed for ${groupId}: ${err?.message || err}`);
        try {
            await sock.sendMessage(groupId, { text: spawnText });
            pokemonStore.markSpawnSent(groupId);
        } catch (textErr) {
            log.error(`Pokemon spawn announce failed for ${groupId}: ${textErr?.message || textErr}`);
        }
    }
};

export async function announceRestoredPokemonSpawns(sock) {
    for (const [groupId, spawn] of pokemonStore.getUnannouncedSpawns()) {
        await announcePokemonSpawn(sock, groupId, spawn);
    }
}

export const handleUpsert = async (sock, { messages, type }) => {
    if (type !== 'notify') return;

    // FIXED: Store sock reference for battle messages
    globalThis.neoBotSock = sock;

    for (const raw of messages) {
        try {
            if (!raw?.message || !raw.key?.remoteJid) continue;
            if (raw.key.fromMe && isOwnMessage(raw.key.id)) continue;
            const jid = raw.key.remoteJid;
            if (isJidStatusBroadcast(jid) || isJidBroadcast(jid)) continue;
            if (isJidNewsletter(jid) && !raw.key.fromMe) continue;
            if (isDuplicate(raw.key.id)) continue;
            governor.noteInbound(jid);

            const ts = Number(raw.messageTimestamp || 0);
            if (ts && ts < BOOT_TIME - MAX_AGE_SECONDS) continue;

            const edit = serializeEdit(sock, raw);
            if (edit) {
                await resolvePhoneNumber(sock, edit);
                if (!edit.fromMe) await events.barrier('message:edit', { sock, message: edit });
                continue;
            }

            const message = serialize(sock, raw);
            if (!message) continue;
            await resolvePhoneNumber(sock, message);
            if (!message.fromMe && isOwner(message)) await learnIdentity(message).catch(() => {});
            if (!message.fromMe) learnRankIdentity(message);

            countMessage();
            if (!message.fromMe && getSetting('autoRead')) sock.readMessages?.([raw.key]).catch(() => {});

            if (!message.fromMe && !(await events.barrier('message', { sock, message }))) continue;

            if (!message.fromMe && message.isGroup && !message.text.startsWith(config.bot.prefix)) {
                try {
                    const spawn = await pokemonStore.countMessage(message.chat);
                    if (spawn) {
                        announcePokemonSpawn(sock, message.chat, spawn).catch((e) => {
                            log.error(`Pokemon spawn announce error: ${e?.message || e}`);
                        });
                    }
                } catch (e) {
                    log.warn(`Pokemon countMessage failed: ${e?.message || e}`);
                }
            }

            const isCommand = message.text.startsWith(config.bot.prefix);
            if (message.fromMe && !message.selectionId && !isCommand) {
                await events.emit('message:self', { sock, message });
                continue;
            }

            if (message.selectionId) {
                await commandHandler.handleSelection(sock, message);
            } else if (isCommand) {
                const battleInput = dispatchBattleControl(message, battleManager);
                if (!battleInput.handled) await commandHandler.handleCommand(sock, message);
            } else if (!message.fromMe) {
                // FIXED: Check for battle input (.attack, .defence)
                if (message.isGroup && message.text) {
                    const battleResult = dispatchBattleControl(message, battleManager);
                    if (!battleResult.handled) {
                        trackMessage(message);
                    }
                    // If handled, the battle cycle continues via battleManager's internal loop
                } else {
                    trackMessage(message);
                }
            }
        } catch (error) {
            log.error(`Message processing failed: ${describeError(error)}`);
        }
    }
};
