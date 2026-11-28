import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { runner } from './runnerClient.js';

/**
 * Polls the runner until the current job ends, then calls onDone(lastResult).
 * One watcher at a time (the runner runs one job at a time).
 */

const log = child('claude');
let active = null;

export const isWatching = () => Boolean(active);

export function watchJob(onDone) {
    if (active) clearTimeout(active.timer);
    const startedAt = Date.now();
    const job = { timer: null };
    active = job;

    const tick = async () => {
        if (active !== job) return;
        try {
            const st = await runner.status();
            if (!st.busy) {
                active = null;
                return onDone(st.last_result || null, st);
            }
        } catch (e) {
            log.warn(`status poll failed: ${e.message}`);
        }
        if (Date.now() - startedAt > config.claudeRunner.maxWatchMs) {
            active = null;
            return onDone(null, null, 'watch time limit reached');
        }
        job.timer = setTimeout(tick, config.claudeRunner.pollMs);
    };
    job.timer = setTimeout(tick, config.claudeRunner.pollMs);
}

export function stopWatching() {
    if (active) clearTimeout(active.timer);
    active = null;
}
