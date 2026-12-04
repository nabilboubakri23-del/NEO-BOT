import { child } from '../../core/logger.js';
import docStore from '../database/docStore.js';
import { findParticipant, getGroup, invalidateGroup, isParticipantAdmin } from '../groups/groupCache.js';
import { isOwner } from '../owners/ownerStore.js';
import { resolveIdentity } from '../identity/identityResolver.js';
import { box } from '../../utils/formatter.js';

const log = child('group-watch');
const DOC = 'groupWatch';
const BURST_WINDOW_MS = 15_000;
const ADD_POLICY_WINDOW_MS = 60_000;
const MAX_ADD_PER_BATCH = 5;
const MAX_ADDS_PER_WINDOW = 5;
const MIN_ADD_INTERVAL_MS = 10_000;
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

const rawIdentityKey = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (raw.endsWith('@lid')) return digits(raw) ? `lid:${digits(raw)}` : '';
    if (raw.endsWith('@s.whatsapp.net') || raw.endsWith('@c.us')) return digits(raw) ? `pn:${digits(raw)}` : '';
    return `jid:${raw.toLowerCase()}`;
};

const identityKeys = (identity) => [...new Set([
    identity?.number ? `pn:${digits(identity.number)}` : '',
    identity?.lid ? `lid:${digits(identity.lid)}` : ''
].filter(Boolean))];

const trustedEntries = (value) => Array.isArray(value)
    ? value.map((entry) => [...new Set((Array.isArray(entry) ? entry : [entry])
        .filter((key) => typeof key === 'string' && key))]).filter((entry) => entry.length)
    : [];

const primaryIdentityKey = (identity, input) => identityKeys(identity)[0]
    || rawIdentityKey(typeof input === 'string' ? input : input?.id || input?.jid || input?.phoneNumber || input?.lid);

const identityInputFallback = (input) => typeof input === 'string'
    ? input
    : input?.id || input?.jid || input?.phoneNumber || input?.lid || input?.username || '';

const resolveIdentityInfo = async (sock, input) => {
    let identity = {};
    try {
        identity = await resolveIdentity(sock, input);
    } catch (error) {
        log.debug({ error: error?.message }, 'Identity resolution failed for a group-watch event.');
    }
    const raw = identityInputFallback(input);
    let label = 'غير متاح';
    if (identity.number) {
        label = `@${identity.number}${identity.lid ? ` (LID ${identity.lid})` : ''}`;
    } else if (identity.username) {
        label = `@${clean(identity.username, 64)}${identity.lid ? ` (LID ${identity.lid})` : ''} (رقم الهاتف غير متاح)`;
    } else if (identity.lid) {
        label = `LID ${identity.lid} (رقم الهاتف غير متاح في الحدث)`;
    } else if (raw) {
        label = `معرّف: ${clean(raw, 100)}`;
    }
    return {
        identity,
        key: primaryIdentityKey(identity, input),
        label,
        mentions: identity.number && identity.pnJid ? [identity.pnJid] : []
    };
};

const actorValues = (update) => [...new Set([update?.author, update?.authorPn, update?.authorUsername]
    .filter((value) => typeof value === 'string' && value.trim()))];

const actionLabel = (action) => ({
    add: 'إضافة أعضاء',
    remove: 'إزالة أعضاء',
    promote: 'ترقية إلى مشرف',
    demote: 'إزالة صلاحية مشرف',
    modify: 'تعديل هوية عضو'
}[action] || `تغيير أعضاء (${clean(action, 40) || 'غير معروف'})`);

const timestamp = (at) => {
    const numeric = Number(at);
    const millis = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.now();
    return new Date(millis).toISOString();
};

export const createJoinBurstTracker = (windowMs = BURST_WINDOW_MS) => {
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
        clear(group) {
            if (group) groups.delete(group);
            else groups.clear();
        }
    };
};

/**
 * Group-wide, rolling join guard. WhatsApp's event arrives after the membership
 * change, so rejected participants can only be removed after the event is seen.
 */
