import { AsyncLocalStorage } from 'node:async_hooks';
import { isJidGroup, isJidNewsletter, jidNormalizedUser } from 'baileys';
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { TokenBucket } from './tokenBucket.js';
import { applyFakeQ, applyFakeQRelay, relayContext, quotableRelayTarget, isFakeQEnabled } from '../branding/fakeQuote.js';
import { buildCard, buildAutoCard, buildRelayCard } from '../branding/fakeQuoteCard.js';

/**
 * Anti-ban send governor. Every outgoing message goes through it, whatever code sends it.
 *
 * WhatsApp bans numbers that behave like machines: bursts of messages, identical
 * texts, messages to people who never wrote first, and ignoring rate-limit errors.
 * The governor prevents all of these, and cannot be bypassed from chat:
 *  - global token bucket (burst + per-minute) and an hourly ceiling
 *  - one message at a time per chat with a minimum gap and small random jitter
 *  - a capped queue per chat: a flood of commands never turns into a flood of replies
 *  - the same text to the same chat more than twice in 10 s is dropped (loop guard)
 *  - no cold DMs: private chats only with people who wrote to the bot (or owners)
 *  - WhatsApp "rate-overlimit" errors pause all sending with growing back-off
 * Reactions, deletes and edits use a separate, larger bucket so moderation stays fast.
 */

const log = child('antiban');

const MAX_QUEUE_PER_CHAT = 12;
const MAX_WAIT_MS = 20_000;
// A send that never settles (socket closed mid-send, reconnect) must not block its chat forever.
const SEND_TIMEOUT_MS = 30_000;
// Sends made while another governed send is running (a wrapper calling relay) pass straight through:
// queueing them behind their own parent would deadlock that chat.
const inside = new AsyncLocalStorage();
const LOOP_WINDOW_MS = 10_000;
const KNOWN_LIMIT = 20_000;

export class SendDroppedError extends Error {
    constructor(reason) {
        super(`Send dropped by anti-ban: ${reason}`);
        this.code = 'SEND_DROPPED';
        this.reason = reason;
        this.expose = false;
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAction = (content) => Boolean(content && ('react' in content || 'delete' in content || 'edit' in content));
const textOf = (content) => (content && (content.text || content.caption)) || '';

export class SendGovernor {
    constructor(options = config.antiban, { now = () => Date.now(), wait = sleep, isTrusted = () => false, isEnabled = () => true } = {}) {
        this.opts = options;
        this.now = now;
        this.wait = wait;
        this.isTrusted = isTrusted;
        this.isEnabled = isEnabled;
        this.messages = new TokenBucket({ capacity: options.burst, refillPerMinute: options.perMinute, now });
        this.actions = new TokenBucket({ capacity: 15, refillPerMinute: 90, now });
        this.hour = [];
        this.chains = new Map(); // jid → { tail: Promise, size: number, last: number }
        this.recent = new Map(); // jid|text → [timestamps]
        this.known = new Set();
        this.pausedUntil = 0;
        this.pauseLevel = 0;
        this.stats = { sent: 0, dropped: 0, delayedMs: 0, rateLimited: 0 };
    }

    /** Called for every incoming message: this chat may now receive replies. */
    noteInbound(jid) {
        if (!jid) return;
        this.known.add(jidNormalizedUser(jid));
        if (this.known.size > KNOWN_LIMIT) this.known.delete(this.known.values().next().value);
    }

    #allowedTarget(jid) {
        if (!this.opts.blockColdDm) return true;
        if (isJidGroup(jid) || isJidNewsletter(jid) || jid === 'status@broadcast') return true;
        const id = jidNormalizedUser(jid);
        return this.known.has(id) || this.isTrusted(id);
    }

    #loopCheck(jid, content) {
        const text = textOf(content);
        if (!text) return true;
        const key = `${jid}|${text}`;
        const now = this.now();
        const hits = (this.recent.get(key) || []).filter((t) => now - t < LOOP_WINDOW_MS);
        if (hits.length >= 2) return false;
        hits.push(now);
        this.recent.set(key, hits);
        if (this.recent.size > 2000) this.recent.delete(this.recent.keys().next().value);
        return true;
    }

