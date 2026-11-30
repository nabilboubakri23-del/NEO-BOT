import crypto from 'node:crypto';
import config from '../config/config.js';
import subBotManager from '../systems/subbots/subBotManager.js';

/**
 * Sub-bot control API for the Relay dashboard.
 * Auth: "Authorization: Bearer <SUBBOT_CONTROL_TOKEN>" (disabled when the token is unset or shorter than 24 chars).
 *   POST /api/subbots/start   {ownerNumber, method}  -> {session}
 *   GET  /api/subbots/status?ownerNumber=...         -> {session}
 *   POST /api/subbots/stop    {ownerNumber}          -> {ok, found}
 * Linking uses a pairing code (method "phone"); the code is also sent to the owner on WhatsApp.
 */
const tokenOk = (req) => {
    const expected = config.setupServer.subBotControlToken;
    if (!expected || expected.length < 24) return null;
    const given = Buffer.from(req.headers.authorization?.replace(/^Bearer\s+/i, '') || '');
    const want = Buffer.from(expected);
    return given.length === want.length && crypto.timingSafeEqual(given, want);
};

const number = (value) => {
    const n = String(value || '').replace(/\D/g, '');
    if (!/^[1-9]\d{6,14}$/.test(n)) {
        const error = new Error('Invalid ownerNumber');
        error.code = 'VALIDATION_ERROR';
        throw error;
    }
    return n;
};

export const publicSession = (entry) => entry ? {
    state: entry.state,
    method: 'phone',
    createdAt: entry.createdAt ? new Date(entry.createdAt).toISOString() : null,
    expiresAt: entry.expiresAt ? new Date(entry.expiresAt).toISOString()
        : entry.authDeadlineAt && entry.state !== 'connected' ? new Date(entry.authDeadlineAt).toISOString() : null,
    qrDataUrl: null,
    pairingCode: entry.state === 'pairing' ? entry.pairingCode || null : null,
    message: entry.state === 'pairing' ? 'WhatsApp > Linked devices > Link with phone number, then enter the code.' : null
} : null;

export default async function subBotControl(req, url, readBody, manager = subBotManager) {
    const ok = tokenOk(req);
    if (ok === null) return { status: 503, body: { error: 'BOT_CONTROL_NOT_CONFIGURED' } };
    if (!ok) return { status: 401, body: { error: 'Unauthorized' } };
    try {
        if (req.method === 'GET' && url.pathname === '/api/subbots/status') {
            return { status: 200, body: { session: publicSession(await manager.status({ ownerNumber: number(url.searchParams.get('ownerNumber')) })) } };
        }
        const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || '{}') : {};
        if (req.method === 'POST' && url.pathname === '/api/subbots/start') {
            const { entry } = await manager.start({ ownerNumber: number(body.ownerNumber) });
            return { status: 200, body: { session: publicSession(entry) } };
        }
        if (req.method === 'POST' && url.pathname === '/api/subbots/stop') {
            const { found } = await manager.stop({ ownerNumber: number(body.ownerNumber) });
            return { status: 200, body: { ok: true, found } };
        }
        return { status: 404, body: { error: 'Not found' } };
    } catch (error) {
        return { status: error.code === 'VALIDATION_ERROR' ? 400 : 409, body: { error: error.message } };
    }
}
