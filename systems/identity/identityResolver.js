import { jidNormalizedUser } from 'baileys';
import { getRegisteredContactName } from '../contacts/contactStore.js';

const PN_SERVER = '@s.whatsapp.net';
const LID_SERVER = '@lid';
const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');
const isJid = (value) => typeof value === 'string' && value.includes('@');

const normalizeJid = (value) => {
    if (typeof value !== 'string' || !value.trim()) return '';
    const input = value.trim();
    if (!input.includes('@')) {
        const digits = digitsOnly(input);
        return digits ? `${digits}${PN_SERVER}` : '';
    }
    try {
        return jidNormalizedUser(input);
    } catch {
        return input;
    }
};

const pnFrom = (value) => {
    const jid = normalizeJid(value);
    if (!jid || jid.endsWith(LID_SERVER)) return '';
    if (jid.endsWith(PN_SERVER) || jid.endsWith('@c.us')) return digitsOnly(jid.split('@')[0].split(':')[0]);
    return '';
};

const lidFrom = (value) => {
    const jid = normalizeJid(value);
    return jid.endsWith(LID_SERVER) ? digitsOnly(jid.split('@')[0].split(':')[0]) : '';
};

const asJid = (value, server) => {
    if (!value) return '';
    const normalized = normalizeJid(String(value));
    if (normalized.endsWith(server)) return normalized;
    const digits = digitsOnly(String(value));
    return digits ? `${digits}${server}` : '';
};

const mappingValue = (value) => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.find((entry) => typeof entry === 'string') || '';
    if (value && typeof value === 'object') {
        return value.jid || value.lid || value.pn || value.phoneNumber || value.id || '';
    }
    return '';
};

const getMapping = async (mapping, method, value) => {
    if (typeof mapping?.[method] !== 'function' || !value) return '';
    try {
        return mappingValue(await mapping[method](value)) || '';
    } catch {
        return '';
    }
};

const getLidForPn = async (mapping, pnJid) => {
    const direct = await getMapping(mapping, 'getLIDForPN', pnJid);
    if (direct) return direct;

    if (typeof mapping?.getLIDsForPNs !== 'function') return '';
    try {
        const result = await mapping.getLIDsForPNs([pnJid]);
        if (Array.isArray(result)) return mappingValue(result[0]);
        if (result instanceof Map) return mappingValue(result.get(pnJid) || result.get(pnJid.split('@')[0]) || [...result.values()][0]);
        if (result && typeof result === 'object') {
            return mappingValue(result[pnJid] || result[pnJid.split('@')[0]] || Object.values(result)[0]);
        }
    } catch {
        // A mapping may not exist yet; retaining the known identity is safe.
    }
    return '';
};

const contactUsername = (sock, jids) => {
    const contacts = sock?.store?.contacts || sock?.contacts || {};
    for (const jid of jids.filter(Boolean)) {
        const contact = contacts[jid] || contacts[jid.split('@')[0]];
        const username = typeof contact?.username === 'string' ? contact.username : typeof contact?.userName === 'string' ? contact.userName : '';
        if (username.trim()) return username.trim().replace(/^@/, '');
    }
    return null;
};

const jidForUsername = (sock, username) => {
    const contacts = sock?.store?.contacts || sock?.contacts || {};
    const wanted = String(username || '').replace(/^@/, '').toLowerCase();
    for (const [key, contact] of Object.entries(contacts)) {
        const candidate = String(contact?.username || contact?.userName || '').replace(/^@/, '').toLowerCase();
        if (!candidate || candidate !== wanted) continue;
        const jid = contact?.jid || contact?.id || key;
        const normalized = normalizeJid(jid);
        if (normalized.endsWith(PN_SERVER) || normalized.endsWith(LID_SERVER) || normalized.endsWith('@c.us')) return normalized;
    }
    return '';
};

/**
 * Resolve a JID or message-derived identity to one safe, unified user record.
 * A known LID is a resolved identity even when WhatsApp has not exposed its PN.
 * Missing phone numbers are never inferred from LID digits.
 */