    #hourCount() {
        const cutoff = this.now() - 3_600_000;
        while (this.hour.length && this.hour[0] < cutoff) this.hour.shift();
        return this.hour.length;
    }

    #drop(reason, jid) {
        this.stats.dropped += 1;
        log.warn({ reason, jid }, 'Outgoing message dropped (anti-ban).');
        throw new SendDroppedError(reason);
    }

    /** Waits for its turn, then runs `send`. */
    async run(jid, content, send) {
        if (!this.opts.enabled || !this.isEnabled() || inside.getStore()) return send();
        const action = isAction(content);
        if (!action) {
            if (!this.#allowedTarget(jid)) this.#drop('cold_dm', jid);
            if (!this.#loopCheck(jid, content)) this.#drop('repeated_text', jid);
            if (this.#hourCount() >= this.opts.perHour) this.#drop('hourly_limit', jid);
        }

        const chain = this.chains.get(jid) || { tail: Promise.resolve(), size: 0, last: 0 };
        if (chain.size >= MAX_QUEUE_PER_CHAT) this.#drop('queue_full', jid);
        chain.size += 1;
        this.chains.set(jid, chain);

        const job = chain.tail.then(async () => {
            const started = this.now();
            try {
                // Global pause after a WhatsApp rate-limit error.
                if (this.pausedUntil > this.now()) await this.wait(this.pausedUntil - this.now());
                const bucket = action ? this.actions : this.messages;
                let w = bucket.waitTime();
                if (!action) {
                    const gap = chain.last + this.opts.chatGapMs - this.now();
                    w = Math.max(w, gap, 0) + Math.floor(Math.random() * 250); // human-like jitter
                }
                if (w > MAX_WAIT_MS) this.#drop('overloaded', jid);
                if (w > 0) await this.wait(w);
                bucket.take();
                const result = await this.#withTimeout(inside.run(true, send));
                if (!action) {
                    chain.last = this.now();
                    this.hour.push(chain.last);
                }
                this.stats.sent += 1;
                this.stats.delayedMs += this.now() - started;
                if (this.pauseLevel && this.now() > this.pausedUntil + 300_000) this.pauseLevel = 0;
                return result;
            } catch (error) {
                if (this.#isRateLimit(error)) this.#pause();
                throw error;
            }
        });
        chain.tail = job.catch(() => {}).finally(() => {
            chain.size -= 1;
            if (chain.size <= 0 && this.chains.get(jid) === chain) this.chains.delete(jid);
        });
        return job;
    }

    #withTimeout(promise) {
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                this.stats.timedOut = (this.stats.timedOut || 0) + 1;
                log.warn('A send did not finish in time; releasing its chat queue.');
                reject(new SendDroppedError('send_timeout'));
            }, SEND_TIMEOUT_MS);
            timer.unref?.();
        });
        return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    }

    #isRateLimit(error) {
        const code = error?.output?.statusCode ?? error?.data?.statusCode;
        return code === 429 || /rate-overlimit|rate overlimit|too many/i.test(String(error?.message || ''));
    }

    #pause() {
        this.pauseLevel = Math.min(this.pauseLevel + 1, 5);
        const ms = 30_000 * 2 ** (this.pauseLevel - 1); // 30s, 1m, 2m, 4m, 8m
        this.pausedUntil = this.now() + ms;
        this.stats.rateLimited += 1;
        log.error({ pauseMs: ms }, 'WhatsApp rate limit hit. All sending paused.');
    }

    status() {
        return {
            enabled: this.opts.enabled && this.isEnabled(),
            lastHour: this.#hourCount(),
            perHour: this.opts.perHour,
            perMinute: this.opts.perMinute,
            queued: [...this.chains.values()].reduce((n, c) => n + c.size, 0),
            pausedMs: Math.max(0, this.pausedUntil - this.now()),
            ...this.stats
        };
    }
}

