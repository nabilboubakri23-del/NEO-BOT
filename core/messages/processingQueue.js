import { getSpeedMode } from '../../systems/performance/speedMode.js';

/**
 * Bounded, per-chat FIFO message processing. Different chats can progress in parallel,
 * while messages from one chat remain strictly ordered. The speed mode only changes
 * inbound processing concurrency; outgoing traffic remains governed by anti-ban.
 */
export class ChatProcessingQueue {
    constructor({ normalConcurrency = 3, fastConcurrency = 8, isFast = () => false } = {}) {
        if (!Number.isInteger(normalConcurrency) || normalConcurrency < 1) throw new TypeError('normalConcurrency must be a positive integer.');
        if (!Number.isInteger(fastConcurrency) || fastConcurrency < normalConcurrency) throw new TypeError('fastConcurrency must be an integer at least as large as normalConcurrency.');
        this.normalConcurrency = normalConcurrency;
        this.fastConcurrency = fastConcurrency;
        this.isFast = isFast;
        this.queues = new Map();
        this.runningChats = new Set();
        this.active = 0;
    }

    get limit() {
        return this.isFast() ? this.fastConcurrency : this.normalConcurrency;
    }

    get pending() {
        let total = 0;
        for (const queue of this.queues.values()) total += queue.length;
        return total;
    }

    snapshot() {
        return { active: this.active, pending: this.pending, concurrency: this.limit };
    }

    enqueue(chat, task) {
        if (typeof task !== 'function') return Promise.reject(new TypeError('task must be a function.'));
        const key = String(chat || 'unknown');
        let queue = this.queues.get(key);
        if (!queue) {
            queue = [];
            this.queues.set(key, queue);
        }

        const result = new Promise((resolve, reject) => queue.push({ task, resolve, reject }));
        this.#pump();
        return result;
    }

    #pump() {
        while (this.active < this.limit) {
            let next;
            for (const [chat, queue] of this.queues) {
                if (queue.length && !this.runningChats.has(chat)) {
                    next = { chat, queue, job: queue.shift() };
                    break;
                }
            }
            if (!next) return;

            const { chat, queue, job } = next;
            this.active += 1;
            this.runningChats.add(chat);
            Promise.resolve()
                .then(job.task)
                .then(job.resolve, job.reject)
                .finally(() => {
                    this.active -= 1;
                    this.runningChats.delete(chat);
                    if (queue.length === 0 && this.queues.get(chat) === queue) this.queues.delete(chat);
                    this.#pump();
                });
        }
    }
}

export const messageProcessingQueue = new ChatProcessingQueue({
    normalConcurrency: 3,
    fastConcurrency: 8,
    isFast: getSpeedMode
});
