import { roleName } from './valdoraEngine.js';

export const intro = (captain) => `╭─── ⚓ فالدورا: سجلّ الرحلة ───╮\nفي الليلة التي انطفأ فيها المنار، دخلت السفينة فالدورا مضيقاً لا يظهر على الخرائط.\nالقبطان ${captain} يدعو الطاقم إلى الصعود. بينكم متسللون يريدون إسكات كل شاهد.\n\nاكتب .mafia join [لقبك] للصعود. يلزم 4–15 لاعباً.`;
export const launch = (count) => `🌘 أبحرت فالدورا وعلى متنها ${count} ركاب. أُغلقت الأبواب، وأخفى كلٌّ منكم هويته.\nفي الخاص أرسل .mafia role لمعرفة بطاقتك، ثم استخدم .mafia help لشرح أوامرك.`;
export const roleCard = (role, name) => {
  const tasks = {
    infiltrator: 'في الخاص: .mafia kill [لقب] — اختر ضحيتك مع المتسللين.',
    doctor: 'في الخاص: .mafia heal [لقب] — احمِ شخصاً من هجوم هذه الليلة.',
    scout: 'في الخاص: .mafia check [لقب] — اكشف انتماء هدف واحد.',
    guardian: 'في الخاص: .mafia guard [لقب] — صدّ هجوماً مرة واحدة في اللعبة.',
    reviver: 'في الخاص: .mafia revive [لقب] — أعد لاعباً ميتاً مرة واحدة.',
    heir: 'لديك نجاة واحدة من الإعدام أو الهجوم.', captain: 'إذا سقطت، يرتفع مؤشر الخطر بمقدار إضافي.', sailor: 'ناقش الأدلة وصوّت لكشف المتسللين.'
  };
  const team = role === 'infiltrator' ? 'فريق المتسللين' : 'فريق الطاقم';
  return `🗝️ بطاقة سرية — ${name}\nدورك: ${roleName(role)} | ${team}\n${tasks[role]}\nلا تعرض هذه الرسالة على المجموعة.`;
};
export const help = (prefix = '.') => `📜 أوامر فالدورا\n${prefix}mafia create — إنشاء ردهة (المجموعة)\n${prefix}mafia join [لقب] — الانضمام\n${prefix}mafia start — بدء اللعبة (القبطان، 4–15)\n${prefix}mafia status — الحالة والأحياء\n\nأوامر الدور السرية (في الخاص): kill / heal / check / guard / revive [اللقب]، أو role لمعرفة بطاقتك.\n\n${prefix}mafia resolve — إغلاق المرحلة وحسمها (القبطان في المجموعة)\n${prefix}mafia vote [اللقب] — التصويت نهاراً\n${prefix}mafia end — إنهاء اللعبة (القبطان).\nتُحفظ اللعبة في تخزين NEO-BOT، وتُستأنف بعد إعادة التشغيل؛ الحسم يدوي كيلا تنتهي مرحلة أثناء انقطاع البوت.`;
