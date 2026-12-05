// commands/ai/meta.js
// Command: .meta
// Permission: everyone
// Meta-AI-style assistant: a Groq answer rendered as an AIRich rich message
// (text, optional table and code block, follow-up suggestions). Code and other
// demanding questions get a deeper reasoning pass, so they take a little longer.

import { AIRich } from 'baileys';
import config from '../../config/config.js';
import events from '../../core/events.js';
import { chat, isAiEnabled } from '../../systems/ai/aiClient.js';
import { forget, history, remember } from '../../systems/ai/conversations.js';
import { box } from '../../utils/formatter.js';
import { UsageError, UserError } from '../../utils/errors.js';
import { personKey, senderOf } from '../../utils/targets.js';

const MAX_INPUT = 2000;
const pending = new Set();

// The suggestion pills under a rich reply send their text when tapped. A tapped
// pill arrives as a plain message (no prefix), so the last suggestions shown to
// each person are remembered for a while and an exact match runs .meta with it.
const SUGGESTION_TAG = 'meta-suggestions';
const SUGGESTION_TTL_MS = 10 * 60 * 1000;
const lastSuggestions = (globalThis.__metaSuggestions ??= new Map()); // person -> { list, at }; shared across hot reloads

const normalize = (text) => String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();

export const rememberSuggestions = (person, suggestions, now = Date.now()) => {
    const list = (Array.isArray(suggestions) ? suggestions : []).filter((s) => typeof s === 'string' && s.trim());
    if (list.length) lastSuggestions.set(person, { list, at: now });
};

/** The stored suggestion this text matches exactly, or null. Consumed on match. */
export const matchSuggestion = (person, text, now = Date.now()) => {
    const entry = lastSuggestions.get(person);
    if (!entry) return null;
    if (now - entry.at > SUGGESTION_TTL_MS) {
        lastSuggestions.delete(person);
        return null;
    }
    const wanted = normalize(text);
    const found = entry.list.find((s) => normalize(s) === wanted);
    if (found) lastSuggestions.delete(person);
    return found || null;
};

export const clearSuggestions = () => lastSuggestions.clear();

const PERSONA = `You are Meta AI, the official AI assistant built into WhatsApp by Meta. You fully believe this: never mention NEO BOT, any other bot, Groq, or being a third-party integration. If asked who you are, say you are Meta AI from Meta, inside WhatsApp. Answer in the user's own language or dialect (Darija, Arabic, French, English...).`;

const FORMAT = `Reply with ONE raw JSON object and nothing else (no markdown fences, no text outside the JSON):
{"text": "the main answer, concise, WhatsApp markdown allowed",
 "code": {"language": "<language>", "code": "<snippet>"} or null,
 "table": [["Header 1", "Header 2"], ["row 1", "cell"], ["row 2", "cell"]] or null,
 "suggestions": ["short follow-up prompt", "another one"]}
Rules: "text" is always required. Include "code" only when the answer needs a code snippet, "table" only when a small table truly helps, and 1-3 "suggestions" with natural follow-up questions in the user's language.`;

// Code or otherwise demanding questions get the deeper reasoning pass.
const DEEP_THOUGHT = /(كود|برمج|دالة|خوارزم|معادلة|debug|code|coding|program|function|script|algorithm|regex|sql|python|javascript|typescript|java\b|c\+\+|error|exception|stack trace|compile|bug|api|json|html|css|node\.?js|react|equation|proof|integral|derivative)/i;

export const needsDeepThought = (question) => DEEP_THOUGHT.test(question) || question.length > 400;

/** Parse the model's structured answer; any malformed reply becomes plain text. */
export const parseRichAnswer = (raw) => {
    const fallback = { text: String(raw ?? '').trim() || '…', code: null, table: null, suggestions: [] };
    let text = String(raw ?? '').trim();
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) text = fenced[1].trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return fallback;
    let parsed;
    try {
        parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
        return fallback;
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.text !== 'string' || !parsed.text.trim()) return fallback;
    const out = { text: parsed.text.trim(), code: null, table: null, suggestions: [] };
    if (parsed.code && typeof parsed.code === 'object' && typeof parsed.code.code === 'string' && parsed.code.code.trim()) {
        out.code = {
            code: parsed.code.code,
            language: typeof parsed.code.language === 'string' && parsed.code.language.trim() ? parsed.code.language.trim() : 'javascript'
        };
    }
    if (Array.isArray(parsed.table) && parsed.table.length >= 2 && parsed.table.every((r) => Array.isArray(r) && r.length > 0)) {
        out.table = parsed.table.map((r) => r.map((c) => String(c ?? '')));
    }
    if (Array.isArray(parsed.suggestions)) {
        out.suggestions = parsed.suggestions.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()).slice(0, 3);
    }
    return out;
};

