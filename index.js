import { verifyExtractorOnce } from './commands/download/.verification.js';
import config from './config/config.js';
import logger from './core/logger.js';
import connectionManager from './core/connection.js';
import authentication from './core/authentication.js';
import sessionManager from './core/sessionManager.js';
import commandHandler from './core/commandHandler.js';
import { handleUpsert, announceRestoredPokemonSpawns } from './core/messageHandler.js';
import { setUnlinkHandler, startSetupServer, stopSetupServer } from './core/setupServer.js';
import { startKeepAlive, stopKeepAlive } from './core/keepAlive.js';
import { startSessionCleaner, stopSessionCleaner } from './systems/session/sessionCleaner.js';
import { assertEncryptionReady } from './systems/security/encryption.js';
import { describeError } from './utils/errors.js';
import { terminalFrame } from './utils/formatter.js';
import { createClaimCode, initOwners, loadOwners } from './systems/owners/ownerStore.js';
import { applySavedChanges } from './systems/devtools/persistentFiles.js';
import docStore from './systems/database/docStore.js';
import { loadSettings } from './systems/settings/settingsStore.js';
import { loadUsers } from './systems/users/userStore.js';
import { loadStats } from './systems/stats/statsStore.js';
import pluginManager from './systems/plugins/pluginManager.js';
import { loadPermissions } from './systems/permissions/index.js';
import { installModerationGuard, loadModeration } from './systems/moderation/index.js';
import { loadEconomy } from './systems/economy/economyStore.js';
import { loadPokemon } from './systems/pokemon/pokemonStore.js';
import { loadXp } from './systems/xp/xpStore.js';
import subBotManager from './systems/subbots/subBotManager.js';
import { attachGroupWatch, loadGroupWatch } from './systems/groupWatch/index.js';
import { loadSpeedMode } from './systems/performance/speedMode.js';

const log = logger.child({ module: 'main' });
const isSubBotWorker = config.subBot.worker;
let workerDeadlineTimer = null;
let workerShutdown = null;

const sendWorkerMessage = (message) => {
    if (isSubBotWorker && process.connected) {
        try { process.send(message); } catch { /* parent may be shutting down */ }
    }
};

const sendWorkerStage = (stage, details = {}) => sendWorkerMessage({ type: 'worker-stage', stage, ...details });

const closeSubBotWorker = (reason, { logout = false, exitCode = 0 } = {}) => {
    if (!isSubBotWorker) return Promise.resolve();
    if (workerShutdown) return workerShutdown;
    clearTimeout(workerDeadlineTimer);
    workerShutdown = (async () => {
        stopKeepAlive();
        stopSessionCleaner();
        if (logout) {
            let timeout;
            await Promise.race([
                connectionManager.logout().catch(() => {}),
                new Promise((resolve) => { timeout = setTimeout(resolve, 5000); })
            ]);
            clearTimeout(timeout);
            await sessionManager.deleteSession().catch(() => {});
        } else {
            await connectionManager.stop().catch(() => {});
        }
        await sessionManager.close().catch(() => {});
        await docStore.close().catch(() => {});
        log.info({ reason }, 'Sub-bot worker stopped.');
        process.exit(exitCode);
    })();
    return workerShutdown;
};

