/**
 * Shared constants for the Pokemon game.
 * Ported from Kitsune's pokemonStore.js and fight.js
 */

export const TYPE_EMOJI = {
  Grass: '🌿',
  Fire: '🔥',
  Water: '💧',
  Lightning: '⚡',
  Electric: '⚡',
  Psychic: '🔮',
  Fighting: '🥊',
  Darkness: '🌑',
  Dark: '🌑',
  Metal: '⚙️',
  Steel: '⚙️',
  Dragon: '🐉',
  Fairy: '🧚',
  Colorless: '⬜',
  Normal: '⬜',
  Ice: '❄️',
  Ground: '🌍',
  Flying: '🕊️',
  Poison: '☠️',
  Bug: '🐛',
  Rock: '🪨',
  Ghost: '👻',
};

export function typeEmoji(type) {
  return TYPE_EMOJI[type] || '❓';
}

// Type effectiveness chart (from fight.js)
export const TYPE_CHART = {
  Fire: {
    Grass: 1.5, Ice: 1.5, Bug: 1.5, Steel: 1.5,
    Water: 0.5, Fire: 0.5, Rock: 0.5, Dragon: 0.5
  },
  Water: {
    Fire: 1.5, Ground: 1.5, Rock: 1.5,
    Water: 0.5, Grass: 0.5, Dragon: 0.5
  },
  Grass: {
    Water: 1.5, Ground: 1.5, Rock: 1.5,
    Fire: 0.5, Grass: 0.5, Poison: 0.5, Flying: 0.5, Bug: 0.5, Dragon: 0.5, Steel: 0.5
  },
  Electric: {
    Water: 1.5, Flying: 1.5,
    Grass: 0.5, Electric: 0.5, Dragon: 0.5, Ground: 0
  },
  Ice: {
    Grass: 1.5, Ground: 1.5, Flying: 1.5, Dragon: 1.5,
    Steel: 0.5, Fire: 0.5, Water: 0.5, Ice: 0.5
  },
  Fighting: {
    Normal: 1.5, Ice: 1.5, Rock: 1.5, Dark: 1.5, Steel: 1.5,
    Poison: 0.5, Flying: 0.5, Psychic: 0.5, Bug: 0.5, Fairy: 0.5, Ghost: 0
  },
  Poison: {
    Grass: 1.5, Fairy: 1.5,
    Poison: 0.5, Ground: 0.5, Rock: 0.5, Ghost: 0.5, Steel: 0
  },
  Ground: {
    Fire: 1.5, Electric: 1.5, Poison: 1.5, Rock: 1.5, Steel: 1.5,
    Grass: 0.5, Bug: 0.5, Flying: 0
  },
  Flying: {
    Grass: 1.5, Fighting: 1.5, Bug: 1.5,
    Electric: 0.5, Rock: 0.5, Steel: 0.5
  },
  Psychic: {
    Fighting: 1.5, Poison: 1.5,
    Psychic: 0.5, Steel: 0.5, Dark: 0
  },
  Bug: {
    Grass: 1.5, Psychic: 1.5, Dark: 1.5,
    Fire: 0.5, Fighting: 0.5, Poison: 0.5, Flying: 0.5, Ghost: 0.5, Steel: 0.5, Fairy: 0.5
  },
  Rock: {
    Fire: 1.5, Ice: 1.5, Flying: 1.5, Bug: 1.5,
    Fighting: 0.5, Ground: 0.5, Steel: 0.5
  },
  Ghost: {
    Psychic: 1.5, Ghost: 1.5,
    Dark: 0.5, Normal: 0
  },
  Dragon: {
    Dragon: 1.5,
    Steel: 0.5, Fairy: 0
  },
  Dark: {
    Psychic: 1.5, Ghost: 1.5,
    Fighting: 0.5, Dark: 0.5, Fairy: 0.5
  },
  Steel: {
    Ice: 1.5, Rock: 1.5, Fairy: 1.5,
    Steel: 0.5, Fire: 0.5, Water: 0.5, Electric: 0.5
  },
  Fairy: {
    Fighting: 1.5, Dragon: 1.5, Dark: 1.5,
    Poison: 0.5, Steel: 0.5, Fire: 0.5
  },
  Normal: {
    Ghost: 0
  }
};

export function getTypeEffectiveness(attackType, defendTypes) {
  if (!defendTypes || !Array.isArray(defendTypes) || defendTypes.length === 0) return 1;
  let multiplier = 1;
  for (const defendType of defendTypes) {
    const chart = TYPE_CHART[attackType];
    if (chart && chart[defendType] !== undefined) {
      multiplier *= chart[defendType];
    }
  }
  return multiplier;
}

// Spawn system constants
export const SPAWN_INTERVAL = 25;           // Messages between spawns
export const SPAWN_EXPIRY_MS = 2 * 60 * 1000;  // 2 minutes
export const GRACE_PERIOD_MS = 5000;        // 5 seconds anti-snipe
export const POKELOCK_DURATION_MS = 2 * 60 * 1000; // 2 minutes

// Catch mechanics
export const BASE_CATCH_RATE = 0.85;        // 85% base catch chance
export const CATCH_COOLDOWN = 2;            // Max catches per spawn

// Special cards that are tracked globally
export const SPECIAL_CARDS = [
  { name: 'sabrina carpenter', weight: 25 },
  { name: 'ai hoshino', weight: 20 },
  { name: 'ai hoshino ex', weight: 5 }
];

// Rewards
export const CATCH_XP = 10;
export const SUMMON_CATCH_XP = 20;

// Crystal rewards
export const MYTHICAL_CRYSTALS = 160;
export const LEGENDARY_CRYSTALS = 80;

// DocStore document names
export const COLLECTION_NAME = 'pokemon_collections';
export const LISTINGS_NAME = 'pokemon_listings';
export const OBTAINED_CARDS_NAME = 'pokemon_obtained_cards';

// Rarity badges
export const RARITY_BADGES = {
  common: '⬜ Common',
  uncommon: '🟢 Uncommon',
  rare: '🔵 Rare',
  'super rare': '🟣 Super Rare',
  ultra: '🟠 Ultra Rare',
  legendary: '👑 LEGENDARY',
  mythical: '✨ MYTHICAL',
  'easter egg': '🚨 EASTER EGG',
  'platinum record': '💿 PLATINUM RECORD',
  'perfect idol': '🌟 PERFECT IDOL',
  'legendary idol ex': '🏆 LEGENDARY IDOL EX'
};

// Level badge thresholds
export function getLevelBadge(level) {
  if (level >= 91) return '🔥';
  if (level >= 81) return '⭐';
  if (level >= 71) return '🟢';
  if (level >= 61) return '🔵';
  if (level >= 51) return '🟣';
  return '⬜';
}

// Re-export functions from pokemonStore (to avoid circular imports, these are defined in pokemonStore.js)
// Note: These are not defined here - they're defined in pokemonStore.js and re-exported
// from there. constants.js only has pure constants and simple utility functions.