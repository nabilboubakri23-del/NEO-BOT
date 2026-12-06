import crypto from 'node:crypto';
import config from '../config/config.js';
import subBotManager from '../systems/subbots/subBotManager.js';

/**
 * Sub-bot control API for the Relay dashboard.
 * Auth: "Authorization: Bearer <SUBBOT_CONTROL_TOKEN>" (SUBBOT_CONTROL_TOKEN, else WEB_SETUP_TOKEN; disabled when shorter than 16 chars).
 *   POST /api/subbots/start   {ownerNumber, method}  -> {session}
 *   GET  /api/subbots/status?ownerNumber=...         -> {session}
 *   POST /api/subbots/stop    {ownerNumber}          -> {ok, found}
 * Same routes under /dashboard/v1/sessions/{start,status,stop} (Relay's whatsappClient).
 * Linking supports QR and phone pairing; phone codes are also sent to the owner on WhatsApp.
 */
const tokenOk = (req) => {
    // Falls back to WEB_SETUP_TOKEN so the Relay dashboard works without a second Render variable.
    const expected = config.setupServer.subBotControlToken || config.setupServer.token;
    if (!expected || expected.length < 16) return null;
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
    method: entry.method === 'qr' ? 'qr' : 'phone',
    createdAt: entry.createdAt ? new Date(entry.createdAt).toISOString() : null,
    expiresAt: entry.expiresAt ? new Date(entry.expiresAt).toISOString()
        : entry.authDeadlineAt && entry.state !== 'connected' ? new Date(entry.authDeadlineAt).toISOString() : null,
    qrDataUrl: entry.state === 'pairing' && entry.method === 'qr' ? entry.qrDataUrl || null : null,
    pairingCode: entry.state === 'pairing' && entry.method !== 'qr' ? entry.pairingCode || null : null,
    message: entry.state === 'pairing' ? entry.method === 'qr' ? 'Open WhatsApp > Linked devices > Link a device, then scan this QR code.'
        : 'WhatsApp > Linked devices > Link with phone number, then enter the code.'
        : entry.state === 'failed' && entry.failureReason ? entry.failureReason
        : entry.state === 'failed' && entry.lastError ? `Worker error: ${entry.lastError}` : null
} : null;

const ALIASES = { '/dashboard/v1/sessions/start': '/api/subbots/start', '/dashboard/v1/sessions/status': '/api/subbots/status', '/dashboard/v1/sessions/stop': '/api/subbots/stop' };
export const isControlPath = (pathname) => pathname.startsWith('/api/subbots/') || pathname in ALIASES;

export default async function subBotControl(req, rawUrl, readBody, manager = subBotManager) {
    const url = new URL(rawUrl);
    if (ALIASES[url.pathname]) url.pathname = ALIASES[url.pathname];
    const ok = tokenOk(req);
    if (ok === null) return { status: 503, body: { error: 'BOT_CONTROL_NOT_CONFIGURED' } };
    if (!ok) return { status: 401, body: { error: 'Unauthorized' } };
    try {
        if (req.method === 'GET' && url.pathname === '/api/subbots/status') {
            return { status: 200, body: { ok: true, session: publicSession(await manager.status({ ownerNumber: number(url.searchParams.get('ownerNumber')) })) } };
        }
        const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || '{}') : {};
        if (req.method === 'POST' && url.pathname === '/api/subbots/start') {
            const ownerNumber = number(body.ownerNumber);
            const method = body.method === undefined ? 'phone' : body.method;
            if (method !== 'phone' && method !== 'qr') {
                const error = new Error('Invalid method');
                error.code = 'VALIDATION_ERROR';
                throw error;
            }
            const { entry } = await manager.start({ ownerNumber, method });
            return { status: 200, body: { ok: true, session: publicSession(entry) } };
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