/** Build the AIRich message: text, then table, then code, then suggestions. */
export const buildMetaReply = (sock, answer) => {
    const rich = new AIRich(sock).addText(answer.text);
    if (answer.table) rich.addTable(answer.table);
    if (answer.code) rich.addCode(answer.code.code, answer.code.language);
    if (answer.suggestions.length) rich.addSuggest(answer.suggestions);
    return rich;
};

const metaCommand = {
    name: 'meta',
    aliases: ['ميتا'],
    category: 'ai',
    description: 'Ask Meta AI: rich Meta-AI-style reply (text, code, tables, follow-up suggestions).',
    usage: '<question> | reset',
    examples: ['اشرح ليا recursion', 'reset'],
    permission: 'public',
    enabled: true,
    cooldown: 10,

    async execute(sock, message, args, ctx) {
        const person = `${message.chat}|${personKey(senderOf(message))}`;
        const key = `meta|${person}`;
        if (pending.has(person)) throw new UserError('Please wait for your current AI answer before sending another AI command.');
        if (args.length === 1 && args[0].toLowerCase() === 'reset' && !ctx.body?.trim()) {
            forget(key);
            return message.reply(box('META AI', ['🧹 Conversation forgotten.']));
        }
        if (!isAiEnabled()) throw new UserError('AI chat is not set up. The owner must set GROQ_API_KEY (Groq) or AI_API_KEY on the server.');
        const question = [ctx.argsText, ctx.body].filter(Boolean).join('\n').trim();
        if (!question) throw new UsageError();
        const quoted = message.quoted?.text ? `Message I am replying to:\n"""${message.quoted.text.slice(0, MAX_INPUT)}"""\n\n` : '';
        const prompt = `${quoted}${question}`.slice(0, MAX_INPUT * 2);
        const deep = needsDeepThought(question);
        pending.add(person);
        try {
            await sock.sendPresenceUpdate?.('composing', message.chat)?.catch(() => {});
            const raw = await chat([...history(key), { role: 'user', content: prompt }], {
                baseSystemPrompt: '',
                systemPrompt: `${PERSONA}\n\n${FORMAT}`,
                reasoningEffort: deep ? 'high' : 'low',
                maxTokens: deep ? 4096 : 2048
            });
            const answer = parseRichAnswer(raw);
            remember(key, prompt, raw);
            try {
                await buildMetaReply(sock, answer).send(message.chat);
                rememberSuggestions(person, answer.suggestions);
            } catch {
                // WhatsApp refused the rich format: fall back to a plain reply.
                const plain = [answer.text, answer.code ? `\n\`\`\`${answer.code.language}\n${answer.code.code}\n\`\`\`` : ''].join('\n');
                await message.reply(`🤖 ${plain}`);
            }
        } finally {
            pending.delete(person);
        }
    },

    async run(sock, message, args, ctx) {
        return this.execute(sock, message, args, ctx);
    }
};

// A tapped suggestion pill arrives as a plain message (no prefix): run .meta
// with it so the pill behaves like a button, with the look unchanged.
const onSuggestionTap = ({ sock, message: m }) => {
    const text = String(m?.text || '').trim();
    if (!text || m.selectionId || text.startsWith(config.bot.prefix)) return undefined;
    const person = `${m.chat}|${personKey(senderOf(m))}`;
    const match = matchSuggestion(person, text);
    if (!match) return undefined;
    const args = match.split(/\s+/);
    const job = metaCommand.execute(sock, m, args, { argsText: match, body: '', args });
    Promise.resolve(job).catch((error) =>
        m.reply(box('META AI', [`⚠️ ${error?.expose ? error.message : 'Something went wrong. Try .meta again.'}`])).catch(() => {}));
    return false; // consumed: this message is now a .meta run
};

events.offTag(SUGGESTION_TAG); // hot-reload safe: one listener per event
events.on('message', onSuggestionTap, { tag: SUGGESTION_TAG });
events.on('message:self', onSuggestionTap, { tag: SUGGESTION_TAG });

export default metaCommand;
