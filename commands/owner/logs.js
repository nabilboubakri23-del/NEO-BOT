import { recent } from '../../core/logBuffer.js';
import { box } from '../../utils/formatter.js';

export default {
    name: 'logs',
    aliases: ['log'],
    category: 'owner',
    description: 'Send the latest bot log lines (default: last 2 minutes).',
    usage: '[minutes 1-10]',
    examples: ['', '5'],
    permission: 'owner',

    async execute(sock, message, args) {
        const n = Number.parseInt(args[0], 10);
        const minutes = Number.isFinite(n) ? Math.min(10, Math.max(1, n)) : 2;
        const { lines, total, shown } = recent(minutes);

        if (!lines.length) {
            return message.reply(box('LOGS', [`No log lines in the last ${minutes} min.`, '(Buffer resets on restart.)']));
        }
        const head = shown < total ? `Last ${minutes} min (${shown} of ${total} lines, newest kept)` : `Last ${minutes} min (${total} lines)`;
        return message.reply(`${head}\n\n${lines.join('\n')}`);
    }
};