/**
 * Installs the governor as the outermost layer of sendMessage / relayMessage.
 * Baileys' sendMessage calls its internal relay directly, so nothing is counted twice.
 */
export const applySendGovernor = (sock, governor) => {
    if (sock.__governor) return sock;
    const send = sock.sendMessage.bind(sock);
    const relay = sock.relayMessage?.bind(sock);
    // FakeQ builds its card from the incoming message (options.quoted), which can need a profile
    // picture fetch. Preparation is chained per chat so replies still leave in the order they were sent.
    const prep = new Map();
    // Runs `build` after the previous card preparation of the same chat, so order is kept.
    const chained = (jid, build) => {
        const before = prep.get(jid) || Promise.resolve();
        const ready = before.then(build).catch(() => null);
        const settled = ready.then(() => {});
        prep.set(jid, settled);
        settled.then(() => prep.get(jid) === settled && prep.delete(jid));
        return ready;
    };
    const isSkippedChat = (jid) => /@newsletter$|^status@broadcast$/.test(String(jid));
    const fakeQSend = (jid, content, options) => {
        const original = content;
        const isAct = !content || content.delete || content.edit || content.react;
        const quoted = options?.quoted;
        // Replies quote the command that triggered them. Automatic messages (XP notices, alerts) have
        // no command: the card is built from the notification's target user, or a neutral bot card.
        const auto = !quoted && !isAct && !isSkippedChat(jid) && !content.contextInfo?.quotedMessage;
        const apply = (card) => {
            const fallback = card || (auto ? { caption: config.bot.name, thumb: null } : null);
            const patched = applyFakeQ(content, auto ? '' : content?.text || content?.caption || content?.conversation || '', fallback);
            let opts = options;
            // Baileys overwrites contextInfo when `quoted` is set, so drop it when the fake quote was applied.
            if (patched !== original && opts?.quoted) opts = { ...opts, quoted: undefined };
            return governor.run(jid, patched, () => send(jid, patched, opts));
        };
        const build = quoted && !isAct ? () => buildCard(sock, quoted) : auto ? () => buildAutoCard(sock, jid, content) : null;
        if (!build && !prep.has(jid)) return apply(null);
        return chained(jid, () => (build ? build() : null)).then(apply);
    };
    sock.sendMessage = (jid, content, options) => {
        // Off by default (.fakeq on|off). When on, replaces the quote with the forged one.
        if (!isFakeQEnabled() || isSkippedChat(jid)) return governor.run(jid, content, () => send(jid, content, options));
        return fakeQSend(jid, content, options);
    };
    // Relayed messages (menus, buttons, lists, carousels, sound stickers) skip sendMessage, so they get the
    // fake quote here. Reactions, protocol messages, stamps and edits are left exactly as they are.
    if (relay) {
        sock.relayMessage = (jid, msg, rawOpts) => {
            // forceFakeQ: a command can ask for the fake quote even when .fakeq is off (e.g. .test).
            const { forceFakeQ = false, ...opts } = rawOpts || {};
            if ((!isFakeQEnabled() && !forceFakeQ) || isSkippedChat(jid) || !quotableRelayTarget(msg)) {
                return governor.run(jid, null, () => relay(jid, msg, opts));
            }
            const ctx = relayContext(msg);
            return chained(jid, () => buildRelayCard(sock, jid, ctx)).then((card) => {
                try {
                    applyFakeQRelay(msg, card, { force: forceFakeQ });
                } catch {
                    /* send it unquoted rather than lose it */
                }
                return governor.run(jid, null, () => relay(jid, msg, opts));
            });
        };
    }
    sock.__governor = governor;
    return sock;
};
