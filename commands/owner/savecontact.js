import { listContacts, registerContact, removeContact } from '../../systems/contacts/contactStore.js';
import { UserError, UsageError } from '../../utils/errors.js';
import { resolveUserTarget } from '../../utils/targets.js';
import { box } from '../../utils/formatter.js';

const isIdentityToken = (value) => /^(?:\+?\d{6,15}|\d{6,15}@(s\.whatsapp\.net|c\.us|lid))$/i.test(String(value || ''));
const displayIdentity = (entry) => entry.number ? `+${entry.number}` : entry.lid ? `LID ${entry.lid}` : 'رقم غير متاح';

export default {
    name: 'savecontact',
    aliases: ['addcontact', 'contactname', 'جهةاتصال', 'سجلجهة'],
    category: 'owner',
    description: 'Register a display name for a person in the bot’s internal contact book.',
    usage: '<name> (reply) | @mention <name> | <phone number> <name> | list | remove <target>',
    examples: ['reply to a message: .savecontact Ahmed', '.savecontact @user Ahmed Ali', '.savecontact 212600000000 Ahmed', '.savecontact list'],
    permission: 'owner',

    async execute(sock, message, args) {
        const isGroup = Boolean(message.isGroup || String(message.chat || '').endsWith('@g.us'));
        const action = String(args[0] || '').toLowerCase();
        if (action === 'list') {
            if (isGroup) throw new UserError('اعرض دفتر جهات الاتصال في محادثة خاصة مع البوت لحماية الأرقام والأسماء.');
            const entries = await listContacts();
            const rows = entries.length
                ? entries.map((entry, index) => `${index + 1}. *${entry.name}* — ${displayIdentity(entry)}`)
                : ['دفتر جهات الاتصال فارغ.'];
            rows.push('', 'هذه أسماء داخلية يستخدمها البوت، وليست جهات محفوظة في دفتر هاتف WhatsApp.');
            return message.reply(box('جهات اتصال البوت', rows));
        }

        if (action === 'remove' || action === 'delete') {
            const targetArg = args[1] || '';
            const target = await resolveUserTarget(sock, message, targetArg);
            if (!target?.number && !target?.lid) throw new UsageError('اكتب رقم الشخص أو منشنه أو استخدم الأمر رداً على رسالته.');
            const removed = await removeContact(target);
            if (!removed) throw new UserError('لا يوجد اسم مسجل لهذا الشخص.');
            return message.reply(box('حذف جهة اتصال', [isGroup ? `تم حذف *${removed.name}*.` : `تم حذف *${removed.name}* (${displayIdentity(removed)}).`]));
        }

        const hasMention = Boolean(message.mentions?.length || message.mentionedJid?.length);
        const hasTypedTarget = isIdentityToken(args[0]);
        const targetArg = hasTypedTarget ? args[0] : '';
        const target = await resolveUserTarget(sock, message, targetArg);
        if (!target?.number && !target?.lid) {
            throw new UsageError('ردّ على رسالة الشخص واكتب اسمه، أو منشنه، أو اكتب رقمه الدولي ثم الاسم.');
        }

        let nameParts = hasTypedTarget ? args.slice(1) : args;
        if (hasMention && nameParts[0]?.startsWith('@')) nameParts = nameParts.slice(1);
        const name = nameParts.join(' ').trim();
        if (!name) throw new UsageError('أدخل الاسم بعد المنشن أو الرقم، أو مع الأمر عند الرد على رسالة الشخص.');

        const result = await registerContact(target, name);
        if (!result.ok) {
            if (result.reason === 'name') throw new UsageError('الاسم مطلوب ويجب ألا يتجاوز 60 حرفاً.');
            throw new UserError('تعذر تحديد هوية الشخص لتسجيله.');
        }
        return message.reply(box('تم تسجيل جهة الاتصال', [
            `الاسم: *${result.entry.name}*`,
            ...(!isGroup ? [`الهوية: ${displayIdentity(result.entry)}`] : []),
            '',
            'سيستخدم البوت هذا الاسم داخلياً عند التعرف على الشخص. لا يمكن للبوت إضافة الاسم مباشرةً إلى دفتر الهاتف الفعلي المرتبط بحساب WhatsApp.'
        ]));
    }
};
