import { USyncQuery, USyncUser, jidNormalizedUser } from 'baileys';

/**
 * Linked devices per group member, read from WhatsApp's device list.
 * Device 0 is the primary phone; every other device is a linked device
 * (WhatsApp Web, Desktop, or a bot account linked to the number).
 */

const CHUNK = 50;

/** @returns {Promise<Map<string, number>>} normalized JID → number of linked devices (0 when none) */
export const linkedDeviceCounts = async (sock, jids) => {
    const counts = new Map();
    const unique = [...new Set(jids.map((jid) => jidNormalizedUser(jid)))];
    for (let i = 0; i < unique.length; i += CHUNK) {
        const query = new USyncQuery().withContext('message').withDeviceProtocol().withLIDProtocol();
        for (const jid of unique.slice(i, i + CHUNK)) query.withUser(new USyncUser().withId(jid));
        const result = await sock.executeUSyncQuery(query);
        for (const item of result?.list || []) {
            const devices = item.devices?.deviceList;
            if (!Array.isArray(devices)) continue;
            counts.set(jidNormalizedUser(item.id), devices.filter((d) => d.id !== 0).length);
        }
    }
    return counts;
};