export const createAdditionPolicyTracker = ({
    windowMs = ADD_POLICY_WINDOW_MS,
    maxPerBatch = MAX_ADD_PER_BATCH,
    maxPerWindow = MAX_ADDS_PER_WINDOW,
    minIntervalMs = MIN_ADD_INTERVAL_MS
} = {}) => {
    const groups = new Map();

    return {
        record(group, targetKeys, now = Date.now(), { rejectAll = false } = {}) {
            let state = groups.get(group);
            if (!state) {
                state = { additions: new Map(), lastAttemptAt: null };
                groups.set(group, state);
            }
            const cutoff = now - windowMs;
            for (const [key, at] of state.additions) if (at < cutoff) state.additions.delete(key);
            const keys = [...new Set((targetKeys || []).filter((key) => typeof key === 'string' && key))];
            const allowed = [];
            const rejected = [];
            const reasons = new Set();
            const coolingDown = state.lastAttemptAt !== null && now - state.lastAttemptAt < minIntervalMs;

            if (rejectAll) {
                reasons.add('strict');
                rejected.push(...keys);
            } else if (coolingDown) {
                reasons.add('cooldown');
                rejected.push(...keys);
            } else {
                const capacity = Math.max(0, maxPerWindow - state.additions.size);
                for (const key of keys) {
                    if (state.additions.has(key)) {
                        reasons.add('repeat');
                        rejected.push(key);
                    } else if (allowed.length >= maxPerBatch) {
                        reasons.add('batch');
                        rejected.push(key);
                    } else if (allowed.length >= capacity) {
                        reasons.add('rate');
                        rejected.push(key);
                    } else {
                        allowed.push(key);
                    }
                }
            }

            // Count rate-limited attempts so a rejected burst cannot regain quota by
            // rotating actors. Strictly rejected actors consume only the short cooldown.
            if (!rejectAll) for (const key of keys) state.additions.set(key, now);
            if (keys.length || rejectAll) state.lastAttemptAt = now;
            return {
                allowed,
                rejected: [...new Set(rejected)],
                reasons: [...reasons],
                windowCount: state.additions.size,
                coolingDown
            };
        },
        clear(group) {
            if (group) groups.delete(group);
            else groups.clear();
        }
    };
};

const burstTracker = createJoinBurstTracker(BURST_WINDOW_MS);
const additionPolicyTracker = createAdditionPolicyTracker();

const isEnabled = (group) => settings?.[group]?.enabled === true;
const groupConfig = (group) => settings?.[group] || {};
const persistSettings = async () => {
    docStore.touch(DOC);
    await docStore.saveNow(DOC);
};

export const loadGroupWatch = async () => {
    settings = await docStore.open(DOC, () => ({}));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
    return settings;
};

export const isGroupWatchEnabled = (group) => isEnabled(group);

export const getGroupWatchConfig = (group) => {
    const config = groupConfig(group);
    return {
        enabled: config.enabled === true,
        strictAdds: config.strictAdds === true,
        trustedAdders: trustedEntries(config.trustedAdders),
        protectionBaseline: config.protectionBaseline || null
    };
};

export const setGroupWatchEnabled = async (group, enabled) => {
    if (!settings) throw new Error('Group watch settings are not loaded.');
    if (enabled) settings[group] = { ...(settings[group] || {}), enabled: true };
    else {
        if (settings[group]) {
            delete settings[group].enabled;
            if (!Object.keys(settings[group]).length) delete settings[group];
        }
        burstTracker.clear(group);
        additionPolicyTracker.clear(group);
    }
    await persistSettings();
    return isEnabled(group);
};

export const setGroupWatchStrictAdds = async (group, enabled) => {
    if (!settings) throw new Error('Group watch settings are not loaded.');
    const current = { ...(settings[group] || {}) };
    if (enabled) current.strictAdds = true;
    else delete current.strictAdds;
    if (Object.keys(current).length) settings[group] = current;
    else delete settings[group];
    await persistSettings();
    return settings[group]?.strictAdds === true;
};

export const updateTrustedGroupAdder = async (group, identity, trusted) => {
    if (!settings) throw new Error('Group watch settings are not loaded.');
    const keys = identityKeys(identity);
    if (!keys.length) return false;
    const current = { ...(settings[group] || {}) };
    const existing = trustedEntries(current.trustedAdders);
    let next;
    if (trusted) {
        const merged = [...keys];
        const remaining = [];
        for (const entry of existing) {
            if (entry.some((key) => keys.includes(key))) merged.push(...entry);
            else remaining.push(entry);
        }
        next = [...remaining, [...new Set(merged)]];
    } else {
        next = existing.filter((entry) => !entry.some((key) => keys.includes(key)));
    }
    if (next.length) current.trustedAdders = next;
    else delete current.trustedAdders;
    if (Object.keys(current).length) settings[group] = current;
    else delete settings[group];
    await persistSettings();
    return true;
};

