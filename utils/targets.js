import { resolveIdentity, resolveMessageTarget } from '../systems/identity/identityResolver.js';

/**
 * Resolve a command target centrally from a mention, typed phone/JID, or reply.
 * Legacy `number` and numeric-only `lid` fields remain available to existing stores.
 */
export const resolveUserTarget = (sock, message, arg) => resolveMessageTarget(sock, message, arg);

/** Message-first form for command modules and plugins. */
export const resolveTarget = (message, sock, arg) => resolveMessageTarget(sock, message, arg);

/** Resolve an arbitrary JID or identity record through the central resolver. */
export { resolveIdentity };

export const describeTarget = (t) => [t?.number && `+${t.number}`, t?.lid && `LID ${t.lid}`].filter(Boolean).join('  ') || 'unknown';

/** True when the first argument named the target itself (a number, JID or "@mention"). */
export const isTargetArg = (arg) => /\d{6,}/.test(String(arg || '')) || String(arg || '').startsWith('@');

/** JID to act on for a target: PN when known, otherwise its LID. */
export const targetJid = (t) => t?.jid || t?.pnJid || (t?.number ? `${t.number}@s.whatsapp.net` : t?.lid ? `${t.lid}@lid` : '');

/** The sender of a message as a legacy-compatible target ({ number, lid }). */
export const senderOf = (message) => ({
    number: message?.senderNumber || '',
    lid: message?.senderLid || '',
    jid: message?.senderJid || message?.sender || null,
    phone: message?.senderNumber || null,
    username: message?.username || null,
    isResolved: Boolean(message?.senderJid || message?.sender || message?.senderNumber || message?.senderLid)
});

/** Storage key for a person: the number when known, otherwise the LID (digits only). */
export const personKey = (who) => String(who?.number || who?.lid || '').replace(/\D/g, '');

/** True when a stored { number, lid } record is the same person as `who`. */
export const samePerson = (record, who) => {
    if (!record || !who) return false;
    const n = String(who.number || '');
    const l = String(who.lid || '');
    return Boolean((n && record.number === n) || (l && record.lid === l));
};

/** Finds the record of `who` in an object keyed by personKey (falls back to a scan by LID / number). */
export const findPerson = (map, who) => {
    if (!map) return null;
    const key = personKey(who);
    if (key && map[key]) return { key, record: map[key] };
    for (const [k, record] of Object.entries(map)) if (samePerson(record, who)) return { key: k, record };
    return null;
};

/** True when a JID (phone number or LID form) is the linked bot account itself. */
export const isSelf = (sock, jid) => {
    if (!jid) return false;
    const user = String(jid).split('@')[0].split(':')[0];
    const me = sock?.user || {};
    return [me.id, me.lid].filter(Boolean).some((j) => String(j).split('@')[0].split(':')[0] === user);
};
