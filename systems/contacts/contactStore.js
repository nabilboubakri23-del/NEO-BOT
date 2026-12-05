import docStore from '../database/docStore.js';

const NAME = 'contacts';
const empty = () => ({ entries: {} });
const digits = (value) => String(value ?? '').replace(/\D/g, '');

export const normalizeContactName = (value) => {
    const name = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 60) return null;
    return name;
};

const validIdentity = (identity) => ({
    number: digits(identity?.number || identity?.phone),
    lid: digits(identity?.lid)
});

const matches = (entry, identity) => Boolean(
    (identity.number && entry?.number === identity.number) ||
    (identity.lid && entry?.lid === identity.lid)
);

export const createContactStore = (store = docStore) => {
    const open = async () => {
        const data = await store.open(NAME, empty);
        if (!data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) data.entries = {};
        return data;
    };

    const find = (entries, identity) => Object.entries(entries).find(([, entry]) => matches(entry, identity)) || null;

    return {
        async register(identity, rawName) {
            const person = validIdentity(identity);
            const name = normalizeContactName(rawName);
            if (!person.number && !person.lid) return { ok: false, reason: 'identity' };
            if (!name) return { ok: false, reason: 'name' };
            const data = await open();
            const found = find(data.entries, person);
            const key = person.number ? `pn:${person.number}` : `lid:${person.lid}`;
            const previous = found?.[1];
            if (found && found[0] !== key) delete data.entries[found[0]];
            data.entries[key] = {
                number: person.number || previous?.number || '',
                lid: person.lid || previous?.lid || '',
                name,
                updatedAt: new Date().toISOString()
            };
            store.touch(NAME);
            await store.saveNow?.(NAME);
            return { ok: true, entry: data.entries[key] };
        },

        async getName(identity) {
            const person = validIdentity(identity);
            if (!person.number && !person.lid) return null;
            const data = await open();
            return find(data.entries, person)?.[1]?.name || null;
        },

        async remove(identity) {
            const person = validIdentity(identity);
            if (!person.number && !person.lid) return null;
            const data = await open();
            const found = find(data.entries, person);
            if (!found) return null;
            delete data.entries[found[0]];
            store.touch(NAME);
            await store.saveNow?.(NAME);
            return found[1];
        },

        async list() {
            const data = await open();
            return Object.values(data.entries).sort((a, b) => a.name.localeCompare(b.name));
        }
    };
};

const contactStore = createContactStore();
export default contactStore;
export const registerContact = (...args) => contactStore.register(...args);
export const getRegisteredContactName = (...args) => contactStore.getName(...args);
export const removeContact = (...args) => contactStore.remove(...args);
export const listContacts = (...args) => contactStore.list(...args);