const groupMentionList = (...infos) => [...new Set(infos.flatMap((info) => info?.mentions || []))]
    .filter(Boolean)
    .slice(0, MAX_TARGETS_IN_ALERT + 2);

const alert = async (sock, group, lines, mentions = []) => {
    try {
        const payload = { text: box('GROUP WATCH', lines) };
        if (mentions.length) payload.mentions = [...new Set(mentions)].slice(0, MAX_TARGETS_IN_ALERT + 2);
        await sock.sendMessage(group, payload);
    } catch (error) {
        log.warn({ group, error: error?.message }, 'Could not send a group-watch alert.');
    }
};

const botIdentity = async (sock) => resolveIdentity(sock, {
    jid: sock?.user?.id || '',
    id: sock?.user?.id || '',
    phoneNumber: sock?.user?.id || '',
    lid: sock?.user?.lid || ''
});

const participantForIdentity = (metadata, identity) => findParticipant(
    metadata,
    identity?.number,
    identity?.lid,
    identity?.pnJid,
    identity?.lidJid,
    identity?.jid
);

const getEnforcementContext = async (sock, group, knownMetadata = null) => {
    const metadata = knownMetadata || await getGroup(sock, group);
    if (!metadata) return { metadata: null, botAdmin: false, botParticipant: null };
    let identity = {};
    try {
        identity = await botIdentity(sock);
    } catch (error) {
        log.debug({ group, error: error?.message }, 'Could not resolve bot identity for group enforcement.');
    }
    const botParticipant = participantForIdentity(metadata, identity)
        || findParticipant(metadata, sock?.user?.id, sock?.user?.lid);
    return { metadata, botAdmin: isParticipantAdmin(botParticipant), botParticipant };
};

const isOwnerIdentity = (identity) => isOwner({
    senderNumber: identity?.number || '',
    senderLid: identity?.lid || ''
});

const isBotIdentity = async (sock, identity) => {
    if (!identity) return false;
    try {
        const me = await botIdentity(sock);
        const left = identityKeys(identity);
        const right = identityKeys(me);
        return left.some((key) => right.includes(key));
    } catch {
        return false;
    }
};

const isTrustedAdder = async (sock, group, identity) => {
    if (isOwnerIdentity(identity) || await isBotIdentity(sock, identity)) return true;
    const allowed = groupConfig(group).trustedAdders;
    if (!Array.isArray(allowed)) return false;
    const keys = identityKeys(identity);
    return trustedEntries(allowed).some((entry) => entry.some((key) => keys.includes(key)));
};

const participantJid = (participant) => {
    if (typeof participant === 'string') return participant;
    if (!participant || typeof participant !== 'object') return '';
    return participant.id || participant.jid || participant.phoneNumber || participant.lid || '';
};

const removeParticipants = async (sock, group, participants, knownContext = null) => {
    const context = knownContext || await getEnforcementContext(sock, group);
    if (!context.botAdmin) return { removed: [], failed: [], context, reason: 'bot_not_admin' };
    if (typeof sock.groupParticipantsUpdate !== 'function') {
        return { removed: [], failed: [], context, reason: 'api_unavailable' };
    }
    const jids = [...new Set(participants.map(participantJid).filter(Boolean))];
    const removed = [];
    const failed = [];
    const unknown = [];
    for (let i = 0; i < jids.length; i += 5) {
        const batch = jids.slice(i, i + 5);
        try {
            const results = await sock.groupParticipantsUpdate(group, batch, 'remove');
            if (!Array.isArray(results) || !results.length) {
                unknown.push(...batch);
                continue;
            }
            const resultByJid = new Map(results.map((result) => [result.jid, String(result.status || '200')]));
            for (const jid of batch) {
                const status = resultByJid.get(jid);
                if (status === '200') removed.push(jid);
                else if (status) failed.push(jid);
                else unknown.push(jid);
            }
        } catch (error) {
            log.warn({ group, count: batch.length, error: error?.message }, 'Could not remove participants blocked by group-watch policy.');
            failed.push(...batch);
        }
    }
    return { removed, failed, unknown, context };
};

