import subBotManager from '../../systems/subbots/subBotManager.js';
import { box, success } from '../../utils/formatter.js';
import { UsageError } from '../../utils/errors.js';

const helpText = (prefix) => box('البوت الفرعي', [
    `${prefix}subbot start — ربط رقمك كبوت مستقل (رمز خاص برسالة خاصة).`,
    `${prefix}subbot status — حالة جلستك والوقت المتبقي.`,
    `${prefix}subbot stop — إيقاف البوت وحذف الجلسة فقط.`,
    `${prefix}subbot renew — جلسة جديدة؛ تخزينك الخاص يبقى محفوظاً.`,
    'مدة الاتصال القصوى ٤ ساعات. لا تشارك رمز الربط.'
]);

const duration = (expiresAt) => {
    if (!expiresAt) return 'بانتظار اكتمال الربط';
    const remaining = Math.max(0, expiresAt - Date.now());
    const hours = Math.floor(remaining / 3_600_000);
    const minutes = Math.floor((remaining % 3_600_000) / 60_000);
    return `${hours} ساعة و${minutes} دقيقة`;
};

export default {
    name: 'subbot',
    aliases: ['sub', 'بوتفرعي'],
    category: 'subbots',
    description: 'إنشاء وإدارة بوت فرعي مع جلسة وبيانات منفصلة خاصة بك.',
    usage: '[start|status|stop|renew|help]',
    permission: 'public',
    scope: 'private',
    cooldown: 30,
    async execute(sock, message, args, ctx) {
        const action = String(args[0] || 'help').toLowerCase();
        const ownerNumber = message.senderNumber;
        if (!ownerNumber) return message.reply(box('البوت الفرعي', ['لم أتمكن من التحقق من رقمك. أرسل الأمر من محادثة واتساب خاصة.']));
        if (action === 'help') return message.reply(helpText(ctx.prefix));
        if (action === 'start') {
            const result = await subBotManager.start({ ownerNumber, ownerLid: message.senderLid, sock });
            return message.reply(result.alreadyRunning
                ? box('البوت الفرعي', [`لديك جلسة قائمة: ${result.entry.state}.`, 'استخدم .subbot status لمعرفة الوقت المتبقي أو .subbot stop لإيقافها.'])
                : success('البوت الفرعي', ['بدأت عملية الربط في عملية مستقلة.', 'سيصل رمز الربط إلى محادثتك الخاصة. أكمل الربط خلال ١٠ دقائق.']));
        }
        if (action === 'status') {
            const entry = await subBotManager.status({ ownerNumber });
            if (!entry) return message.reply(box('البوت الفرعي', ['لا يوجد بوت فرعي مسجل لك. أرسل .subbot start للبدء.']));
            const labels = { starting: 'يبدأ التشغيل', pairing: 'بانتظار إدخال رمز الربط', connected: 'متصل', restarting: 'يعيد الاتصال', stopped: 'متوقف', expired: 'انتهت الجلسة', failed: 'تحتاج إلى إعادة الربط' };
            return message.reply(box('حالة البوت الفرعي', [
                `الحالة: ${labels[entry.state] || entry.state}`,
                ...(entry.state === 'connected' ? [`الوقت المتبقي: ${duration(entry.expiresAt)}`, `ينتهي: ${new Date(entry.expiresAt).toLocaleString('ar-MA')}`] : []),
                'بياناتك وXP والصلاحيات محفوظة في مساحة خاصة منفصلة.'
            ]));
        }
        if (action === 'stop') {
            const result = await subBotManager.stop({ ownerNumber });
            return message.reply(result.found
                ? success('البوت الفرعي', ['تم الإيقاف وحذف بيانات جلسة واتساب فقط.', 'تخزينك الخاص لم يُحذف. استخدم .subbot start لطلب ربط جديد.'])
                : box('البوت الفرعي', ['لا يوجد بوت فرعي مسجل لك.']));
        }
        if (action === 'renew') {
            await subBotManager.stop({ ownerNumber });
            const result = await subBotManager.start({ ownerNumber, ownerLid: message.senderLid, sock });
            return message.reply(result.alreadyRunning
                ? box('البوت الفرعي', ['توجد جلسة جديدة قيد التشغيل بالفعل.'])
                : success('البوت الفرعي', ['أُنشئت جلسة ربط جديدة. سيصلك رمزها في محادثتك الخاصة.', 'تخزينك المنفصل يبقى محفوظاً.']));
        }
        throw new UsageError('استخدم: start أو status أو stop أو renew أو help.');
    }
};
