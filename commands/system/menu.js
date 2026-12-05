import config from '../../config/config.js';
import connectionManager from '../../core/connection.js';
import commandHandler from '../../core/commandHandler.js';
import { sendButtons, sendListMenu } from '../../systems/menus/interactiveMenu.js';
import { CATEGORIES, categoryOf, findCategory } from '../../systems/menus/menuLayout.js';
import { accessSpec, effectiveRank, rankBadge } from '../../systems/permissions/permissions.js';
import { levelOf } from '../../systems/permissions/ranks.js';
import { box, formatDuration } from '../../utils/formatter.js';
import { getOwners } from '../../systems/owners/ownerStore.js';

/**
 * .menu — multi-level interactive menu built from the command registry.
 *
 *   Main list (categories) ──► category list (its commands) ──► runs the command
 *          ▲                              │
 *          └────────── BACK ◄─────────────┘
 *
 * Selection ids:  menu:main · menu:cat:<key> · menu:panel · .<command>
 */

const { name: BOT, version, prefix: P, footer, website } = config.bot;
const CATEGORY_PAGE_SIZE = 6;
const MENU_PAGE_SIZE = 8;

/** Commands of each category key that the sender may see. */
const grouped = (access) => {
    const map = new Map(CATEGORIES.map((c) => [c.key, []]));
    for (const command of commandHandler.visible(access)) map.get(categoryOf(command.category).key).push(command);
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return map;
};

/**
 * Owner-only categories show for owners, and for anyone who unlocked one of their
 * commands by rank (e.g. a moderator and .ban). Commands open to everyone there
 * (".owner claim") do not make the panel appear for plain users.
 */
const shown = (access, groups = grouped(access)) =>
    CATEGORIES.filter((c) => !c.ownerOnly || access.isOwner || groups.get(c.key).some((cmd) => levelOf(effectiveRank(cmd).rank) > levelOf('user')));

const sendMain = async (sock, message, ctx, requestedPage = 1) => {
    const groups = grouped(ctx.access);
    const categories = shown(ctx.access, groups);
    const pageCount = Math.max(1, Math.ceil(categories.length / MENU_PAGE_SIZE));
    const page = Math.min(pageCount, Math.max(1, Number.parseInt(requestedPage, 10) || 1));
    const pageCategories = categories.slice((page - 1) * MENU_PAGE_SIZE, page * MENU_PAGE_SIZE);
    const sections = [];
    for (const category of pageCategories) {
        let section = sections.find((s) => s.title === category.section);
        if (!section) sections.push((section = { title: category.section, rows: [] }));
        const count = groups.get(category.key).length;
        section.rows.push({
            id: `menu:cat:${category.key}:1`,
            title: category.title,
            description: count ? `${count} command${count > 1 ? 's' : ''} · ${category.description}` : `Coming soon · ${category.description}`
        });
    }
    if (pageCount > 1) {
        const navigation = [];
        if (page > 1) navigation.push({ id: `menu:main:${page - 1}`, title: `⬅ PREVIOUS · ${page - 1}/${pageCount}`, description: 'Browse the previous category page.' });
        if (page < pageCount) navigation.push({ id: `menu:main:${page + 1}`, title: `NEXT · ${page + 1}/${pageCount} ➜`, description: 'Browse more categories.' });
        sections.push({ title: `PAGE ${page}/${pageCount}`, rows: navigation });
    }
    const rank = ctx.access.rank;
    const body = box(BOT, [`👋 Hello, ${message.pushName || 'there'}!`, '', `${rank.emoji} ${rank.label} · v${version} · Online`, '', `Choose a category · Page ${page}/${pageCount}`, 'Every category is available across the menu pages.']);

    await sendListMenu(sock, message.chat, { title: `✨ ${BOT} · MENU`, body, footer, buttonText: '📚 BROWSE MENU', sections }, {
        quoted: message.raw,
        fallbackText: [body, '', ...pageCategories.map((c) => `• ${P}menu ${c.key}  (${c.title})`), ...(page < pageCount ? ['', `Next page: ${P}menu page ${page + 1}`] : [])].join('\n')
    });
};

