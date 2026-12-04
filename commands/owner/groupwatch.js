import config from '../../config/config.js';
import {
    applyGroupWatchProtection,
    getGroupWatchConfig,
    groupWatchLimits,
    isGroupWatchEnabled,
    restoreGroupWatchProtection,
    setGroupWatchEnabled,
    setGroupWatchStrictAdds,
    updateTrustedGroupAdder
} from '../../systems/groupWatch/index.js';
import { findParticipant, getGroup, isParticipantAdmin } from '../../systems/groups/groupCache.js';
import { resolveMessageTarget } from '../../systems/identity/identityResolver.js';
import { box, success } from '../../utils/formatter.js';
import { UsageError } from '../../utils/errors.js';

const PREFIX = config.bot.prefix;
const status = async (sock, message) => {
    const group = message.chat;
    const policy = getGroupWatchConfig(group);
    const metadata = await getGroup(sock, group);
    const addMode = metadata?.memberAddMode === false
        ? 'المشرفون فقط'
        : metadata?.memberAddMode === true
            ? 'كل الأعضاء'
            : 'غير معروف';
    const joinApproval = metadata?.joinApprovalMode === true
        ? 'مفعّلة'
        : metadata?.joinApprovalMode === false
            ? 'متوقفة'
            : 'غير معروفة';
    return message.reply(box('GROUP WATCH', [
        `الحالة في هذه المجموعة: ${isGroupWatchEnabled(group) ? 'مفعّل' : 'متوقف'}`,
        'يرصد أحداث Baileys الموثقة: الأعضاء والمشرفون، إعدادات المجموعة، طلبات الانضمام، الوسوم، وإنشاء المجموعة إذا وصل الحدث.',
        `إعداد الإضافة الحالي: ${addMode}. موافقة طلبات روابط الدعوة: ${joinApproval}.`,
        `حماية الإضافة: حد ${groupWatchLimits.maxAddPerBatch} لكل موجة، و${groupWatchLimits.maxAddsPerWindow} خلال ${groupWatchLimits.addWindowMs / 1000} ثانية، وفاصل ${groupWatchLimits.minAddIntervalMs / 1000} ثوانٍ.`,
        `الوضع الصارم: ${policy.strictAdds ? 'مفعّل' : 'متوقف'}؛ الموثوقون المسجلون: ${policy.trustedAdders.length}.`,
        policy.strictAdds
            ? 'في الوضع الصارم، تُزال الإضافة حتى لو كانت لشخص واحد إذا لم يكن الفاعل مالكاً أو حساب البوت أو مشرفاً موثوقاً.'
            : 'تمييز إضافة واحدة من مشرف بين الفعل اليدوي والآلي غير ممكن من الحدث وحده؛ استخدم strict on مع قائمة موثوقين لمنع الإضافة الواحدة من غير المصرح لهم.',
        'تصل بعض أحداث الإضافة بعد دخول العضو؛ عندها يكون الإجراء إزالة فورية بعد الحدث، لا اعتراضاً قبل وقوعه. يلزم أن يكون البوت مشرفاً للتقييد أو الإزالة.',
        '',
        `${PREFIX}groupwatch on`,
        `${PREFIX}groupwatch off`,
        `${PREFIX}groupwatch strict on|off`,
        `${PREFIX}groupwatch trust @admin`,
        `${PREFIX}groupwatch untrust @admin`
    ]));
};

const targetLabel = (target) => target.number
    ? `@${target.number}${target.lid ? ` (LID ${target.lid})` : ''}`
    : target.lid
        ? `LID ${target.lid} (رقم الهاتف غير متاح)`
        : target.username
            ? `@${target.username}`
            : 'العضو المحدد';

const trustedTarget = async (sock, message, args, trusted) => {
    const query = args.slice(1).join(' ');
    const identity = await resolveMessageTarget(sock, message, query);
    if (!identity) throw new UsageError(`اذكر مشرفاً في المجموعة أو ردّ على رسالته.\n${PREFIX}groupwatch ${trusted ? 'trust' : 'untrust'} @admin`);

    if (trusted) {
        const metadata = await getGroup(sock, message.chat);
        const participant = findParticipant(metadata, identity.number, identity.lid, identity.pnJid, identity.lidJid, identity.jid);
        if (!isParticipantAdmin(participant)) {
            throw new UsageError('يمكن إضافة مشرف حالي في المجموعة فقط إلى قائمة الموثوقين.');
        }
    }

    await updateTrustedGroupAdder(message.chat, identity, trusted);
    const mention = identity.number && identity.pnJid ? [identity.pnJid] : [];
    return message.reply({
        text: success('GROUP WATCH', [
            trusted
                ? `أُضيفت الهوية ${targetLabel(identity)} إلى قائمة موثوقي الإضافة.`
                : `أُزيلت الهوية ${targetLabel(identity)} من قائمة موثوقي الإضافة.`,
            `عدد الموثوقين الآن: ${getGroupWatchConfig(message.chat).trustedAdders.length}.`
        ]),
        ...(mention.length ? { mentions: mention } : {})
    });
};

