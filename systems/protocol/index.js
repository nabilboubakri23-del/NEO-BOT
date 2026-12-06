// systems/protocol/index.js
// Bootstrap for the protocol subsystem.

import { registerAirichWatch } from './airichWatch.js';

let started = false;

export function startProtocolSystem() {
    if (started) return;
    started = true;
    registerAirichWatch();
}

export { registerAirichWatch };
