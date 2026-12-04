// In-memory ring buffer of recent log lines (info and above), used by the .logs command.
// Only short, sanitized text is kept: message + shallow primitive fields, secrets masked.

const MAX_ENTRIES = 1500;
const MAX_LINE = 300;
const SECRET_KEY = /key|token|secret|cred|code|qr|pass|session|text|body|auth|cookie/i;
const LEVELS = { 30: 'INFO', 40: 'WARN', 50: 'ERROR', 60: 'FATAL' };

const entries = [];

const short = (value) => {
    const s = String(value).replace(/\s+/g, ' ');
    return s.length > 80 ? `${s.slice(0, 77)}...` : s;
};

const fields = (obj) => {
    const out = [];
    for (const [k, v] of Object.entries(obj || {})) {
        if (v === null || v === undefined) continue;
        if (SECRET_KEY.test(k)) { out.push(`${k}=[hidden]`); continue; }
        if (v instanceof Error) { out.push(`${k}=${short(v.message)}`); continue; }
        if (['string', 'number', 'boolean'].includes(typeof v)) out.push(`${k}=${short(v)}`);
    }
    return out.join(' ');
};

/** Called from the pino logMethod hook. Never throws. */
export const record = (level, module, args) => {
    try {
        if (level < 30) return;
        let obj = null;
        let msg = '';
        const [first, second] = args;
        if (first instanceof Error) { obj = { err: first }; msg = typeof second === 'string' ? second : ''; }
        else if (first && typeof first === 'object') { obj = first; msg = typeof second === 'string' ? second : ''; }
        else if (typeof first === 'string') msg = first;
        let line = [msg, fields(obj)].filter(Boolean).join(' ');
        if (line.length > MAX_LINE) line = `${line.slice(0, MAX_LINE - 3)}...`;
        entries.push({ ts: Date.now(), level: LEVELS[level] || String(level), module: module || '', line });
        if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
    } catch { /* logging must never break the bot */ }
};

/** Lines from the last `minutes` minutes, oldest first, as one text block cut to `maxChars` (keeps newest). */
export const recent = (minutes = 2, maxChars = 3500, now = Date.now()) => {
    const since = now - minutes * 60_000;
    const rows = entries.filter((e) => e.ts >= since);
    const fmt = (e) => {
        const t = new Date(e.ts).toISOString().slice(11, 19);
        return `${t} ${e.level}${e.module ? ` [${e.module}]` : ''} ${e.line}`;
    };
    const lines = rows.map(fmt);
    let total = 0;
    const kept = [];
    for (let i = lines.length - 1; i >= 0; i--) {
        total += lines[i].length + 1;
        if (total > maxChars) break;
        kept.unshift(lines[i]);
    }
    return { lines: kept, total: rows.length, shown: kept.length };
};

export const _reset = () => { entries.length = 0; };
export const _push = (e) => entries.push(e);
