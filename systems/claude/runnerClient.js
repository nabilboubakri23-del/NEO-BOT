import config from '../../config/config.js';
import { UserError } from '../../utils/errors.js';

/**
 * HTTP client for the claude-runner service (Claude Code on Render).
 * Only knows the runner's API; watching jobs lives in jobWatcher.js.
 */

const { url, secret } = config.claudeRunner;

export const isConfigured = () => Boolean(url && secret);

async function call(path, { method = 'GET', body, timeoutMs = 90_000 } = {}) {
    if (!isConfigured()) throw new UserError('Claude runner is not set up: add RUNNER_SECRET to the bot environment.');
    let res;
    try {
        res = await fetch(`${url}${path}`, {
            method,
            headers: { 'content-type': 'application/json', 'x-runner-secret': secret },
            body: body ? JSON.stringify(body) : undefined,
            // A sleeping Render service can take about a minute to wake up.
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (e) {
        throw new UserError(`Claude runner unreachable: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { text }; }
    const host = new URL(url).host;
    if (res.status === 401) {
        throw new UserError(path === '/ping'
            ? `${host} answered 401: RUNNER_URL does not point to claude-runner (remove RUNNER_URL to use the default).`
            : `Claude runner at ${host} refused the secret (check RUNNER_SECRET).`);
    }
    if (res.status === 409) throw new UserError('Claude is busy with another task. Use .claude status or .claude cancel.');
    if (!res.ok) throw new UserError(`Claude runner (${host}) error ${res.status}: ${data.error || text.slice(0, 200)}`);
    return data;
}

/** Downloads the file made by the last make job: { buffer, name, mime }. */
async function artifact() {
    if (!isConfigured()) throw new UserError('Claude runner is not set up.');
    const res = await fetch(`${url}/artifact`, { headers: { 'x-runner-secret': secret }, signal: AbortSignal.timeout(180_000) });
    if (!res.ok) throw new UserError(`Could not download the result file (${res.status}).`);
    const name = decodeURIComponent(res.headers.get('x-filename') || 'result');
    return { buffer: Buffer.from(await res.arrayBuffer()), name, mime: res.headers.get('content-type') || 'application/octet-stream' };
}

export const runner = {
    wake: () => call('/ping'),
    status: () => call('/status'),
    run: (prompt, { provider, mode, delivery, inputs, site } = {}) =>
        call('/run', { method: 'POST', timeoutMs: 180_000, body: {
            prompt,
            ...(provider ? { provider } : {}),
            ...(mode ? { mode, delivery } : {}),
            ...(inputs?.length ? { inputs } : {}),
            ...(site ? { site } : {})
        } }),
    artifact,
    cancel: () => call('/cancel', { method: 'POST' }),
    retryPrimary: () => call('/retry-primary', { method: 'POST' })
};