const addPolicyReason = (reason) => ({
    strict: 'الفاعل غير موجود في قائمة الموثوقين؛ وضع الحماية الصارم يرفض الإضافة حتى لو كانت لشخص واحد.',
    cooldown: `لم يمضِ فاصل ${MIN_ADD_INTERVAL_MS / 1000} ثوانٍ بين محاولتي إضافة.`,
    batch: `تجاوزت العملية حد ${MAX_ADD_PER_BATCH} أعضاء في الموجة الواحدة.`,
    rate: `تجاوزت المجموعة حد ${MAX_ADDS_PER_WINDOW} إضافات خلال ${ADD_POLICY_WINDOW_MS / 1000} ثانية.`,
    repeat: 'تكررت هوية عضو خلال نافذة الحماية؛ أُوقفت محاولة إعادة إضافته.'
}[reason] || 'تم تجاوز سياسة الإضافة.');

const fallbackAdminOnly = async (sock, group, now, knownContext = null) => {
    const last = enforcedAt.get(group) || 0;
    if (now - last < ENFORCEMENT_COOLDOWN_MS) return 'تأجلت إعادة محاولة تقييد الإضافة بسبب حد التكرار.';
    enforcedAt.set(group, now);
    const context = knownContext || await getEnforcementContext(sock, group);
    if (!context.botAdmin) return 'تعذر ضبط الإضافة: البوت ليس مشرفاً أو تعذر التحقق من صلاحياته.';
    if (typeof sock.groupMemberAddMode !== 'function') return 'واجهة groupMemberAddMode غير متاحة في الإصدار المثبت.';
    if (context.metadata?.memberAddMode === false) return 'إضافة الأعضاء مقيدة للمشرفين بالفعل.';
    try {
        await sock.groupMemberAddMode(group, 'admin_add');
        invalidateGroup(group);
        return 'أُعيد تقييد إضافة الأعضاء للمشرفين فقط.';
    } catch (error) {
        log.warn({ group, error: error?.message }, 'Could not restore admin-only add mode after a burst.');
        return 'فشل تقييد الإضافة؛ راجع سجل البوت.';
    }
};

const maybeRemoveActor = async (sock, group, actorInfo, context, now) => {
    const identity = actorInfo?.identity;
    if (!identity || isOwnerIdentity(identity) || await isBotIdentity(sock, identity)) return 'لم يُزل الفاعل: تعذّر تحديده بأمان أو أنه مالك/حساب البوت.';
    const actorParticipant = participantForIdentity(context?.metadata, identity);
    if (!actorParticipant) return 'لم يُزل الفاعل: لم أتمكن من مطابقته بعضو حالي.';
    if (isParticipantAdmin(actorParticipant)) return 'لم يُزل الفاعل: لن أزيل مشرفاً آلياً.';
    const key = actorInfo.key || identity.jid || '';
    const removalKey = `${group}:${key}`;
    if (now - (removedActorAt.get(removalKey) || 0) < ACTOR_REMOVAL_COOLDOWN_MS) {
        return `لم تتكرر إزالة الفاعل خلال ${ACTOR_REMOVAL_COOLDOWN_MS / 60_000} دقائق.`;
    }
    const result = await removeParticipants(sock, group, [actorParticipant], context);
    if (result.removed.length) {
        removedActorAt.set(removalKey, now);
        return 'أُزيل الفاعل غير المشرف بعد تحقق موجة الإضافة.';
    }
    return result.reason === 'bot_not_admin'
        ? 'لم يُزل الفاعل: البوت ليس مشرفاً.'
        : result.failed.length
            ? 'فشلت إزالة الفاعل؛ راجع سجل البوت.'
            : 'لم تؤكد واجهة واتساب إزالة الفاعل.';
};