/** One complete link attempt: report the exact reason to the manager (it reaches the site) and stop. No retries. */
let subBotLinked = false;
const failSubBotLink = (reason) => {
    if (subBotLinked || workerShutdown) return;
    const text = String(reason || 'Linking failed for an unknown reason.').replace(/[^\p{L}\p{N} .,:;()'\/_-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    log.warn({ reason: text }, 'Sub-bot link failed; stopping after a single attempt.');
    sendWorkerMessage({ type: 'auth-error', reason: text });
    closeSubBotWorker('auth-failed', { logout: true }).catch(() => {});
};

if (isSubBotWorker) {
    authentication.on('status', (status) => {
        if (status.state === 'connected') subBotLinked = true;
        if (status.state === 'waiting_qr') {
            sendWorkerStage('waiting-for-handshake');
        } else if (status.state === 'qr_ready' && status.qrDataUrl) {
            sendWorkerMessage({ type: 'qr-code', qrDataUrl: status.qrDataUrl });
        } else if (status.state === 'pairing_code' && status.pairingCode) {
            sendWorkerStage('pairing-code-ready');
            sendWorkerMessage({ type: 'pairing-code', code: status.pairingCode });
        } else if (status.state === 'error') {
            sendWorkerStage('auth-failed');
            failSubBotLink(status.error);
        }
    });
    connectionManager.on('auth-handshake', ({ method }) => sendWorkerStage('handshake-received', { method }));
    connectionManager.on('transport-close', ({ disconnectStatus, reason, wasAuthenticating }) => {
        sendWorkerStage('connection-closed', { disconnectStatus, reason });
        // 515 (restart required) is the normal step right after a successful link; any other close
        // while still linking is a failed attempt, so report it instead of retrying quietly.
        if (wasAuthenticating && !subBotLinked && disconnectStatus !== 515) {
            failSubBotLink(`WhatsApp closed the connection before the link finished (${reason}${disconnectStatus ? `, code ${disconnectStatus}` : ''}).`);
        }
    });
    process.on('message', (message) => {
        if (message?.type === 'shutdown') closeSubBotWorker(message.reason || 'requested', { logout: true }).catch(() => {});
        if (message?.type === 'suspend') closeSubBotWorker('host-shutdown').catch(() => {});
    });
    process.on('disconnect', () => closeSubBotWorker('parent-disconnected').catch(() => {}));
    const authDeadline = Number(process.env.SUBBOT_AUTH_DEADLINE || 0);
    if (authDeadline > Date.now()) {
        workerDeadlineTimer = setTimeout(() => {
            failSubBotLink('The code expired: the number was not linked within 10 minutes.');
        }, authDeadline - Date.now());
        workerDeadlineTimer.unref?.();
    }
}

/** Chooses an auth method (when needed) and starts the connection. */
const authenticateAndConnect = async ({ allowEnv = true } = {}) => {
    const hasSession = await sessionManager.hasValidSession();
    if (isSubBotWorker) sendWorkerStage(hasSession ? 'saved-session-found' : 'fresh-session');
    if (hasSession) {
        log.info('Saved session found. Restoring authentication.');
        return connectionManager.start(null);
    }
    log.info('No valid session found.');
    await sessionManager.deleteSession(); // clear partial/unfinished links
    const choice = await authentication.chooseMethod({ allowEnv });
    if (isSubBotWorker) sendWorkerStage('auth-method-selected', { method: choice.method });
    return connectionManager.start(choice);
};

const fatal = async (message, error) => {
    log.fatal(`${message}${error ? `: ${describeError(error)}` : ''}`);
    stopKeepAlive();
    stopSessionCleaner();
    if (!isSubBotWorker) await subBotManager.shutdown().catch(() => {});
    await connectionManager.stop();
    await stopSetupServer();
    await sessionManager.close();
    await docStore.close().catch(() => {});
    process.exit(1);
};

const main = async () => {
    log.info({ version: config.bot.version }, `Starting ${config.bot.name}...`);
    if (isSubBotWorker) sendWorkerStage('boot');

    if (process.argv.includes('--reset-session')) {
        assertEncryptionReady();
        await sessionManager.deleteSession();
        log.warn('Session reset requested. You will be asked to link WhatsApp again.');
    }

    assertEncryptionReady();
    if (isSubBotWorker) {
        const hardExpiry = Number(process.env.SUBBOT_EXPIRES_AT || 0);
        if (hardExpiry && hardExpiry <= Date.now()) {
            sendWorkerMessage({ type: 'expired' });
            await sessionManager.deleteSession();
            await sessionManager.close();
            return;
        }
    }
    loadOwners();
    await docStore.init();
    if (isSubBotWorker) sendWorkerStage('database-ready');
    if (!isSubBotWorker) await subBotManager.init();
    await initOwners(); // owners live in the database: survive redeploys
    if (!isSubBotWorker) await applySavedChanges().catch((error) => log.error(`Saved code changes not applied: ${describeError(error)}`)); // child bots never apply shared code changes
    await Promise.all([loadSettings(), loadUsers(), loadStats(), loadPermissions(), loadModeration(), loadEconomy(), loadXp(), loadGroupWatch(), loadSpeedMode()]);
    await loadPokemon().catch((error) => log.error(`Pokemon data preload failed: ${describeError(error)}`));
    installModerationGuard(); // before plugins, so removed messages never reach plugin hooks
    pluginManager.attach(commandHandler);
    await pluginManager.load(); // also (re)loads commands, merging plugin commands in
    if (isSubBotWorker) sendWorkerStage('plugins-ready');
    setUnlinkHandler(() => connectionManager.unlink());
    if (!isSubBotWorker) startSetupServer();
    if (!isSubBotWorker) startKeepAlive();
    startSessionCleaner();
    verifyExtractorOnce().catch(() => log.error('Download verification is unknown; affected platforms remain disabled.'));

    connectionManager.on('messages', (sock, upsert) => {
        handleUpsert(sock, upsert).catch((error) => log.error(`Upsert failed: ${describeError(error)}`));
    });
    connectionManager.on('open', (sock) => {
        attachGroupWatch(sock);
        announceRestoredPokemonSpawns(sock).catch((error) => log.warn(`Restored spawn announcement failed: ${error?.message || error}`));
    });

    let authAttempts = 0;
    connectionManager.on('open', () => {
        authAttempts = 0;
        if (isSubBotWorker) {
            const phone = String(connectionManager.sock?.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
            const expected = String(process.env.SUBBOT_OWNER_NUMBER || '').replace(/\D/g, '');
            if (!phone || !expected || phone !== expected) {
                sendWorkerMessage({ type: 'identity-mismatch' });
                closeSubBotWorker('linked-number-mismatch', { logout: true, exitCode: 1 }).catch(() => {});
                return;
            }
            const storedExpiry = Number(process.env.SUBBOT_EXPIRES_AT || 0);
            const expiresAt = storedExpiry || Date.now() + config.subBot.runtimeMs;
            process.env.SUBBOT_EXPIRES_AT = String(expiresAt);
            sendWorkerMessage({ type: 'connected', phone, expiresAt });
            clearTimeout(workerDeadlineTimer);
            workerDeadlineTimer = setTimeout(() => {
                sendWorkerMessage({ type: 'expired' });
                closeSubBotWorker('four-hour-limit', { logout: true }).catch(() => {});
            }, Math.max(1, expiresAt - Date.now()));
            workerDeadlineTimer.unref?.();
        } else {
            subBotManager.setMainSocket(connectionManager.sock);
            subBotManager.resume(connectionManager.sock).catch((error) => log.error(`Sub-bots could not be resumed: ${describeError(error)}`));
        }
        const claim = createClaimCode();
        if (claim) {
            // Printed only to the terminal, never to WhatsApp: proves the claimer controls the server.
            console.log(terminalFrame('NO MAIN OWNER SET', ['From your own WhatsApp send:', '', `${config.bot.prefix}owner claim ${claim}`, '', 'to the bot (private chat or group).']));
        }
    });
    connectionManager.on('auth-required', () => {
        if (isSubBotWorker) return failSubBotLink(authentication.status.error || 'Linking failed.'); // never re-ask or retry in a worker
        authAttempts += 1;
        log.warn('Returning to authentication selection.');
        // Env-based method is retried at most 3 times, then the user is asked interactively.
        authenticateAndConnect({ allowEnv: authAttempts < 3 }).catch((error) => fatal('Authentication failed', error));
    });
    connectionManager.on('stopped', (reason) => {
        log.error({ reason }, 'Connection stopped permanently.');
        if (reason === 'session_integrity') fatal('Session data could not be verified');
    });
    connectionManager.on('auth-refused', ({ disconnectStatus } = {}) => {
        if (isSubBotWorker) {
            // Keep the real reason visible through the control API, then exit instead of
            // idling until the 10-minute auth deadline.
            sendWorkerMessage({
                type: 'worker-error',
                reason: `WhatsApp refused the pairing handshake${disconnectStatus ? ` (${disconnectStatus})` : ''}. Wait at least an hour before trying again.`
            });
            closeSubBotWorker('pairing-refused').catch(() => {});
            return;
        }
        log.warn('Pairing refused repeatedly. Waiting for a new method selection on the setup page.');
        authenticateAndConnect({ allowEnv: false }).catch((error) => fatal('Authentication failed', error));
    });

    await authenticateAndConnect();
};

const shutdown = async (signal) => {
    log.info({ signal }, 'Shutting down gracefully.');
    if (isSubBotWorker) return closeSubBotWorker(signal, { logout: false });
    stopKeepAlive();
    stopSessionCleaner();
    await subBotManager.shutdown();
    await connectionManager.stop();
    await stopSetupServer();
    await sessionManager.close();
    await docStore.close().catch(() => {});
    process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => log.error(`Unhandled rejection: ${describeError(reason)}`));
process.on('uncaughtException', (error) => log.error(`Uncaught exception: ${describeError(error)}`));

main().catch((error) => fatal('Startup failed', error));
