import config from '../../config/config.js';
import commandHandler from '../commandHandler.js';
import events from '../events.js';
import { isOwner, learnIdentity } from '../../systems/owners/ownerStore.js';
import { learnRankIdentity } from '../../systems/permissions/rankStore.js';
import { getSetting } from '../../systems/settings/settingsStore.js';
import { trackMessage } from '../../systems/users/userStore.js';
import { countMessage } from '../../systems/stats/statsStore.js';
import { dispatchPokemonBattleControl, handlePokemonMessage } from '../../systems/pokemon/messageIntegration.js';

/** Apply message hooks and route the serialized, identity-enriched message. */
export const routeMessage = async (sock, message) => {
    if (!message.fromMe && isOwner(message)) await learnIdentity(message).catch(() => {});
    if (!message.fromMe) learnRankIdentity(message);

    countMessage();
    if (!message.fromMe && getSetting('autoRead')) sock.readMessages?.([message.raw.key]).catch(() => {});
    if (!message.fromMe && !(await events.barrier('message', { sock, message }))) return;

    await handlePokemonMessage(sock, message);

    const isCommand = message.text.startsWith(config.bot.prefix);
    if (message.fromMe && !message.selectionId && !isCommand) {
        await events.emit('message:self', { sock, message });
        return;
    }

    if (message.selectionId) {
        await commandHandler.handleSelection(sock, message);
    } else if (isCommand) {
        const battleInput = dispatchPokemonBattleControl(message);
        if (!battleInput.handled) await commandHandler.handleCommand(sock, message);
    } else if (!message.fromMe) {
        if (message.isGroup && message.text) {
            const battleResult = dispatchPokemonBattleControl(message);
            if (!battleResult.handled) trackMessage(message);
        } else {
            trackMessage(message);
        }
    }
};
