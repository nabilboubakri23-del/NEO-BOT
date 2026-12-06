import { messageProcessingQueue } from '../../core/messages/processingQueue.js';
import { getSpeedMode, setSpeedMode } from '../../systems/performance/speedMode.js';
import { box, success } from '../../utils/formatter.js';
import { UsageError } from '../../utils/errors.js';

const statusText = () => {
    const queue = messageProcessingQueue.snapshot();
    return box('SPEED MODE', [
        `Mode: ${getSpeedMode() ? 'ON' : 'OFF'}`,
        `Message workers: ${queue.concurrency} (${queue.active} active, ${queue.pending} queued)`,
        'ON processes different chats concurrently while preserving each chat\'s message order.',
        'Anti-ban, rate limits, permissions, and platform safeguards stay enabled.'
    ]);
};

export default {
    name: 'speed',
    category: 'owner',
    description: 'Creator-only bounded message-processing acceleration; protection remains enabled.',
    usage: '[on|off|status]',
    examples: ['on', 'off', 'status'],
    permission: 'creator',
    cooldown: 0,

    async execute(_sock, message, args) {
        const action = String(args[0] || 'status').toLowerCase();
        if (args.length > 1 || !['on', 'off', 'status'].includes(action)) throw new UsageError('Use: .speed on, .speed off, or .speed status.');
        if (action === 'status') return message.reply(statusText());

        const enabled = action === 'on';
        const changed = enabled !== getSpeedMode();
        setSpeedMode(enabled);
        return message.reply(success('SPEED MODE', [
            changed ? `Mode switched ${enabled ? 'ON' : 'OFF'}.` : `Mode is already ${enabled ? 'ON' : 'OFF'}.`,
            `Message workers: ${messageProcessingQueue.limit}.`,
            'Per-chat message order and anti-ban protections remain enabled.'
        ]));
    }
};
