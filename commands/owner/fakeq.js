// commands/owner/fakeq.js
// الأمر: .fakeq [on|off|status]
// الصلاحية: owner فما فوق
// يطبَّق فورياً على كل الرسائل الصادرة عند التفعيل (لا restart)

import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { isFakeQEnabled, setFakeQ, applyFakeQ } from '../../systems/branding/fakeQuote.js';
import { box } from '../../utils/formatter.js';

const log = child('fakeq');

const P = config.bot.prefix;
const CMD = `${P}fakeq`;

const panel = (title, lines) => box(title, lines);

// Re-exported so older imports keep working; the state itself lives in systems/branding/fakeQuote.js.
export { isFakeQEnabled, setFakeQ, applyFakeQ };

// ============ الأمر ============
export default {
    name: 'fakeq',
    aliases: ['fq'],
    category: 'owner',
    description: 'تفعيل/إيقاف الاقتباس المزيف (WA verified).',
    usage: '[on|off|status]',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        // فحص احتياطي إضافي (permission أعلاه يغطيه)
        if (!ctx.access.isOwner && !ctx.access.isCreator && !ctx.access.isRoot) {
            return message.reply(panel('FAKEQ', ['Access denied.', 'Owner rank or higher required.']));
        }

        const sub = (args[0] || 'status').toLowerCase();

        // ----- status -----
        if (sub === 'status') {
            return message.reply(
                panel('FAKEQ STATUS', [
                    `State: *${isFakeQEnabled() ? 'ON ✅' : 'OFF ❌'}*`,
                    '',
                    `Enable : ${CMD} on`,
                    `Disable: ${CMD} off`,
                ])
            );
        }

        // ----- on -----
        if (sub === 'on') {
            if (isFakeQEnabled()) {
                return message.reply(panel('FAKEQ', ['Already ON ✅']));
            }
            setFakeQ(true);
            log.warn({ by: message.sender }, 'FakeQ enabled');
            return message.reply(
                panel('FAKEQ', [
                    'Fake quoted → *ON ✅*',
                    '',
                    'Applied immediately to all outgoing messages.',
                    'No restart required.',
                ])
            );
        }

        // ----- off -----
        if (sub === 'off') {
            if (!isFakeQEnabled()) {
                return message.reply(panel('FAKEQ', ['Already OFF ❌']));
            }
            setFakeQ(false);
            log.warn({ by: message.sender }, 'FakeQ disabled');
            return message.reply(panel('FAKEQ', ['Fake quoted → *OFF ❌*']));
        }

        // ----- help -----
        return message.reply(
            panel('FAKEQ HELP', [
                `${CMD} status  → show current state`,
                `${CMD} on      → enable fake quoted`,
                `${CMD} off     → disable fake quoted`,
                '',
                'Note: applies instantly, no restart needed.',
            ])
        );
    }
};
