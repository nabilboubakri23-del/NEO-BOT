import { child } from '../../core/logger.js';
import docStore from '../database/docStore.js';
import { getGroup, isParticipantAdmin } from '../groups/groupCache.js';
import { isOwner } from '../owners/ownerStore.js';
import { box } from '../../utils/formatter.js';

const log = child('group-watch');
const DOC = 'groupWatch';
const WINDOW_MS = 15_000;
export const GROUP_ADD_BURST_THRESHOLD = 12;
export const ACTOR_ADD_BURST_THRESHOLD = 8;
const ENFORCEMENT_COOLDOWN_MS = 5 * 60_000;
const ACTOR_REMOVAL_COOLDOWN_MS = 10 * 60_000;
const MAX_TARGETS_IN_ALERT = 20;
const watchEvents = new WeakMap();

let settings = null;
const enforcedAt = new Map();
const removedActorAt = new Map();

const digits = (value) => String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const clean = (value, max = 180) => String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export const participantIds = (participant) => {
    if (typeof participant === 'string') return [participant];
    if (!participant || typeof participant !== 'object') return [];
    return [...new Set([participant.id, participant.jid, participant.phoneNumber, participant.lid, participant.username]
        .filter((value) => typeof value === 'string' && value.trim()))];
};

const participantLine = (participant) => {
    const ids = [...new Set(participantIds(participant))];
    return ids.length ? ids.map((id) => clean(id, 100)).join(' | ') : 'غير متاح';
};

const actorValues = (update) => [...new Set([update?.author, update?.authorPn, update?.authorUsername]
    .filter((value) => typeof value === 'string' && value.trim()))];

const actorKey = (update) => update?.authorPn || update?.author || update?.authorUsername || '';
const actionLabel = (action) => ({
    add: 'إضافة أعضاء',
    remove: 'إزالة أعضاء',
    promote: 'ترقية إلى مشرف',
    demote: 'إزالة صلاحية مشرف'
}[action] || `تغيير أعضاء (${clean(action, 40) || 'غير معروف'})`);

const timestamp = (at) => new Date(at).toISOString();

export const createJoinBurstTracker = (windowMs = WINDOW_MS) => {
    const groups = new Map();

    return {
        record(group, participants, actor, now = Date.now()) {
            let state = groups.get(group);
            if (!state) {
                state = { targets: new Map(), actors: new Map() };
                groups.set(group, state);
            }
            const cutoff = now - windowMs;
            for (const [id, at] of state.targets) if (at < cutoff) state.targets.delete(id);
            for (const [key, targets] of state.actors) {
                for (const [id, at] of targets) if (at < cutoff) targets.delete(id);
                if (!targets.size) state.actors.delete(key);
            }

            const key = String(actor || '');
            if (key && !state.actors.has(key)) state.actors.set(key, new Map());
            for (const participant of participants || []) {
                const ids = participantIds(participant);
                const id = ids[0];
                if (!id) continue;
                state.targets.set(id, now);
                if (key) state.actors.get(key).set(id, now);
            }
            const groupTargets = [...state.targets.keys()];
            const actorTargets = key ? [...(state.actors.get(key)?.keys() || [])] : [];
            return {
                groupCount: groupTargets.length,
                actorCount: actorTargets.length,
                groupTargets,
                actorTargets
            };
        },
        clear() {
            groups.clear();
        }
    };
};

const burstTracker = createJoinBurstTracker(WINDOW_MS);

const isEnabled = (group) => settings?.[group]?.enabled === true;

export const loadGroupWatch = async () => {
    settings = await docStore.open(DOC, () => ({}));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
    return settings;
};

export const isGroupWatchEnabled = (group) => isEnabled(group);

export const setGroupWatchEnabled = async (group, enabled) => {
    if (!settings) throw new Error('Group watch settings are not loaded.');
    if (enabled) settings[group] = { ...(settings[group] || {}), enabled: true };
    else if (settings[group]) {
        delete settings[group].enabled;
        if (!Object.keys(settings[group]).length) delete settings[group];
    }
    docStore.touch(DOC);
    await docStore.saveNow(DOC);
    return isEnabled(group);
};

