import docStore from '../database/docStore.js';

const DOCUMENT = 'performance';
let state = { speedMode: false };
let document = null;

/** Load creator-controlled performance settings before message handling starts. */
export const loadSpeedMode = async () => {
    const stored = await docStore.open(DOCUMENT, () => ({ speedMode: false }));
    document = stored;
    state = { speedMode: stored.speedMode === true };
    return state.speedMode;
};

export const getSpeedMode = () => state.speedMode;

export const setSpeedMode = (enabled) => {
    state.speedMode = Boolean(enabled);
    // loadSpeedMode runs during startup, before any command can change this value.
    if (document) document.speedMode = state.speedMode;
    docStore.touch(DOCUMENT);
    return state.speedMode;
};