export const applyGroupWatchProtection = async (sock, group) => {
    const lines = [];
    const metadata = await getGroup(sock, group);
    if (!metadata) return ['تعذر قراءة إعدادات المجموعة؛ بقيت المراقبة مفعّلة دون تأكيد القيود.'];
    const context = await getEnforcementContext(sock, group, metadata);
    if (!context.botAdmin) return ['لم تُطبّق قيود الإضافة: يجب أن يكون البوت مشرفاً. ستبقى مراقبة الأحداث مفعّلة.'];

    const current = { ...(settings[group] || {}) };
    if (!current.protectionBaseline) {
        current.protectionBaseline = {
            memberAddMode: typeof metadata.memberAddMode === 'boolean' ? metadata.memberAddMode : null,
            joinApprovalMode: typeof metadata.joinApprovalMode === 'boolean' ? metadata.joinApprovalMode : null
        };
        settings[group] = current;
        await persistSettings();
    }

    if (typeof sock.groupMemberAddMode !== 'function') {
        lines.push('تعذر ضبط الإضافة: واجهة groupMemberAddMode غير متاحة.');
    } else if (metadata.memberAddMode === false) {
        lines.push('إضافة الأعضاء مقيدة للمشرفين بالفعل.');
    } else {
        try {
            await sock.groupMemberAddMode(group, 'admin_add');
            invalidateGroup(group);
            lines.push('تم تقييد إضافة الأعضاء للمشرفين فقط.');
        } catch (error) {
            log.warn({ group, error: error?.message }, 'Could not enable admin-only add mode.');
            lines.push('فشل تقييد الإضافة للمشرفين؛ راجع صلاحيات البوت.');
        }
    }

    if (typeof sock.groupJoinApprovalMode !== 'function') {
        lines.push('تعذر تفعيل موافقة المشرف على طلبات الانضمام عبر روابط الدعوة: الواجهة غير متاحة.');
    } else if (metadata.joinApprovalMode === true) {
        lines.push('موافقة المشرف على طلبات الانضمام مفعّلة بالفعل.');
    } else {
        try {
            await sock.groupJoinApprovalMode(group, 'on');
            invalidateGroup(group);
            lines.push('تم تفعيل موافقة المشرف على طلبات الانضمام عبر روابط الدعوة.');
        } catch (error) {
            log.warn({ group, error: error?.message }, 'Could not enable join approval mode.');
            lines.push('فشل تفعيل موافقة طلبات الانضمام؛ راجع صلاحيات البوت.');
        }
    }
    return lines;
};

export const restoreGroupWatchProtection = async (sock, group) => {
    const config = groupConfig(group);
    const baseline = config.protectionBaseline;
    if (!baseline) return ['لا توجد إعدادات سابقة مسجلة لاستعادتها؛ لم أغيّر إعدادات المجموعة عند الإيقاف.'];
    const metadata = await getGroup(sock, group);
    if (!metadata) return ['تعذرت قراءة إعدادات المجموعة؛ لم أستطع استعادة القيود. أعد المحاولة لاحقاً.'];
    const context = await getEnforcementContext(sock, group, metadata);
    if (!context.botAdmin) return ['أُوقفت المراقبة، لكن لم أستطع استعادة الإعدادات لأن البوت ليس مشرفاً.'];

    const lines = [];
    let keepBaseline = false;
    if (baseline.memberAddMode === true && metadata.memberAddMode === false) {
        if (typeof sock.groupMemberAddMode !== 'function') {
            keepBaseline = true;
            lines.push('تعذرت استعادة صلاحية الإضافة السابقة: الواجهة غير متاحة.');
        } else {
            try {
                await sock.groupMemberAddMode(group, 'all_member_add');
                invalidateGroup(group);
                lines.push('أُعيدت صلاحية إضافة الأعضاء إلى حالتها السابقة (كل الأعضاء).');
            } catch (error) {
                keepBaseline = true;
                log.warn({ group, error: error?.message }, 'Could not restore prior member-add mode.');
                lines.push('فشلت استعادة صلاحية الإضافة السابقة؛ أعد المحاولة لاحقاً.');
            }
        }
    } else if (baseline.memberAddMode === null || typeof metadata.memberAddMode !== 'boolean') {
        lines.push('لم تتوفر حالة الإضافة السابقة بما يكفي لاستعادتها؛ تركت الإعداد الحالي دون تغيير.');
    } else if (metadata.memberAddMode === baseline.memberAddMode) {
        lines.push('حالة إضافة الأعضاء مطابقة لما كانت عليه قبل التفعيل.');
    } else {
        lines.push('تغيّر إعداد إضافة الأعضاء أثناء المراقبة؛ تركته كما هو ولم أستبدل اختيار المشرف.');
    }

    if (baseline.joinApprovalMode === false && metadata.joinApprovalMode === true) {
        if (typeof sock.groupJoinApprovalMode !== 'function') {
            keepBaseline = true;
            lines.push('تعذرت استعادة إعداد موافقة طلبات الانضمام: الواجهة غير متاحة.');
        } else {
            try {
                await sock.groupJoinApprovalMode(group, 'off');
                invalidateGroup(group);
                lines.push('أُعيد إعداد موافقة طلبات الانضمام إلى حالته السابقة (متوقف).');
            } catch (error) {
                keepBaseline = true;
                log.warn({ group, error: error?.message }, 'Could not restore prior join-approval mode.');
                lines.push('فشلت استعادة إعداد الموافقة السابق؛ أعد المحاولة لاحقاً.');
            }
        }
    } else if (baseline.joinApprovalMode === null || typeof metadata.joinApprovalMode !== 'boolean') {
        lines.push('لم تتوفر حالة موافقة الانضمام السابقة بما يكفي لاستعادتها؛ تركت الإعداد الحالي دون تغيير.');
    } else if (metadata.joinApprovalMode === baseline.joinApprovalMode) {
        lines.push('حالة موافقة طلبات الانضمام مطابقة لما كانت عليه قبل التفعيل.');
    } else {
        lines.push('تغيّر إعداد موافقة الانضمام أثناء المراقبة؛ تركته كما هو ولم أستبدل اختيار المشرف.');
    }

    if (!keepBaseline) {
        const next = { ...config };
        delete next.protectionBaseline;
        if (Object.keys(next).length) settings[group] = next;
        else delete settings[group];
        await persistSettings();
    }
    return lines;
};