const alert = async (sock, group, lines) => {
    try {
        await sock.sendMessage(group, { text: box('GROUP WATCH', lines) });
    } catch (error) {
        log.warn({ group, error: error?.message }, 'Could not send a group-watch alert.');
    }
};

const actorIsBotOrOwner = (sock, actorJids) => {
    const values = actorJids.map((jid) => String(jid));
    const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean).map((jid) => digits(jid));
    if (values.some((jid) => botIds.includes(digits(jid)))) return true;

    const phoneJid = values.find((jid) => jid.includes('@s.whatsapp.net'));
    const lidJid = values.find((jid) => jid.includes('@lid'));
    return isOwner({
        senderNumber: phoneJid ? digits(phoneJid) : '',
        senderLid: lidJid ? digits(lidJid) : ''
    });
};

const protectMassAdd = async (sock, update, burst, now) => {
    const group = update.id;
    const actorJids = actorValues(update);
    const actor = actorKey(update);
    const needsProtection = burst.groupCount >= GROUP_ADD_BURST_THRESHOLD
        || burst.actorCount >= ACTOR_ADD_BURST_THRESHOLD;
    if (!needsProtection) return [];

    const lines = [
        `رصدت موجة إضافة: ${burst.groupCount} أعضاء مميزين خلال ${WINDOW_MS / 1000} ثانية.`,
        `العتبة: ${GROUP_ADD_BURST_THRESHOLD} للمجموعة أو ${ACTOR_ADD_BURST_THRESHOLD} من منفذ واحد. هذه إشارة تقديرية وليست إثباتاً قاطعاً على هجوم.`,
        '',
        'الأعضاء المضافون ضمن نافذة الرصد:',
        ...((burst.actorCount >= ACTOR_ADD_BURST_THRESHOLD ? burst.actorTargets : burst.groupTargets)
            .slice(0, MAX_TARGETS_IN_ALERT)
            .map((jid, index) => `${index + 1}. ${clean(jid, 100)}`)),
        ...((burst.actorCount >= ACTOR_ADD_BURST_THRESHOLD ? burst.actorTargets : burst.groupTargets).length > MAX_TARGETS_IN_ALERT
            ? [`… و${(burst.actorCount >= ACTOR_ADD_BURST_THRESHOLD ? burst.actorTargets : burst.groupTargets).length - MAX_TARGETS_IN_ALERT} آخرون.`]
            : [])
    ];

    const lastEnforced = enforcedAt.get(group) || 0;
    const mayEnforce = now - lastEnforced >= ENFORCEMENT_COOLDOWN_MS;
    let metadata = null;
    let botAdmin = false;
    if (mayEnforce || burst.actorCount >= ACTOR_ADD_BURST_THRESHOLD) {
        metadata = await getGroup(sock, group);
        const botIds = [sock?.user?.id, sock?.user?.lid].filter(Boolean).map(digits);
        botAdmin = Boolean(metadata?.participants?.some((participant) =>
            [participant.id, participant.phoneNumber, participant.lid]
                .filter(Boolean)
                .some((jid) => botIds.includes(digits(jid)))
            && isParticipantAdmin(participant)
        ));
    }

    if (mayEnforce) {
        enforcedAt.set(group, now);
        if (!botAdmin) {
            lines.push('تعذر تقييد الإضافات تلقائياً: البوت ليس مشرفاً أو تعذر التحقق من صلاحياته.');
        } else if (typeof sock.groupMemberAddMode !== 'function') {
            lines.push('تعذر تقييد الإضافات: واجهة groupMemberAddMode غير متاحة في إصدار المكتبة.');
        } else if (metadata?.memberAddMode === 'admin_add') {
            lines.push('الحماية: إضافة الأعضاء مقيدة للمشرفين بالفعل.');
        } else {
            try {
                await sock.groupMemberAddMode(group, 'admin_add');
                lines.push('الحماية: تم ضبط الإضافة لتكون للمشرفين فقط. يبقى هذا القيد حتى يغيره مشرف يدوياً.');
            } catch {
                lines.push('فشل تقييد الإضافات؛ راجع سجل البوت للتفاصيل.');
            }
        }
    } else {
        lines.push('الحماية: أُجل تكرار تغيير الإعدادات بسبب حدّ التكرار؛ استمر رصد الحدث.');
    }

    const mayRemoveActor = burst.actorCount >= ACTOR_ADD_BURST_THRESHOLD && actor && actorJids.length;
    if (!mayRemoveActor) return lines;
    const removalKey = `${group}:${actor}`;
    if (now - (removedActorAt.get(removalKey) || 0) < ACTOR_REMOVAL_COOLDOWN_MS) {
        lines.push(`لم تتكرر إزالة المنفذ خلال ${ACTOR_REMOVAL_COOLDOWN_MS / 60_000} دقائق.`);
        return lines;
    }
    if (!botAdmin) {
        lines.push('لم يُطرد المنفذ: تعذر التحقق من أن البوت مشرف في المجموعة.');
        return lines;
    }
    if (actorIsBotOrOwner(sock, actorJids)) {
        lines.push('لم يُطرد المنفذ: الحساب تابع للبوت أو أحد ملاكه.');
        return lines;
    }

    const actorParticipant = metadata?.participants?.find((participant) =>
        [participant.id, participant.phoneNumber, participant.lid]
            .filter(Boolean)
            .some((jid) => actorJids.some((actorJid) => digits(actorJid) === digits(jid)))
    );
    if (!actorParticipant) {
        lines.push('لم يُطرد المنفذ: لم أتمكن من مطابقته بعضو حالي في المجموعة.');
        return lines;
    }
    if (isParticipantAdmin(actorParticipant)) {
        lines.push('لم يُطرد المنفذ: هو مشرف في المجموعة؛ لن أزيل مشرفاً آلياً.');
        return lines;
    }
    if (typeof sock.groupParticipantsUpdate !== 'function') {
        lines.push('لم يُطرد المنفذ: واجهة إزالة الأعضاء غير متاحة.');
        return lines;
    }

    removedActorAt.set(removalKey, now);
    try {
        await sock.groupParticipantsUpdate(group, [actorParticipant.id || actorJids[0]], 'remove');
        lines.push(`الإجراء: أُزيل المنفذ غير المشرف بعد ${burst.actorCount} إضافات مميزة منه خلال النافذة.`);
    } catch {
        lines.push('فشلت إزالة المنفذ؛ راجع سجل البوت للتفاصيل.');
    }
    return lines;
};