export const resolveIdentity = async (sock, input, extra = {}) => {
    const source = typeof input === 'string' ? { jid: input } : (input && typeof input === 'object' ? input : {});
    const candidates = [
        source.jid, source.id, source.sender, source.participant, source.phoneNumber,
        source.number, source.phone, source.senderNumber,
        source.participantAlt, source.remoteJidAlt,
        extra.jid, extra.id, extra.sender, extra.participant, extra.phoneNumber,
        extra.number, extra.phone, extra.senderNumber,
        extra.participantAlt, extra.remoteJidAlt
    ].filter((value) => typeof value === 'string' && value.trim());

    let number = '';
    let lid = '';
    const seenJids = [];
    for (const candidate of candidates) {
        const jid = normalizeJid(candidate);
        if (!jid) continue;
        if (!seenJids.includes(jid)) seenJids.push(jid);
        number ||= pnFrom(jid);
        lid ||= lidFrom(jid);
    }

    // Legacy project records store LIDs as digits without the @lid suffix.
    const rawLid = source.lid || source.senderLid || extra.lid || extra.senderLid || '';
    lid ||= lidFrom(rawLid) || (!isJid(rawLid) ? digitsOnly(rawLid) : '');

    const mapping = sock?.signalRepository?.lidMapping;
    if (lid && !number) {
        const pn = await getMapping(mapping, 'getPNForLID', asJid(lid, LID_SERVER));
        number = pnFrom(pn);
        if (pn) seenJids.push(normalizeJid(pn));
    }
    if (number && !lid) {
        const pnJid = asJid(number, PN_SERVER);
        const mappedLid = await getLidForPn(mapping, pnJid);
        lid = lidFrom(mappedLid);
        if (mappedLid) seenJids.push(normalizeJid(mappedLid));
    }

    const pnJid = number ? asJid(number, PN_SERVER) : null;
    const lidJid = lid ? asJid(lid, LID_SERVER) : null;
    const jid = pnJid || lidJid || seenJids.find((item) => item.endsWith(PN_SERVER) || item.endsWith(LID_SERVER)) || null;
    const phone = number || null;
    const registeredName = await getRegisteredContactName({ number, lid });
    const username = registeredName || source.username || extra.username || contactUsername(sock, [pnJid, lidJid, ...seenJids]) || null;
    const label = number || lid || '';

    return {
        jid,
        pnJid,
        lidJid,
        number,
        phone,
        lid,
        username: typeof username === 'string' ? username.replace(/^@/, '') : null,
        mention: label ? `@${label}` : null,
        isResolved: Boolean(jid)
    };
};

/** Select the target in standard WhatsApp order: explicit mention, number/JID argument, then reply. */
export const resolveMessageTarget = async (sock, message, arg) => {
    const argument = String(arg || '').trim();
    const typedIdentity = /(?:\d{6,}@(?:s\.whatsapp\.net|c\.us|lid)|\d{6,})/i.test(argument);
    let source = message?.mentions?.[0] || message?.mentionedJid?.[0] || null;

    const usernameArg = argument.match(/^@([a-z0-9._-]{1,64})$/i)?.[1] || '';
    if (!source && usernameArg) {
        source = jidForUsername(sock, usernameArg);
        if (!source) return null;
    }

    if (!source && typedIdentity) {
        const match = argument.match(/\d{6,}(?:@(?:s\.whatsapp\.net|c\.us|lid))?/i);
        source = match?.[0] || null;
    }

    if (!source && message?.quoted) {
        source = {
            jid: message.quoted.sender,
            senderNumber: message.quoted.senderNumber,
            senderLid: message.quoted.senderLid,
            participantAlt: message.quoted.participantAlt
        };
    }

    if (!source) return null;
    const target = await resolveIdentity(sock, source);
    return target.isResolved ? target : null;
};

export default resolveIdentity;
