import config from '../../config/config.js';
import { box, success, failure, notice, formatDuration } from '../../utils/formatter.js';
import { UsageError } from '../../utils/errors.js';
import { runner, isConfigured } from '../../systems/claude/runnerClient.js';
import { watchJob, isWatching, stopWatching } from '../../systems/claude/jobWatcher.js';
import { parseMake, deliverMake, deliveryLabel } from '../../systems/claude/makeDelivery.js';
import { collectMakeInput } from '../../systems/claude/makeInput.js';

/**
 * Talk to Claude Code (claude-runner) from WhatsApp. Creator only.
 *   .claude <task>        Claude edits the bot repo and pushes (the bot then redeploys)
 *   .claude free <task>   same, on the free fallback models only
 *   .claude status        what Claude is doing / last result
 *   .claude on            wake the runner (it sleeps when idle)
 *   .claude off           stop the running task
 *   .claude retry         try FreeModel again after a fallback cooldown
 *   .claude make [auto|text|file|html|zip|live] <task>
 *                         build anything outside the bot (a command file, a website…)
 *                         and get it back as text, a file, a one-tap HTML page, a zip or a live link
 * Long text or code: reply to that message with .claude <what to do with it>.
 * Edit a file or a live site: reply to the file (Word, PDF, html, zip, image…) or to the
 * message with the neo-sites link with .claude make <what to change>.
 */

const P = config.bot.prefix;
const CMD = `${P}claude`;

const help = () => notice('CLAUDE', [
    `${CMD} <task>  run a task on the bot code`,
    `${CMD} free <task>  free models only`,
    `${CMD} status  progress / last result`,
    `${CMD} on  wake Claude`,
    `${CMD} off  stop the running task`,
    `${CMD} retry  use FreeModel again`,
    '',
    `${CMD} make <task>  build anything, outside the bot`,
    '  add a type first: text file html zip live',
    `  e.g. ${CMD} make live a portfolio site`,
    '',
    'Edit a file or a live site: reply to it with',
    `${CMD} make <what to change>`,
    '',
    'Long code: reply to it with',
    `${CMD} <what to do with it>`
]);

const resultLines = (r) => {
    if (!r) return ['No finished task yet.'];
    return [
        `Exit: ${r.exit_code === 0 ? '0 ✅' : `${r.exit_code} ❌`}`,
        ...(r.duration_s ? [`Time: ${formatDuration(r.duration_s * 1000)}`] : []),
        ...(r.mode === 'make'
            ? [`Made: ${deliveryLabel(r.delivery)}${r.artifact ? ` (${r.artifact.name})` : ''}`, ...(r.link ? [`Link: ${r.link}`] : [])]
            : [`Commit: ${r.commit || 'no changes pushed'}`]),
        ...(r.result ? ['', r.result.slice(0, 2500)] : [])
    ];
};

const report = (sock, message) => async (result, _status, reason) => {
    const text = reason
        ? failure('CLAUDE', [`Stopped watching: ${reason}.`, `Check later with ${CMD} status.`])
        : (result?.exit_code === 0 ? success : failure)('CLAUDE', [
            ...resultLines(result),
            ...(result?.commit ? ['', 'The bot redeploys with this change in a few minutes.'] : [])
        ]);
    await sock.sendMessage(message.chat, { text }, { quoted: message.raw }).catch(() => {});
};

async function start(sock, message, prompt, provider) {
    const res = await runner.run(prompt, { provider });
    await message.reply(box('CLAUDE', [
        `🚀 Task started (${provider === 'fallback' ? 'free models' : res.model || 'default model'}).`,
        'I will reply here when it finishes.',
        `Progress: ${CMD} status`
    ]));
    watchJob(report(sock, message));
}

const reportMake = (sock, message) => async (result, _status, reason) => {
    if (reason || !result) {
        const text = failure('CLAUDE MAKE', [`Stopped watching: ${reason || 'no result'}.`, `Check later with ${CMD} status.`]);
        return sock.sendMessage(message.chat, { text }, { quoted: message.raw }).catch(() => {});
    }
    await deliverMake(sock, message, result).catch((e) =>
        sock.sendMessage(message.chat, { text: failure('CLAUDE MAKE', [`Could not send the result: ${e.message}`]) }, { quoted: message.raw }).catch(() => {}));
};