const participantLine = (info) => info?.label || 'غير متاح';

const formatPolicyReasons = (reasons) => reasons.map(addPolicyReason);

const removalSummary = (result, requestedCount) => {
    if (result.reason === 'bot_not_admin') return 'تعذر إيقاف الإضافة بعد الحدث: البوت ليس مشرفاً أو تعذر التحقق من صلاحياته.';
    if (result.reason === 'api_unavailable') return 'تعذر إيقاف الإضافة بعد الحدث: واجهة إزالة الأعضاء غير متاحة.';
    const parts = [];
    if (result.removed?.length) parts.push(`أُزيل ${result.removed.length} من ${requestedCount} أعضاء بعد وصول حدث الإضافة.`);
    if (result.failed?.length) parts.push(`فشلت إزالة ${result.failed.length}؛ راجع سجل البوت.`);
    if (result.unknown?.length) parts.push(`لم تتأكد نتيجة إزالة ${result.unknown.length}؛ تحقق يدوياً.`);
    return parts.join(' ') || 'لم تؤكد واجهة واتساب نتيجة الإزالة؛ تحقق يدوياً.';
};

const handleParticipants = async (sock, update) => {
    const group = update?.id;
    if (!group || !isEnabled(group)) return;
    const participants = Array.isArray(update.participants) ? update.participants : [];
    const actorInputs = actorValues(update);
    const actorSource = {
        id: update.author || '',
        phoneNumber: update.authorPn || '',
        username: update.authorUsername || ''
    };
    const actorInfo = await resolveIdentityInfo(sock, actorSource);
    const participantInfos = await Promise.all(participants.map((participant) => resolveIdentityInfo(sock, participant)));
    const at = Date.now();
    const lines = [
        `المجموعة: ${clean(group, 150)}`,
        `الحدث: ${actionLabel(update.action)}`,
        `المنفذ: ${actorInputs.length ? actorInfo.label : 'غير متاح في الحدث'}`,
        `الوقت: ${timestamp(at)}`,
        `عدد المتأثرين: ${participants.length}`
    ];
    const shown = participantInfos.slice(0, MAX_TARGETS_IN_ALERT);
    if (shown.length) {
        lines.push('', 'المتأثرون:', ...shown.map((info, index) => `${index + 1}. ${participantLine(info)}`));
        if (participantInfos.length > shown.length) lines.push(`… و${participantInfos.length - shown.length} آخرون.`);
    }
    const mentions = groupMentionList(actorInfo, ...shown);

    if (update.action === 'add' && participants.length) {
        const config = groupConfig(group);
        const burst = burstTracker.record(group, participants, actorInfo.key || actorInputs[0] || '', at);
        const strictDenied = config.strictAdds === true && !await isTrustedAdder(sock, group, actorInfo.identity);
        const decision = additionPolicyTracker.record(
            group,
            participantInfos.map((info) => info.key),
            at,
            { rejectAll: strictDenied }
        );
        const rejectedSet = new Set(strictDenied
            ? participantInfos.map((info) => info.key).filter(Boolean)
            : decision.rejected);
        const targetsToRemove = strictDenied
            ? participants
            : participants.filter((participant, index) => rejectedSet.has(participantInfos[index]?.key));

        if (strictDenied || decision.rejected.length) {
            lines.push('', 'إنذار الحماية: تم تجاوز سياسة إضافة الأعضاء.');
            lines.push(...formatPolicyReasons(strictDenied ? ['strict', ...decision.reasons.filter((reason) => reason !== 'strict')] : decision.reasons));
            const removal = await removeParticipants(sock, group, targetsToRemove);
            lines.push(removalSummary(removal, targetsToRemove.length));
        } else {
            lines.push('', `الحماية: الإضافة ضمن الحدود (${MAX_ADD_PER_BATCH} لكل عملية، ${MAX_ADDS_PER_WINDOW} لكل ${ADD_POLICY_WINDOW_MS / 1000} ثانية، وفاصل ${MIN_ADD_INTERVAL_MS / 1000} ثوانٍ).`);
        }

        const groupBurst = burst.groupCount >= GROUP_ADD_BURST_THRESHOLD;
        const actorBurst = burst.actorCount >= ACTOR_ADD_BURST_THRESHOLD;
        if (groupBurst || actorBurst) {
            lines.push('', `رصدت نمط موجة إضافة: ${burst.groupCount} أعضاء خلال ${BURST_WINDOW_MS / 1000} ثانية، أو ${burst.actorCount} من الفاعل نفسه. هذه إشارة حماية وليست دليلاً على نية الفاعل.`);
            const context = await getEnforcementContext(sock, group);
            lines.push(await fallbackAdminOnly(sock, group, at, context));
            if (actorBurst && actorInputs.length) lines.push(await maybeRemoveActor(sock, group, actorInfo, context, at));
        }
    }
    await alert(sock, group, lines, mentions);
};

