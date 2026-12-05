import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { describeError } from '../../utils/errors.js';
import { pokemonStore } from './pokemonStore.js';
import { translate } from './i18n.js';
import { battleManager } from './battleManager.js';
import { dispatchBattleControl } from './battleInput.js';
import { sendButtons } from '../menus/interactiveMenu.js';

const log = child('pokemon-messages');
let activeSocket = null;

battleManager.setBattleMessageSender(async (groupId, text) => {
    try {
        if (activeSocket) await activeSocket.sendMessage(groupId, { text });
    } catch (error) {
        log.error(`Battle message send failed: ${error?.message || error}`);
    }
});

export const setPokemonMessageSocket = (sock) => {
    activeSocket = sock || null;
};

const announcePokemonSpawn = async (sock, groupId, spawn) => {
    if (!spawn?.name) return;

    const values = { name: spawn.name, prefix: config.bot.prefix };
    const spawnText = spawn.rarity === 'easter egg'
        ? translate('pokemon.spawn.anomaly', values)
        : translate('pokemon.spawn.standard', values);

    try {
        await sendButtons(sock, groupId, {
            title: 'POKÉMON SPAWN',
            body: spawnText,
            footer: config.bot.footer,
            image: spawn.cardImage || undefined,
            buttons: [{ type: 'copy', text: '📋 نسخ أمر الصيد', code: `${config.bot.prefix}catch ${spawn.name}` }]
        }, { fallbackText: spawnText });
        pokemonStore.markSpawnSent(groupId);
    } catch (error) {
        log.warn(`Pokemon spawn image failed for ${groupId}: ${error?.message || error}`);
        try {
            await sock.sendMessage(groupId, { text: spawnText });
            pokemonStore.markSpawnSent(groupId);
        } catch (textError) {
            log.error(`Pokemon spawn announce failed for ${groupId}: ${textError?.message || textError}`);
        }
    }
};

/** Count ordinary group messages toward spawn cadence, after message hooks allow them. */
export const handlePokemonMessage = async (sock, message) => {
    if (message.fromMe || !message.isGroup || message.text.startsWith(config.bot.prefix)) return;
    try {
        const spawn = await pokemonStore.countMessage(message.chat);
        if (spawn) {
            announcePokemonSpawn(sock, message.chat, spawn).catch((error) => {
                log.error(`Pokemon spawn announce error: ${error?.message || error}`);
            });
        }
    } catch (error) {
        log.warn(`Pokemon countMessage failed: ${error?.message || error}`);
    }
};

export const dispatchPokemonBattleControl = (message) =>
    dispatchBattleControl(message, battleManager);

export const announceRestoredPokemonSpawns = async (sock) => {
    for (const [groupId, spawn] of pokemonStore.getUnannouncedSpawns()) {
        await announcePokemonSpawn(sock, groupId, spawn);
    }
};
