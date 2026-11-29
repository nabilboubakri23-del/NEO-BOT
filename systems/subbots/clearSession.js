import sessionManager from '../../core/sessionManager.js';
import config from '../../config/config.js';
import { assertEncryptionReady } from '../security/encryption.js';

const subBotId = String(process.env.SUBBOT_ID || '');
if (!config.subBot.worker || !/^[a-f0-9]{24}$/.test(subBotId)) {
    throw new Error('Refusing to clear a session outside a validated sub-bot worker.');
}

assertEncryptionReady();
try {
    await sessionManager.deleteSession();
} finally {
    await sessionManager.close();
}
