import { messageProcessingQueue } from '../../core/messages/processingQueue.js';
import { box } from '../../utils/formatter.js';
import { UsageError } from '../../utils/errors.js';

const statusText = () => {
    const queue = messageProcessingQueue.snapshot();
    return box('SPEED MODE', [
        'Mode: ALWAYS ON',
        `Message workers: ${queue.concurrency} (${queue.active} active, ${queue.pending} queued)`,
        'Different chats are processed concurrently; each chat keeps its message order.',
        'Anti-ban, rate limits, permissions, and platform safeguards stay enabled.'
    ]);
};

export default {
    name: 'speed',
    category: 'owner',
    description: 'Creator-only status for permanent bounded message-processing acceleration.',
    usage: '[status]',
    examples: ['status'],
    permission: 'creator',
    cooldown: 0,

    async execute(_sock, message, args) {
        if (args.length > 1 || (args[0] && String(args[0]).toLowerCase() !== 'status')) {
            throw new UsageError('Speed is always on; use .speed status to view the current queue.');
        }
        return message.reply(statusText());
    }
};
