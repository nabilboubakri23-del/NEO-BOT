// commands/owner/airich.js
// Command: .airich
// Permission: Owner or higher
// Demo of the AIRich builder from the baileys fork: text, table, code and suggestions in one rich reply.

import { AIRich } from 'baileys';
import config from '../../config/config.js';
import { box } from '../../utils/formatter.js';

const P = config.bot.prefix;

const getChatJid = (message) => message?.chat || message?.key?.remoteJid || message?.raw?.key?.remoteJid || null;

export function buildDemo(sock) {
    return new AIRich(sock)
        .addText('NEO-BOT AIRich demo: text, table, code and suggestions in one message.')
        .addTable([
            ['Feature', 'Status'],
            ['Text', 'ok'],
            ['Table', 'ok'],
            ['Code', 'ok']
        ])
        .addCode("const bot = 'NEO-BOT';\nconsole.log(`hello from ${bot}`);", 'javascript')
        .addSuggest(['More', 'Ping']);
}

const airichCommand = {
    name: 'airich',
    aliases: ['richai'],
    category: 'owner',
    description: 'Owner test: sends a Meta-AI-style rich message (text, table, code, suggestions) using AIRich.',
    usage: '',
    permission: 'owner',
    enabled: true,
    cooldown: 5,

    async execute(sock, message, args, ctx) {
        const chatJid = getChatJid(message);
        if (!chatJid) return;
        if (ctx?.access && !ctx.access.isOwner && !ctx.access.isCreator && !ctx.access.isRoot) {
            return sock.sendMessage(chatJid, { text: box('AIRICH', ['Access denied.', 'Owner rank required.']) }, { quoted: message?.raw || message });
        }
        try {
            await buildDemo(sock).send(chatJid);
        } catch (err) {
            await sock.sendMessage(chatJid, { text: box('AIRICH', [`Failed: ${err.message}`, `Usage: ${P}airich`]) }, { quoted: message?.raw || message });
        }
    },

    async run(sock, message, args, ctx) {
        return this.execute(sock, message, args, ctx);
    }
};

export default airichCommand;
