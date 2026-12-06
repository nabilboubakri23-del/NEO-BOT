import { child } from './logger.js';
import { describeError } from '../utils/errors.js';
import events from './events.js';
import { rememberOwnMessage } from '../systems/security/dedupe.js';
import { shouldProcessUpsert } from './messages/filters.js';
import { serializeEdit, serializeMessage } from './messages/serialize.js';
import { resolveMessageIdentity } from './messages/identity.js';
import { routeMessage } from './messages/route.js';
import { messageProcessingQueue } from './messages/processingQueue.js';
import {
    announceRestoredPokemonSpawns,
    setPokemonMessageSocket
} from '../systems/pokemon/messageIntegration.js';

const log = child('messages');

// Compatibility exports retained for existing imports.
export { rememberOwnMessage, announceRestoredPokemonSpawns };

/** Receive a Baileys upsert, normalize each message, and delegate its processing. */
export const handleUpsert = async (sock, { messages, type }) => {
    if (type !== 'notify') return;
    setPokemonMessageSocket(sock);

    const jobs = messages.map((raw) => {
        const chat = raw?.key?.remoteJid || raw?.key?.id || 'unknown';
        return messageProcessingQueue.enqueue(chat, async () => {
            try {
                // Statuses have their own lifecycle and must not enter ordinary chat routing.
                if (raw?.key?.remoteJid === 'status@broadcast') {
                    await events.emit('status:update', { sock, raw, type });
                    return;
                }

                if (!shouldProcessUpsert(raw)) return;

                const edit = serializeEdit(sock, raw);
                if (edit) {
                    await resolveMessageIdentity(sock, edit);
                    if (!edit.fromMe) await events.barrier('message:edit', { sock, message: edit });
                    return;
                }

                const message = serializeMessage(sock, raw);
                if (!message) return;
                await resolveMessageIdentity(sock, message);
                await routeMessage(sock, message);
            } catch (error) {
                log.error(`Message processing failed: ${describeError(error)}`);
            }
        });
    });
    await Promise.all(jobs);
};