const groupFieldLabels = {
    subject: 'اسم المجموعة',
    desc: 'الوصف',
    announce: 'صلاحية إرسال الرسائل',
    restrict: 'صلاحية تعديل إعدادات المجموعة',
    memberAddMode: 'صلاحية إضافة الأعضاء',
    joinApprovalMode: 'موافقة المشرف على طلبات الانضمام',
    ephemeralDuration: 'مدة الرسائل المؤقتة',
    inviteCode: 'رابط/رمز الدعوة'
};

const groupFieldValue = (key, value) => {
    if (key === 'desc' && value && typeof value === 'object') value = value.text || value.description || JSON.stringify(value);
    if (key === 'announce') return value ? 'المشرفون فقط' : 'كل الأعضاء';
    if (key === 'restrict') return value ? 'المشرفون فقط' : 'كل الأعضاء';
    if (key === 'memberAddMode') return value === false ? 'المشرفون فقط' : value === true ? 'كل الأعضاء' : clean(value, 100);
    if (key === 'joinApprovalMode') return value === true ? 'مفعّل' : value === false ? 'متوقف' : clean(value, 100);
    if (key === 'ephemeralDuration') return `${clean(value, 40)} ثانية`;
    if (key === 'inviteCode') return value ? 'تم تغيير رمز/رابط الدعوة (القيمة مخفية)' : 'فارغ';
    return clean(value, 180) || 'فارغ';
};

const handleGroupUpdate = async (sock, updates) => {
    for (const update of Array.isArray(updates) ? updates : []) {
        const group = update?.id;
        if (!group || !isEnabled(group)) continue;
        const fields = Object.keys(groupFieldLabels).filter((key) => Object.hasOwn(update, key));
        const hasActor = actorValues(update).length > 0;
        const actorInfo = await resolveIdentityInfo(sock, {
            id: update.author || '',
            phoneNumber: update.authorPn || '',
            username: update.authorUsername || ''
        });
        const lines = [
            `المجموعة: ${clean(group, 150)}`,
            'الحدث: تغيير في بيانات أو إعدادات المجموعة',
            `المنفذ: ${hasActor ? actorInfo.label : 'غير متاح في الحدث'}`,
            `الوقت: ${timestamp(Date.now())}`
        ];
        if (fields.length) lines.push('', ...fields.map((key) => `${groupFieldLabels[key]}: ${groupFieldValue(key, update[key])}`));
        else lines.push('', 'التفاصيل: وصل حدث تغيير، لكن البيانات التفصيلية غير متاحة.');
        await alert(sock, group, lines, groupMentionList(actorInfo));
    }
};