async function startMake(sock, message, task, delivery, provider, input = {}) {
    const res = await runner.run(task, { provider, mode: 'make', delivery, inputs: input.inputs, site: input.site });
    const editing = [
        ...(res.inputs?.length ? [`✏️ Editing: ${res.inputs.join(', ')}`] : []),
        ...(res.site ? [`✏️ Updating site: ${res.site} (same link)`] : [])
    ];
    await message.reply(box('CLAUDE MAKE', [
        `🛠️ Building (${deliveryLabel(res.delivery || delivery)}, ${provider === 'fallback' ? 'free models' : res.model || 'default model'}).`,
        ...editing,
        'The bot code is not touched.',
        'I will send the result here.',
        `Progress: ${CMD} status`
    ]));
    watchJob(reportMake(sock, message));
}

const actions = {
    async status(sock, message) {
        const st = await runner.status();
        const lines = st.busy
            ? [`⏳ Working for ${st.running_minutes} min`, `Task: ${String(st.task || '').slice(0, 300)}`]
            : ['💤 Idle', '', ...resultLines(st.last_result)];
        lines.push('', `AI: ${st.ai?.active || 'unknown'}`);
        await message.reply(box('CLAUDE STATUS', lines));
    },
    async on(sock, message) {
        await runner.wake();
        await message.reply(success('CLAUDE', ['Claude runner is awake and ready.']));
    },
    async off(sock, message) {
        const res = await runner.cancel();
        stopWatching();
        await message.reply(success('CLAUDE', [res.status || 'Cancel sent.']));
    },
    async retry(sock, message) {
        const res = await runner.retryPrimary();
        await message.reply(success('CLAUDE', [res.status || 'FreeModel will be tried next.']));
    }
};
const ALIASES = { wake: 'on', start: 'on', cancel: 'off', stop: 'off', st: 'status' };
const MAKE_WORDS = new Set(['make', 'build', 'create', 'اصنع', 'سوي']);

export default {
    name: 'claude',
    aliases: ['cc', 'كلود'],
    category: 'owner',
    description: 'Give Claude Code tasks on the bot code from WhatsApp.',
    usage: '<task> | make [type] <task> | status | on | off | free <task> | retry',
    examples: ['status', 'add a .ping2 command that replies pong', 'make html a calculator page', 'make live a portfolio website'],
    permission: 'creator',
    cooldown: 5,
    async execute(sock, message, args, ctx) {
        if (!isConfigured()) {
            return message.reply(failure('CLAUDE', ['Not set up yet.', 'Add RUNNER_SECRET to the bot environment on Render.']));
        }
        const text = [ctx.argsText, ctx.body].filter(Boolean).join('\n').trim();
        const first = (args[0] || '').toLowerCase();
        const action = ALIASES[first] || first;

        if (!text && !message.quoted?.text) return message.reply(help());
        if (actions[action] && args.length === 1) return actions[action](sock, message);
        if (first === 'help') return message.reply(help());

        if (MAKE_WORDS.has(first)) {
            let rest = text.replace(/^\S+\s*/, '');
            const free = /^free\b/i.test(rest);
            if (free) rest = rest.replace(/^free\s*/i, '');
            const { delivery, task: parsed } = parseMake(rest);
            let task = parsed;
            const quotedText = message.quoted?.text?.trim();
            if (quotedText) task = `${task || 'Use this'}\n\n--- Text / code sent with the request ---\n${quotedText}`;
            if (task.length < 3) throw new UsageError('Write what to build (or what to change) after make.');
            if (isWatching()) return message.reply(notice('CLAUDE', ['A task is still running.', `${CMD} status  or  ${CMD} off`]));
            const input = await collectMakeInput(sock, message, `${rest}\n${quotedText || ''}`);
            return startMake(sock, message, task, delivery, free ? 'fallback' : undefined, input);
        }

        const free = first === 'free';
        let prompt = free ? text.slice(text.toLowerCase().indexOf('free') + 4).trim() : text;
        const quoted = message.quoted?.text?.trim();
        if (quoted) prompt = `${prompt || 'Use this'}\n\n--- Text / code sent with the request ---\n${quoted}`;
        if (prompt.length < 3) throw new UsageError('Write the task after the command.');
        if (isWatching()) return message.reply(notice('CLAUDE', ['A task is still running.', `${CMD} status  or  ${CMD} off`]));
        return start(sock, message, prompt, free ? 'fallback' : undefined);
    }
};
