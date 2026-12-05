# فالدورا — لعبة المافيا السردية

هذه إضافة أصلية متوافقة مع NEO-BOT (ES modules)، وليست نسخة من إضافة Baileys القديمة. تُحمّل تلقائياً من `commands/games/mafia.js`، وتخزن حالة الرحلات في مستند `valdora-games` عبر `systems/database/docStore.js`؛ لذا تستخدم MongoDB إذا كان مضبوطاً في البوت، وإلا التخزين المحلي في `data/valdora-games.json`.

## اللعب

داخل مجموعة: `.mafia create` ثم `.mafia join [لقب فريد]`، وبعد اكتمال أربعة لاعبين أو أكثر يبدأ القبطان بـ`.mafia start`. ترسل البطاقات سراً إلى الخاص. في الليل ينفذ أصحاب الأدوار أوامر `.mafia kill|heal|check|guard|revive [اللقب]` برسالة خاصة إلى البوت. في النهار يناقش الطاقم ويصوت بـ`.mafia vote [اللقب]`. القبطان يحسم المرحلة بـ`.mafia resolve`؛ الحسم اليدوي مقصود لتجنب ترك مؤقتات داخل الذاكرة تضيع عند إعادة تشغيل البوت. `.mafia status` يعرض الأحياء ومؤشر الخطر و`.mafia end` يغلق الرحلة.

الألقاب يجب أن تكون فريدة ويجري استهداف اللاعبين بمطابقة كاملة فقط. يمكن تغيير التصويت قبل الحسم. أدوار اللعبة وسردها وقواعدها مستقلة في `systems/games/valdoraEngine.js` و`systems/games/valdoraStory.js`، والتخزين في `systems/games/valdoraStore.js`.

## فحوصات

اختبارات قواعد اللعبة: `node --test tests/valdora.test.js`.