const handleJoinRequest = async (sock, update) => {
    const group = update?.id;
    if (!group || !isEnabled(group)) return;
    const actor = await resolveIdentityInfo(sock, {
        id: update.author || '', phoneNumber: update.authorPn || '', username: update.authorUsername || ''
    });
    const target = await resolveIdentityInfo(sock, {
        id: update.participant || '', phoneNumber: update.participantPn || ''
    });
    await alert(sock, group, [
        `المجموعة: ${clean(group, 150)}`,
        `الحدث: طلب انضمام (${clean(update.action || 'غير معروف', 40)})`,
        `طريقة الطلب: ${clean(update.method || 'غير متاحة', 60)}`,
        `المنفذ: ${actor.label}`,
        `المتقدم: ${target.label}`,
        `الوقت: ${timestamp(Date.now())}`,
        'طلب الانضمام يبقى خاضعاً لقرار المشرف؛ لم تتم الموافقة عليه آلياً.'
    ], groupMentionList(actor, target));
};

const handleMemberTagUpdate = async (sock, update) => {
    const group = update?.groupId;
    if (!group || !isEnabled(group)) return;
    const member = await resolveIdentityInfo(sock, {
        id: update.participant || '',
        participantAlt: update.participantAlt || ''
    });
    await alert(sock, group, [
        `المجموعة: ${clean(group, 150)}`,
        'الحدث: تغيير وسم/علامة عضو في المجموعة',
        `العضو المذكور في الحدث: ${member.label}`,
        `الوسم: ${clean(update.label || 'غير متاح', 100)}`,
        `الوقت: ${timestamp(update.messageTimestamp || Date.now())}`,
        'هذا الحدث لا يوفّر فاعلاً منفصلاً عن العضو المذكور.'
    ], groupMentionList(member));
};

const handleGroupsUpsert = async (sock, updates) => {
    for (const update of Array.isArray(updates) ? updates : []) {
        const group = update?.id;
        if (!group || !isEnabled(group)) continue;
        const actor = await resolveIdentityInfo(sock, {
            id: update.author || '', phoneNumber: update.authorPn || '', username: update.authorUsername || ''
        });
        const owner = await resolveIdentityInfo(sock, {
            id: update.owner || '', phoneNumber: update.ownerPn || '', username: update.ownerUsername || ''
        });
        const lines = [
            `المجموعة: ${clean(group, 150)}`,
            'الحدث: إنشاء/تحديث بيانات مجموعة (groups.upsert)',
            `اسم المجموعة: ${clean(update.subject || 'غير متاح', 160)}`,
            `الفاعل: ${actor.label}`,
            `مالك المجموعة بحسب الحدث: ${owner.label}`,
            `الوقت: ${timestamp(update.creation || Date.now())}`
        ];
        await alert(sock, group, lines, groupMentionList(actor, owner));
    }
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
        log.error({ group: update?.id, error: error?.message }, 'Join-request handler failed.')
    );
    const onMemberTag = (update) => void handleMemberTagUpdate(sock, update).catch((error) =>
        log.error({ group: update?.groupId, error: error?.message }, 'Member-tag handler failed.')
    );
    const onGroupsUpsert = (updates) => void handleGroupsUpsert(sock, updates).catch((error) =>
        log.error({ error: error?.message }, 'Group-upsert handler failed.')
    );
    sock.ev.on('group-participants.update', onParticipants);
    sock.ev.on('groups.update', onGroups);
    sock.ev.on('group.join-request', onJoinRequest);
    sock.ev.on('group.member-tag.update', onMemberTag);
    sock.ev.on('groups.upsert', onGroupsUpsert);
    const cleanup = () => {
        sock.ev.off?.('group-participants.update', onParticipants);
        sock.ev.off?.('groups.update', onGroups);
        sock.ev.off?.('group.join-request', onJoinRequest);
        sock.ev.off?.('group.member-tag.update', onMemberTag);
        sock.ev.off?.('groups.upsert', onGroupsUpsert);
        watchEvents.delete(sock);
    };
    watchEvents.set(sock, cleanup);
    return cleanup;
};

export const groupWatchLimits = Object.freeze({
    windowMs: BURST_WINDOW_MS,
    groupThreshold: GROUP_ADD_BURST_THRESHOLD,
    actorThreshold: ACTOR_ADD_BURST_THRESHOLD,
    addWindowMs: ADD_POLICY_WINDOW_MS,
    maxAddPerBatch: MAX_ADD_PER_BATCH,
    maxAddsPerWindow: MAX_ADDS_PER_WINDOW,
    minAddIntervalMs: MIN_ADD_INTERVAL_MS
});