const handleParticipants = async (sock, update) => {
    const group = update?.id;
    if (!group || !isEnabled(group)) return;
    const participants = Array.isArray(update.participants) ? update.participants : [];
    const actorJids = actorValues(update);
    const actor = actorKey(update);
    const at = Date.now();
    const lines = [
        `المجموعة: ${clean(group, 150)}`,
        `الحدث: ${actionLabel(update.action)}`,
        `المنفذ: ${actorJids.length ? actorJids.map((jid) => clean(jid, 100)).join(' | ') : 'غير متاح في الحدث'}`,
        `الوقت: ${timestamp(at)}`,
        `عدد المتأثرين: ${participants.length}`
    ];
    const shown = participants.slice(0, MAX_TARGETS_IN_ALERT);
    if (shown.length) {
        lines.push('', 'المتأثرون:', ...shown.map((participant, index) => `${index + 1}. ${participantLine(participant)}`));
        if (participants.length > shown.length) lines.push(`… و${participants.length - shown.length} آخرون.`);
    }

    if (update.action === 'add' && participants.length) {
        const burst = burstTracker.record(group, participants, actor, at);
        const protectionLines = await protectMassAdd(sock, update, burst, at);
        if (protectionLines.length) lines.push('', ...protectionLines);
    }
    await alert(sock, group, lines);
};

const groupFieldLabels = {
    subject: 'اسم المجموعة',
    desc: 'الوصف',
    announce: 'صلاحية إرسال الرسائل',
    restrict: 'صلاحية تعديل إعدادات المجموعة',
    memberAddMode: 'صلاحية إضافة الأعضاء',
    joinApprovalMode: 'موافقة المشرف على المنضمين',
    ephemeralDuration: 'مدة الرسائل المؤقتة'
};

