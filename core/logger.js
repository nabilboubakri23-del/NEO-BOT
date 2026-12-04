import pino from 'pino';
import config from '../config/config.js';
import { record } from './logBuffer.js';

// Paths that must never reach the logs.
const REDACT = [
    'qr', '*.qr',
    'pairingCode', '*.pairingCode', 'code', '*.code',
    'creds', '*.creds', 'keys', '*.keys',
    'key.encryptionKey', 'encryptionKey', '*.encryptionKey',
    'token', '*.token', 'text', '*.text', 'body', '*.body'
];

const transport = config.logging.pretty
    ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' } }
    : undefined;

const buildLogger = () => {
    const options = {
        level: config.logging.level,
        base: { app: 'neo-bot' },
        redact: { paths: REDACT, censor: '[REDACTED]' },
        // Keep a short sanitized copy of recent lines for the .logs command.
        hooks: {
            logMethod(args, method, level) {
                record(level, this.bindings?.().module, args);
                return method.apply(this, args);
            }
        }
    };
    try {
        return pino({ ...options, transport });
    } catch {
        // pino-pretty is optional; fall back to JSON logs.
        return pino(options);
    }
};

const logger = buildLogger();

/** Keep Baileys internals silent: some library info logs serialize nested Signal session keys. */
export const baileysLogger = pino({ level: 'silent', redact: { paths: REDACT, censor: '[REDACTED]' } });

export const child = (module) => logger.child({ module });

export default logger;
