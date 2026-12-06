import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Mutex } from 'async-mutex';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../../config/config.js';
import docStore from '../database/docStore.js';
import { child as makeLogger } from '../../core/logger.js';
import { describeError } from '../../utils/errors.js';

const log = makeLogger('subbots');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAX_RUNTIME_MS = 4 * 60 * 60 * 1000;
const AUTH_TIMEOUT_MS = 10 * 60 * 1000;
const GRACEFUL_STOP_MS = 6000;
const VALID_PHONE = /^\d{7,15}$/;
const WORKER_STAGES = new Set([
    'boot', 'database-ready', 'plugins-ready', 'fresh-session', 'saved-session-found',
    'auth-method-selected', 'waiting-for-handshake', 'handshake-received', 'pairing-code-ready', 'auth-failed', 'connection-closed'
]);

export const subBotOwnerKey = (phone) => crypto.createHash('sha256').update(String(phone)).digest('hex').slice(0, 24);
export const subBotPaths = (rootDir, ownerKey) => {
    if (!/^[a-f0-9]{24}$/.test(ownerKey)) throw new TypeError('Invalid sub-bot owner key.');
    const base = path.resolve(rootDir, 'storage', 'subbots', ownerKey);
    return { base, session: path.join(base, 'session'), data: path.join(base, 'data') };
};
export const cappedExpiry = (connectedAt, requestedRuntimeMs = MAX_RUNTIME_MS) =>
    connectedAt + Math.min(MAX_RUNTIME_MS, Math.max(60_000, Number(requestedRuntimeMs) || MAX_RUNTIME_MS));

export const makeSubBotEnv = ({ baseEnv = process.env, ownerNumber, ownerKey, method = 'phone', expiresAt = 0, authDeadlineAt = 0, rootDir = ROOT }) => {
    const paths = subBotPaths(rootDir, ownerKey);
    const authMethod = method === 'qr' ? 'qr' : 'phone';
    const mongoBase = String(baseEnv.MONGODB_DB || 'neobot').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 34) || 'neobot';
    return {
        ...baseEnv,
        SUBBOT_WORKER: '1',
        SUBBOT_ID: ownerKey,
        SUBBOT_OWNER_NUMBER: ownerNumber,
        SUBBOT_EXPIRES_AT: String(expiresAt || 0),
        SUBBOT_AUTH_DEADLINE: String(expiresAt ? 0 : authDeadlineAt || Date.now() + AUTH_TIMEOUT_MS),
        SUBBOT_AUTH_METHOD: authMethod,
        BOT_NAME: 'NEO Sub Bot',
        MAIN_OWNER: ownerNumber,
        OWNER_NUMBERS: '',
        AUTH_METHOD: authMethod,
        PAIRING_NUMBER: authMethod === 'phone' ? ownerNumber : '',
        WEB_SETUP_ENABLED: 'false',
        KEEP_ALIVE_URL: '',
        SESSION_DIR: paths.session,
        BOT_DATA_DIR: paths.data,
        ...(baseEnv.MONGODB_URI ? { MONGODB_DB: `${mongoBase}_sub_${ownerKey}` } : {})
    };
};

const digits = (value) => String(value || '').replace(/\D/g, '');
const privateJid = (number) => `${number}@s.whatsapp.net`;

/**
 * Owns one isolated worker process per WhatsApp owner. The registry is metadata only;
 * credentials live exclusively under the owner's hashed storage directory or its own Mongo DB.
 */
class SubBotManager {
    constructor({ store = docStore, spawnProcess = spawn, rootDir = ROOT, maxActive = config.subBot.maxActive } = {}) {
        this.store = store;
        this.spawnProcess = spawnProcess;
        this.rootDir = rootDir;
        this.maxActive = Math.max(1, Math.min(25, Number(maxActive) || 10));
        this.registry = null;
        this.ready = null;
        this.mainSocket = null;
        this.children = new Map();
        this.timers = new Map();
        this.intentionalStops = new Set();
        this.stoppingEntries = new Map();
        this.operationLock = new Mutex();
    }

