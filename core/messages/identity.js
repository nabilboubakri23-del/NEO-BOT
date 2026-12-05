import { personKey } from '../../utils/targets.js';
import { resolveIdentity } from '../../systems/identity/identityResolver.js';

/** Enrich the serialized message with the canonical PN/LID identity. */
export const resolveMessageIdentity = async (sock, message) => {
    const alternateJid = message.isGroup
        ? message.raw.key.participantAlt
        : message.raw.key.remoteJidAlt;
    const identity = await resolveIdentity(sock, {
        jid: message.sender,
        senderNumber: message.senderNumber,
        senderLid: message.senderLid,
        participantAlt: alternateJid
    });
    message.identity = identity;
    message.personKey = personKey(identity);
    message.senderNumber = identity.number || '';
    message.senderLid = identity.lid || '';
    message.senderJid = identity.jid || message.sender;
    message.username = identity.username;
    return message;
};