export default {
    name: 'groupwatch',
    aliases: ['gwatch', 'مراقبةالمجموعة'],
    category: 'owner',
    description: 'Enable group-event monitoring and member-add protection (owners and higher).',
    usage: '[on|off|status|strict on|off|trust @admin|untrust @admin]',
    examples: ['on', 'off', 'status', 'strict on', 'trust @admin'],
    permission: 'owner',
    scope: 'group',
    cooldown: 0,

    async execute(sock, message, args) {
        const group = message.chat;
        const choice = String(args[0] || '').toLowerCase();
        if (!choice || ['status', 'حالة'].includes(choice)) return status(sock, message);

        if (['on', 'تشغيل', 'تفعيل'].includes(choice)) {
            await setGroupWatchEnabled(group, true);
            const protection = await applyGroupWatchProtection(sock, group);
            return message.reply(success('GROUP WATCH', [
                'تم تفعيل المراقبة والحماية لهذه المجموعة.',
                ...protection,
                `ستُراقب حدود الإضافة: ${groupWatchLimits.maxAddPerBatch} لكل موجة، ${groupWatchLimits.maxAddsPerWindow} خلال ${groupWatchLimits.addWindowMs / 1000} ثانية، وفاصل ${groupWatchLimits.minAddIntervalMs / 1000} ثوانٍ.`,
                'لمنع إضافة واحدة من مشرف غير موثوق: استخدم strict on، ثم أضف المشرفين المسموح لهم بواسطة trust @admin.',
                'قد تُزال الإضافة المخالفة بعد وصول حدث WhatsApp؛ لا يستطيع البوت اعتراض إضافة مباشرة من مشرف قبل أن يرسل الخادم الحدث.',
                `إيقاف النظام: ${PREFIX}groupwatch off`
            ]));
        }

        if (['off', 'إيقاف', 'ايقاف', 'تعطيل'].includes(choice)) {
            await setGroupWatchEnabled(group, false);
            const restored = await restoreGroupWatchProtection(sock, group);
            return message.reply(success('GROUP WATCH', [
                'تم إيقاف مراقبة الأحداث والحماية الآلية.',
                ...restored,
                'لم أغيّر إعداداً عدّله مشرف يدوياً بعد تفعيل النظام.'
            ]));
        }

        if (['strict', 'صارم'].includes(choice)) {
            const value = String(args[1] || '').toLowerCase();
            if (!isGroupWatchEnabled(group)) throw new UsageError('فعّل النظام أولاً باستخدام groupwatch on.');
            if (['on', 'تشغيل', 'تفعيل'].includes(value)) {
                await setGroupWatchStrictAdds(group, true);
                return message.reply(success('GROUP WATCH', [
                    'تم تفعيل الوضع الصارم.',
                    'أي إضافة من فاعل غير موثوق أو غير معروف ستُزال بعد وصول الحدث، حتى لو كانت لعضو واحد.',
                    `للسماح لمشرف حالي: ${PREFIX}groupwatch trust @admin`
                ]));
            }
            if (['off', 'إيقاف', 'ايقاف', 'تعطيل'].includes(value)) {
                await setGroupWatchStrictAdds(group, false);
                return message.reply(success('GROUP WATCH', ['تم إيقاف الوضع الصارم؛ تبقى حدود الموجات والفاصل الزمني فعّالة.']));
            }
            throw new UsageError(`استخدم ${PREFIX}groupwatch strict on أو ${PREFIX}groupwatch strict off.`);
        }

        if (['trust', 'allow', 'موثوق'].includes(choice)) return trustedTarget(sock, message, args, true);
        if (['untrust', 'deny', 'إلغاءموثوق'].includes(choice)) return trustedTarget(sock, message, args, false);
        throw new UsageError('استخدم on أو off أو status أو strict on|off أو trust|untrust @admin.');
    }
};
