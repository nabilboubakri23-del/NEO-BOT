import test from 'node:test';
import assert from 'node:assert/strict';
import { activeSpawns } from '../systems/pokemon/pokemonStore.js';
import { announceRestoredPokemonSpawns } from '../systems/pokemon/messageIntegration.js';

test('automatic Pokémon spawn announcement includes a native copy button for the exact catch command', async () => {
  const group = 'copy-catch-button-test@g.us';
  const spawn = {
    name: 'Mewtwo',
    rarity: null,
    cardImage: null,
    announcedAt: null,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000
  };
  activeSpawns.set(group, spawn);

  try {
    let sent;
    const sock = {
      user: { id: 'bot@s.whatsapp.net' },
      relayMessage: async (_jid, payload) => { sent = payload; }
    };
    await announceRestoredPokemonSpawns(sock);

    const interactive = sent?.interactiveMessage;
    assert.match(interactive.body.text, /Mewtwo/);
    assert.match(interactive.body.text, /\.catch Mewtwo/);
    assert.deepEqual(JSON.parse(interactive.nativeFlowMessage.buttons[0].buttonParamsJson), {
      display_text: '📋 نسخ أمر الصيد',
      copy_code: '.catch Mewtwo'
    });
    assert.ok(spawn.announcedAt);
  } finally {
    activeSpawns.delete(group);
  }
});