const groupFieldValue = (key, value) => {
    if (key === 'desc' && value && typeof value === 'object') value = value.text || value.description || JSON.stringify(value);
    if (key === 'announce') return value ? 'المشرفون فقط' : 'كل الأعضاء';
    if (key === 'restrict') return value ? 'المشرفون فقط' : 'كل الأعضاء';
    if (key === 'memberAddMode') return value === 'admin_add' ? 'المشرفون فقط' : clean(value, 100);
    if (key === 'joinApprovalMode') return value === 'on' ? 'مفعّل' : value === 'off' ? 'متوقف' : clean(value, 100);
    if (key === 'ephemeralDuration') return `${clean(value, 40)} ثانية`;
    return clean(value, 180) || 'فارغ';
};

const handleGroupUpdate = async (sock, updates) => {
    for (const update of Array.isArray(updates) ? updates : []) {
        const group = update?.id;
        if (!group || !isEnabled(group)) continue;
        const fields = Object.keys(groupFieldLabels).filter((key) => Object.hasOwn(update, key));
        const actorJids = actorValues(update);
        const lines = [
            `المجموعة: ${clean(group, 150)}`,
            'الحدث: تغيير في بيانات أو إعدادات المجموعة',
            `المنفذ: ${actorJids.length ? actorJids.map((jid) => clean(jid, 100)).join(' | ') : 'غير متاح في الحدث'}`,
            `الوقت: ${timestamp(Date.now())}`
        ];
        if (fields.length) lines.push('', ...fields.map((key) => `${groupFieldLabels[key]}: ${groupFieldValue(key, update[key])}`));
        else lines.push('', 'التفاصيل: وصل حدث تغيير، لكن البيانات التفصيلية غير متاحة.');
        await alert(sock, group, lines);
    }
};

const handleJoinRequest = async (sock, update) => {
    const group = update?.id;
    if (!group || !isEnabled(group)) return;
    const actor = actorValues(update);
    const target = [update.participant, update.participantPn].filter(Boolean).map((jid) => clean(jid, 100));
    await alert(sock, group, [
        `المجموعة: ${clean(group, 150)}`,
        `الحدث: طلب انضمام (${clean(update.action || 'غير معروف', 40)})`,
        `طريقة الطلب: ${clean(update.method || 'غير متاحة', 60)}`,
        `المنفذ: ${actor.length ? actor.join(' | ') : 'غير متاح في الحدث'}`,
        `المتقدم: ${target.length ? target.join(' | ') : 'غير متاح في الحدث'}`,
        `الوقت: ${timestamp(Date.now())}`
    ]);
};

export const attachGroupWatch = (sock) => {
    if (!sock?.ev?.on || watchEvents.has(sock)) return watchEvents.get(sock) || (() => {});
    const onParticipants = (update) => void handleParticipants(sock, update).catch((error) =>
        log.error({ group: update?.id, error: error?.message }, 'Participant monitor handler failed.')
    );
    const onGroups = (updates) => void handleGroupUpdate(sock, updates).catch((error) =>
        log.error({ error: error?.message }, 'Group metadata monitor handler failed.')
    );
    const onJoinRequest = (update) => void handleJoinRequest(sock, update).catch((error) =>
        log.error({ group: update?.id, error: error?.message }, 'Join-request monitor handler failed.')
    );
    sock.ev.on('group-participants.update', onParticipants);
    sock.ev.on('groups.update', onGroups);
    sock.ev.on('group.join-request', onJoinRequest);
    const cleanup = () => {
        sock.ev.off?.('group-participants.update', onParticipants);
        sock.ev.off?.('groups.update', onGroups);
        sock.ev.off?.('group.join-request', onJoinRequest);
        watchEvents.delete(sock);
    };
    watchEvents.set(sock, cleanup);
    return cleanup;
};

export const groupWatchLimits = Object.freeze({
    windowMs: WINDOW_MS,
    groupThreshold: GROUP_ADD_BURST_THRESHOLD,
    actorThreshold: ACTOR_ADD_BURST_THRESHOLD
});
