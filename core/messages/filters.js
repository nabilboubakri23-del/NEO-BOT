import {
    isJidBroadcast,
    isJidNewsletter,
    isJidStatusBroadcast
} from 'baileys';
import { isDuplicate, isOwnMessage } from '../../systems/security/dedupe.js';
import governor from '../../systems/antiban/index.js';

const BOOT_TIME = Math.floor(Date.now() / 1000);
const MAX_AGE_SECONDS = 60;

/** Apply the ingress filters in the same order as the original message pipeline. */
export const shouldProcessUpsert = (raw) => {
    if (!raw?.message || !raw.key?.remoteJid) return false;
    if (raw.key.fromMe && isOwnMessage(raw.key.id)) return false;

    const jid = raw.key.remoteJid;
    if (isJidStatusBroadcast(jid) || isJidBroadcast(jid)) return false;
    if (isJidNewsletter(jid) && !raw.key.fromMe) return false;
    if (isDuplicate(raw.key.id)) return false;

    governor.noteInbound(jid);
    const timestamp = Number(raw.messageTimestamp || 0);
    if (timestamp && timestamp < BOOT_TIME - MAX_AGE_SECONDS) return false;
    return true;
};
