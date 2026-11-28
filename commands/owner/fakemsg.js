import { child } from '../../core/logger.js';
import { quotedKey } from '../../utils/quotedKey.js';
import { describeError, UsageError, UserError } from '../../utils/errors.js';

/**
 * .fakemsg <new text> (reply to a message) — makes the replied message look edited
 * to everyone: a hidden placeholder is sent, a protocol "edit" is relayed against it
 * as a reply to the target, then both helper messages are deleted.
 * Owner-only, groups only. Nothing is stored; the bot does not keep the new text.
 */

const log = child('fakemsg');
const MAX_TEXT = 4000;
const MESSAGE_EDIT = 14;
const TIDY_DELAY_MS = 100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Builds the key used to delete one of the helper messages sent by the bot. */
const ownKey = (chat, id) => ({ remoteJid: chat, id, fromMe: true });

/** Sends the placeholder and the protocol edit; returns both ids for cleanup. */
export const runFakeEdit = async (sock, chat, targetKey, text) => {
    const stanzaId = targetKey.id;

    const placeholderId = await sock.relayMessage(
        chat,
        { extendedTextMessage: { text: '', contextInfo: { isGroupStatus: true } } },
        {}
    );

    const editId = await sock.relayMessage(
        chat,
        {
            protocolMessage: {
                key: ownKey(chat, placeholderId),
                type: MESSAGE_EDIT,
                editedMessage: {
                    extendedTextMessage: { text, contextInfo: { isGroupStatus: false } }
                }
            }
        },
        { messageId: stanzaId }
    );

    return { placeholderId, editId };
};

export default {
    name: 'fakemsg',
    aliases: [],
    category: 'owner',
    description: 'Make the replied message look edited to everyone (fake edit).',
    usage: '<new text> (reply to a message)',
    examples: ['النص الجديد'],
    permission: 'owner',
    scope: 'group',

    async execute(sock, message, args) {
        const target = quotedKey(message);
        if (!target) throw new UsageError('📌 رد على رسالة + اكتب النص الجديد');

        const text = args.join(' ').trim();
        if (!text) throw new UsageError('📌 اكتب النص البديل');
        if (text.length > MAX_TEXT) throw new UserError(`النص طويل جدا (الحد ${MAX_TEXT} حرف).`);

        const chat = message.chat;
        let ids = null;
        try {
            ids = await runFakeEdit(sock, chat, target, text);
            await sleep(TIDY_DELAY_MS);
        } catch (error) {
            log.error({ err: describeError(error) }, 'Fake edit failed.');
            throw new UserError('❌ فشل إرسال الرسالة المعدلة: ' + (error?.message || error));
        } finally {
            if (ids) {
                await Promise.allSettled([
                    sock.sendMessage(chat, { delete: ownKey(chat, ids.placeholderId) }),
                    sock.sendMessage(chat, { delete: ownKey(chat, ids.editId) })
                ]);
            }
        }

        await sock.sendMessage(chat, { react: { text: '✅', key: message.raw.key } }).catch(() => {});
    }
};
