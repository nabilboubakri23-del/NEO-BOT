import config from '../../config/config.js';
import { isGroupWatchEnabled, setGroupWatchEnabled, groupWatchLimits } from '../../systems/groupWatch/index.js';
import { box, success } from '../../utils/formatter.js';
import { UsageError } from '../../utils/errors.js';

const PREFIX = config.bot.prefix;
const status = (message) => message.reply(box('GROUP WATCH', [
    `الحالة في هذه المجموعة: ${isGroupWatchEnabled(message.chat) ? 'مفعّل' : 'متوقف'}`,
    'يرصد تغييرات الأعضاء والإدارة وبيانات المجموعة وطلبات الانضمام التي تصل عبر أحداث Baileys.',
    `موجة الإضافة: ${groupWatchLimits.groupThreshold} أعضاء خلال ${groupWatchLimits.windowMs / 1000} ثانية، أو ${groupWatchLimits.actorThreshold} من منفذ واحد.`,
    'هذه العتبة إشارة تقديرية وقد تنتج عن إضافة مشروعة. عندها يحاول قصر الإضافة على المشرفين، ويبقى القيد حتى يغيره مشرف يدوياً.',
    'لا يزيل منفذاً إلا إذا كان معروفاً وغير مشرف وغير مالك للبوت؛ ولا يزيل المشرفين آلياً.',
    'لا يرصد بلاغات واتساب أو العمليات الداخلية لخوادمه.',
    '',
    `${PREFIX}groupwatch on`,
    `${PREFIX}groupwatch off`
]));

export default {
    name: 'groupwatch',
    aliases: ['gwatch', 'مراقبةالمجموعة'],
    category: 'owner',
    description: 'Enable or disable the documented group-event monitor in this group (owners and higher).',
    usage: '[on|off]',
    examples: ['on', 'off'],
    permission: 'owner',
    scope: 'group',
    cooldown: 0,

    async execute(_sock, message, args) {
        const choice = String(args[0] || '').toLowerCase();
        if (!choice || ['status', 'حالة'].includes(choice)) return status(message);
        if (['on', 'تشغيل', 'تفعيل'].includes(choice)) {
            await setGroupWatchEnabled(message.chat, true);
            return message.reply(success('GROUP WATCH', [
                'تم تفعيل المراقبة في هذه المجموعة.',
                'ستظهر تنبيهات أحداث الأعضاء والمشرفين والإعدادات وطلبات الانضمام.',
                'قيد الإضافة عند رصد موجة يبقى حتى يغيره مشرف يدوياً.',
                'إيقافها: ' + PREFIX + 'groupwatch off'
            ]));
        }
        if (['off', 'إيقاف', 'ايقاف', 'تعطيل'].includes(choice)) {
            await setGroupWatchEnabled(message.chat, false);
            return message.reply(success('GROUP WATCH', ['تم إيقاف المراقبة في هذه المجموعة.']));
        }
        throw new UsageError('استخدم on أو off أو status.');
    }
};