    async init() {
        this.ready ||= this.store.open('subBotRegistry', () => ({ entries: {} })).then((value) => {
            this.registry = value && typeof value === 'object' ? value : { entries: {} };
            if (!this.registry.entries || typeof this.registry.entries !== 'object' || Array.isArray(this.registry.entries)) this.registry.entries = {};
            return this.registry;
        }).catch((error) => {
            this.ready = null;
            throw error;
        });
        return this.ready;
    }

    async #save() {
        await this.init();
        this.store.touch('subBotRegistry');
        await this.store.saveNow('subBotRegistry');
    }

    setMainSocket(sock) {
        this.mainSocket = sock;
    }

    async resume(sock) {
        this.mainSocket = sock || this.mainSocket;
        await this.init();
        for (const [key, entry] of Object.entries(this.registry.entries)) {
            if (!['starting', 'pairing', 'connected', 'restarting'].includes(entry.state)) continue;
            const deadline = entry.expiresAt || entry.authDeadlineAt || 0;
            if (deadline && deadline <= Date.now()) {
                const wasConnected = Boolean(entry.connectedAt);
                await this.#stopEntry(key, entry, wasConnected ? 'expired' : 'failed', true);
                await this.#notify(entry, wasConnected
                    ? 'انتهت مدة البوت الفرعي (٤ ساعات). أرسل .subbot start لإنشاء جلسة جديدة.'
                    : 'انتهت مهلة الربط. أرسل .subbot start لطلب رمز ربط جديد.');
                continue;
            }
            if (!this.children.has(key)) this.#spawnWorker(key, entry);
            this.#scheduleDeadline(key, entry);
        }
    }

    /** Stop child processes without logging out; encrypted sessions resume after a host restart. */
    async shutdown() {
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
        await Promise.all([...this.children.entries()].map(async ([key, child]) => {
            this.intentionalStops.add(key);
            const exited = new Promise((resolve) => {
                if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
                const timer = setTimeout(() => resolve(false), GRACEFUL_STOP_MS);
                timer.unref?.();
                child.once('exit', () => { clearTimeout(timer); resolve(true); });
            });
            try { child.send({ type: 'suspend' }); } catch { /* process may already have closed */ }
            const graceful = await exited;
            if (!graceful) child.kill('SIGTERM');
            if (!graceful) await new Promise((resolve) => {
                const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
                child.once('exit', () => { clearTimeout(timer); resolve(); });
            });
            if (this.children.get(key) === child) this.children.delete(key);
            this.intentionalStops.delete(key);
        }));
    }

    async start({ ownerNumber, ownerLid = '', sock, method } = {}) {
        await this.init();
        this.mainSocket = sock || this.mainSocket;
        const number = digits(ownerNumber);
        if (!VALID_PHONE.test(number)) throw new Error('تعذر تحديد رقم واتساب صالح لحسابك. استخدم الأمر في محادثة خاصة.');
        if (method !== undefined && method !== 'phone' && method !== 'qr') throw new Error('Invalid sub-bot authentication method.');
        const requestedMethod = method || null;
        const key = subBotOwnerKey(number);
        return this.operationLock.runExclusive(async () => {
            const existing = this.registry.entries[key];
            if (existing && this.children.has(key) && ['starting', 'pairing', 'connected', 'restarting'].includes(existing.state)
                && (!requestedMethod || (existing.method || 'phone') === requestedMethod)) {
                return { entry: existing, alreadyRunning: true };
            }

            const active = Object.values(this.registry.entries).filter((item) => ['starting', 'pairing', 'connected', 'restarting'].includes(item.state)).length;
            if (active >= this.maxActive && !existing) throw new Error(`وصل النظام إلى الحد الأقصى (${this.maxActive}) للبوتات الفرعية المتزامنة.`);

            const authMethod = requestedMethod || existing?.method || 'phone';
            if (existing) await this.#stopEntry(key, existing, 'stopped', true);
            const now = Date.now();
            const entry = {
                ownerNumber: number,
                ownerLid: digits(ownerLid),
                method: authMethod,
                state: 'starting',
                qrDataUrl: null,
                pairingCode: null,
                createdAt: now,
                connectedAt: 0,
                expiresAt: 0,
                authDeadlineAt: now + AUTH_TIMEOUT_MS
            };
            this.registry.entries[key] = entry;
            await this.#save();
            this.#spawnWorker(key, entry);
            this.#scheduleDeadline(key, entry);
            return { entry, alreadyRunning: false };
        });
    }

    async stop({ ownerNumber } = {}) {
        await this.init();
        const number = digits(ownerNumber);
        const key = subBotOwnerKey(number);
        return this.operationLock.runExclusive(async () => {
            const entry = this.registry.entries[key];
            if (!entry) return { found: false };
            await this.#stopEntry(key, entry, 'stopped', true);
            return { found: true };
        });
    }

    async status({ ownerNumber } = {}) {
        await this.init();
        const entry = this.registry.entries[subBotOwnerKey(digits(ownerNumber))];
        return entry ? { ...entry } : null;
    }

    #workerEnv(entry, key) {
        return makeSubBotEnv({
            baseEnv: process.env,
            ownerNumber: entry.ownerNumber,
            ownerKey: key,
            method: entry.method || 'phone',
            expiresAt: entry.expiresAt || 0,
            authDeadlineAt: entry.authDeadlineAt || 0,
            rootDir: this.rootDir
        });
    }

    #spawnWorker(key, entry) {
        if (this.children.has(key)) return this.children.get(key);
        const env = this.#workerEnv(entry, key);
        const child = this.spawnProcess(process.execPath, [path.join(this.rootDir, 'index.js'), '--subbot-worker'], {
            cwd: this.rootDir,
            env,
            stdio: ['ignore', 'ignore', 'pipe', 'ipc']
        });
        this.children.set(key, child);
        // Keep the tail of the worker's stderr so a crash is visible in logs and in the status API.
        let stderrTail = '';
        child.stderr?.on('data', (chunk) => { stderrTail = (stderrTail + chunk).slice(-1500); });
        child.on('message', (message) => this.#onWorkerMessage(key, message).catch((error) => log.warn(`Sub-bot status update failed: ${describeError(error)}`)));
        child.on('error', (error) => {
            log.error({ ownerKey: key }, `Sub-bot worker failed: ${describeError(error)}`);
            this.#markFailed(key, 'تعذر تشغيل البوت الفرعي. أرسل .subbot start للمحاولة مجدداً.').catch(() => {});
        });
        child.once('exit', (code, signal) => {
            if (this.children.get(key) === child) this.children.delete(key);
            if (this.intentionalStops.has(key)) {
                this.intentionalStops.delete(key);
                return;
            }
            const current = this.registry?.entries?.[key];
            if (current && ['starting', 'pairing', 'connected', 'restarting'].includes(current.state)) {
                current.state = 'failed';
                current.lastError = (stderrTail.trim().split('\n').filter(Boolean).slice(-3).join(' | ') || `exit ${code ?? signal}`).slice(0, 400);
                this.#save().catch(() => {});
                log.warn({ ownerKey: key, code, signal, stderr: stderrTail.slice(-800) }, 'Sub-bot worker exited unexpectedly.');
                this.#notify(current, 'توقف البوت الفرعي بشكل غير متوقع؛ بياناتك محفوظة. أرسل .subbot start لإعادة الربط.').catch(() => {});
            }
        });
        log.info({ ownerKey: key }, 'Started isolated sub-bot worker.');
        return child;
    }

    async #onWorkerMessage(key, message) {
        if (!message || typeof message !== 'object') return;
        await this.init();
        const entry = this.registry.entries[key];
        if (!entry) return;
        switch (message.type) {
            case 'worker-stage': {
                if (!WORKER_STAGES.has(message.stage)) return;
                const details = { ownerKey: key, stage: message.stage };
                if (message.method === 'phone' || message.method === 'qr') details.method = message.method;
                if (Number.isInteger(message.disconnectStatus)) details.disconnectStatus = message.disconnectStatus;
                if (typeof message.reason === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(message.reason)) details.reason = message.reason;
                log.info(details, 'Sub-bot worker lifecycle stage.');
                break;
            }
            case 'pairing-code': {
                if (entry.state === 'connected' || (entry.method || 'phone') !== 'phone') return;
                entry.state = 'pairing';
                entry.authDeadlineAt ||= Date.now() + AUTH_TIMEOUT_MS;
                if (typeof message.code === 'string' && /^[A-Z0-9-]{6,12}$/.test(message.code)) entry.pairingCode = message.code;
                delete entry.qrDataUrl;
                await this.#save();
                if (typeof message.code === 'string' && /^[A-Z0-9-]{6,12}$/.test(message.code)) {
                    await this.#notify(entry, `رمز ربط البوت الفرعي الخاص بك: *${message.code}*\n\nفي واتساب: الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف، ثم أدخل الرمز.\nالرمز مخصص لرقمك، لا تشاركه مع أحد. تنتهي مهلة الربط خلال ١٠ دقائق.`);
                }
                break;
            }
            case 'qr-code': {
                if (entry.state === 'connected' || entry.method !== 'qr') return;
                const qrDataUrl = message.qrDataUrl;
                if (typeof qrDataUrl !== 'string' || qrDataUrl.length > 100_000 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(qrDataUrl)) return;
                entry.state = 'pairing';
                entry.authDeadlineAt ||= Date.now() + AUTH_TIMEOUT_MS;
                entry.qrDataUrl = qrDataUrl;
                delete entry.pairingCode;
                await this.#save();
                break;
            }
            case 'connected': {
                const actual = digits(message.phone);
                if (!actual || actual !== entry.ownerNumber) {
                    log.warn({ ownerKey: key }, 'Sub-bot account did not match the requesting owner; clearing its session.');
                    await this.#stopEntry(key, entry, 'failed', true);
                    await this.#notify(entry, 'أُوقف الربط لأن رقم واتساب المرتبط لا يطابق رقم صاحب الطلب. أرسل .subbot start من الرقم الصحيح.');
                    return;
                }
                delete entry.pairingCode;
                delete entry.qrDataUrl;
                if (!entry.connectedAt) {
                    entry.connectedAt = Date.now();
                    entry.expiresAt = cappedExpiry(entry.connectedAt, config.subBot.runtimeMs);
                } else {
                    entry.expiresAt = Math.min(entry.expiresAt || cappedExpiry(entry.connectedAt, config.subBot.runtimeMs), cappedExpiry(entry.connectedAt, config.subBot.runtimeMs));
                }
                entry.authDeadlineAt = 0;
                entry.state = 'connected';
                await this.#save();
                this.#scheduleDeadline(key, entry);
                await this.#notify(entry, `تم ربط البوت الفرعي بحسابك. سيتوقف تلقائياً في ${new Date(entry.expiresAt).toLocaleString('ar-MA')}، ثم يلزم إنشاء جلسة جديدة.`);
                break;
            }
            case 'auth-error':
                if (entry.state !== 'connected') {
                    entry.state = 'failed';
                    if (typeof message.reason === 'string' && message.reason.trim()) entry.failureReason = message.reason.replace(/\s+/g, ' ').trim().slice(0, 200);
                    delete entry.pairingCode;
                    delete entry.qrDataUrl;
                    await this.#save();
                    await this.#notify(entry, 'تعذر إكمال ربط البوت الفرعي. أرسل .subbot start لإنشاء جلسة جديدة.');
                }
                break;
            case 'identity-mismatch':
                await this.#stopEntry(key, entry, 'failed', true);
                await this.#notify(entry, 'أُوقف البوت لأن رقم الحساب المرتبط لا يطابق رقمك.');
                break;
            case 'expired':
                if (entry.state !== 'expired') {
                    await this.#stopEntry(key, entry, 'expired', true);
                    await this.#notify(entry, 'انتهت مدة اتصال البوت الفرعي (٤ ساعات) وحُذفت بيانات الجلسة فقط. أرسل .subbot start لإعادة الربط؛ تخزينك الخاص ما زال محفوظاً.');
                }
                break;
            case 'worker-error':
                entry.lastError = String(message.reason || '').slice(0, 400);
                await this.#save();
                log.warn({ ownerKey: key, reason: String(message.reason || '').slice(0, 160) }, 'Sub-bot worker reported an error.');
                break;
            default:
                break;
        }
    }

    #scheduleDeadline(key, entry) {
        clearTimeout(this.timers.get(key));
        const at = entry.expiresAt || entry.authDeadlineAt;
        if (!at) return;
        const timer = setTimeout(() => {
            const latest = this.registry?.entries?.[key];
            if (!latest) return;
            if (latest.expiresAt && latest.expiresAt <= Date.now()) {
                this.#expire(key, latest).catch((error) => log.error(`Sub-bot expiry failed: ${describeError(error)}`));
            } else if (latest.authDeadlineAt && latest.authDeadlineAt <= Date.now()) {
                this.#stopEntry(key, latest, 'failed', true)
                    .then(() => this.#notify(latest, 'انتهت مهلة إدخال رمز الربط (١٠ دقائق). أرسل .subbot start لبدء جلسة جديدة.'))
                    .catch((error) => log.error(`Pending sub-bot cleanup failed: ${describeError(error)}`));
            }
        }, Math.max(1, Math.min(2_147_000_000, at - Date.now())));
        timer.unref?.();
        this.timers.set(key, timer);
    }

    async #expire(key, entry) {
        if (entry.state === 'expired') return;
        await this.#stopEntry(key, entry, 'expired', true);
        await this.#notify(entry, 'انتهت مدة اتصال البوت الفرعي (٤ ساعات) وحُذفت بيانات الجلسة فقط. أرسل .subbot start لإعادة الربط؛ تخزينك الخاص ما زال محفوظاً.');
    }

    async #markFailed(key, text) {
        await this.init();
        const entry = this.registry.entries[key];
        if (!entry) return;
        entry.state = 'failed';
        await this.#save();
        await this.#notify(entry, text);
    }

    async #stopEntry(key, entry, state, clearSession) {
        if (this.stoppingEntries.has(key)) return this.stoppingEntries.get(key);
        const operation = this.#performStopEntry(key, entry, state, clearSession);
        this.stoppingEntries.set(key, operation);
        try {
            return await operation;
        } finally {
            if (this.stoppingEntries.get(key) === operation) this.stoppingEntries.delete(key);
        }
    }

    async #performStopEntry(key, entry, state, clearSession) {
        clearTimeout(this.timers.get(key));
        this.timers.delete(key);
        entry.state = state;
        entry.authDeadlineAt = 0;
        if (state !== 'expired') entry.expiresAt = 0;
        const child = this.children.get(key);
        if (child) {
            this.intentionalStops.add(key);
            const exited = new Promise((resolve) => {
                if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
                const timer = setTimeout(() => resolve(false), GRACEFUL_STOP_MS);
                timer.unref?.();
                child.once('exit', () => { clearTimeout(timer); resolve(true); });
            });
            try { child.send({ type: 'shutdown', reason: state }); } catch { /* process may already have closed */ }
            const graceful = await exited;
            if (!graceful) child.kill('SIGTERM');
            if (!graceful) await new Promise((resolve) => {
                const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
                child.once('exit', () => { clearTimeout(timer); resolve(); });
            });
            if (this.children.get(key) === child) this.children.delete(key);
            this.intentionalStops.delete(key);
        }
        if (clearSession) await this.#clearSession(key, entry.ownerNumber);
        if (state === 'stopped' || state === 'expired' || state === 'failed') {
            entry.connectedAt = state === 'expired' ? (entry.connectedAt || Date.now()) : 0;
        }
        await this.#save();
    }

    async #clearSession(key, ownerNumber) {
        const env = this.#workerEnv({ ownerNumber, expiresAt: 0 }, key);
        await new Promise((resolve, reject) => {
            let settled = false;
            const proc = this.spawnProcess(process.execPath, [path.join(this.rootDir, 'systems/subbots/clearSession.js')], {
                cwd: this.rootDir,
                env,
                stdio: 'ignore'
            });
            const timeout = setTimeout(() => {
                if (settled) return;
                settled = true;
                proc.kill('SIGKILL');
                reject(new Error('Timed out clearing the isolated sub-bot session.'));
            }, 30_000);
            timeout.unref?.();
            proc.once('error', (error) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                reject(error);
            });
            proc.once('exit', (code) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                code === 0 ? resolve() : reject(new Error(`Session cleanup process exited with code ${code}.`));
            });
        });
    }

    async #notify(entry, text) {
        const sock = this.mainSocket;
        if (!sock || !entry?.ownerNumber || !text) return;
        try { await sock.sendMessage(privateJid(entry.ownerNumber), { text }); }
        catch (error) { log.debug(`Could not notify sub-bot owner: ${describeError(error)}`); }
    }
}

const subBotManager = new SubBotManager();
export default subBotManager;
export { SubBotManager, MAX_RUNTIME_MS, AUTH_TIMEOUT_MS };