const sendCategory = async (sock, message, ctx, key, requestedPage = 1) => {
    const category = findCategory(key);
    const groups = grouped(ctx.access);
    if (!category || !shown(ctx.access, groups).includes(category)) return sendMain(sock, message, ctx);
    const commands = groups.get(category.key);
    const pageCount = Math.max(1, Math.ceil(commands.length / CATEGORY_PAGE_SIZE));
    const page = Math.min(pageCount, Math.max(1, Number.parseInt(requestedPage, 10) || 1));
    const pageCommands = commands.slice((page - 1) * CATEGORY_PAGE_SIZE, page * CATEGORY_PAGE_SIZE);

    const rows = pageCommands.map((c) => ({
        // Commands that need arguments open their help card instead of running empty.
        id: c.minArgs ? `help:cmd:${c.name}` : `${P}${c.name}`,
        title: `${P}${c.name}${rankBadge(c) ? ` ${rankBadge(c)}` : ''}`,
        description: (c.description || '').slice(0, 70) + (accessSpec(c).requires.includes('groupAdmin') ? ' (admins)' : '')
    }));
    const body = box(category.title, [
        category.description,
        '',
        commands.length ? `${commands.length} command${commands.length > 1 ? 's' : ''} · page ${page}/${pageCount}.` : 'Coming soon. No commands yet.',
        commands.length ? 'Choose a command below. Use the navigation rows for more.' : 'Use the navigation row to go back.'
    ]);
    const sections = [];
    if (rows.length) sections.push({ title: category.title, rows });
    const navigation = [
        { id: 'menu:main', title: '⬅ MAIN MENU', description: 'Return to all categories.' }
    ];
    if (page > 1) navigation.push({ id: `menu:cat:${category.key}:${page - 1}`, title: `⬅ PREVIOUS · ${page - 1}/${pageCount}`, description: 'Browse the previous command page.' });
    if (page < pageCount) navigation.push({ id: `menu:cat:${category.key}:${page + 1}`, title: `NEXT · ${page + 1}/${pageCount} ➜`, description: 'Browse more commands in this category.' });
    if (category.key === 'system') navigation.push({ id: 'menu:panel', title: '⚙ BOT PANEL', description: 'Uptime, links and quick actions.' });
    sections.push({
        title: `NAVIGATION · ${page}/${pageCount}`,
        rows: navigation
    });

    await sendListMenu(sock, message.chat, { title: `${category.title} · ${page}/${pageCount}`, body, footer, buttonText: '🎮 CHOOSE COMMAND', sections }, {
        quoted: message.raw,
        fallbackText: [body, '', ...pageCommands.map((c) => `• ${P}${c.name}${c.usage ? ` ${c.usage}` : ''}  ${c.description || ''}`), '', page > 1 ? `${P}menu ${category.key} ${page - 1}  → previous page` : '', page < pageCount ? `${P}menu ${category.key} ${page + 1}  → next page` : '', `${P}menu  → main menu`].filter(Boolean).join('\n')
    });
};

const sendPanel = async (sock, message) => {
    const uptime = connectionManager.connectedAt ? formatDuration(Date.now() - connectionManager.connectedAt) : '0s';
    await sendButtons(
        sock,
        message.chat,
        {
            title: 'SYSTEM',
            body: box('SYSTEM', [`Bot: ${BOT}`, `Version: ${version}`, `Prefix: ${P}`, `Uptime: ${uptime}`, `Commands: ${commandHandler.commands.size}`]),
            footer,
            buttons: [
                { type: 'reply', text: 'STATS', id: `${P}stats` },
                { type: 'reply', text: 'HELP', id: `${P}help` },
                { type: 'reply', text: 'OWNER', id: 'menu:owner' },
                { type: 'url', text: 'OPEN WEBSITE', url: website },
                { type: 'copy', text: 'COPY CODE', code: `${P}menu` }
            ]
        },
        { quoted: message.raw }
    );
};

const showOwner = (message) => {
    const main = getOwners().owner.number || config.owner.numbers[0];
    return message.reply(box('OWNER', main ? [`wa.me/${main}`] : ['Owner not configured.']));
};

const route = (sock, message, ctx, parts) => {
    const [what, arg, page] = parts;
    if (what === 'main') return sendMain(sock, message, ctx, arg);
    if (what === 'cat') return sendCategory(sock, message, ctx, arg, page);
    if (what === 'panel') return sendPanel(sock, message);
    if (what === 'owner') return showOwner(message);
    return sendMain(sock, message, ctx);
};

export default {
    name: 'menu',
    aliases: ['start', 'list'],
    category: 'system',
    description: 'Interactive menu with every category and command.',
    usage: '[category] [page]',
    examples: ['', 'games 2', 'panel'],
    permission: 'public',
    cooldown: 2,

    onSelect: (sock, message, parts, ctx) => route(sock, message, ctx, parts),

    async execute(sock, message, args, ctx) {
        // Text navigation works even where interactive messages do not render.
        const target = args[0]?.toLowerCase();
        if (!target) return sendMain(sock, message, ctx);
        if (target === 'panel' || target === 'owner') return route(sock, message, ctx, [target]);
        if (target === 'page') return sendMain(sock, message, ctx, args[1]);
        return sendCategory(sock, message, ctx, target, args[1]);
    }
};
