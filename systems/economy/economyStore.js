import docStore from '../database/docStore.js';
import { UserError } from '../../utils/errors.js';
import { findPerson, personKey, samePerson } from '../../utils/targets.js';
import { CLAIMS, levelForXp, MESSAGE_XP, rollMessageXp } from './levels.js';
import { addWalletBonus, awardGame } from '../xp/xpStore.js';

/**
 * All-time XP, levels and coins per person (the same account in every chat).
 * Weekly season XP (tiers, XP ranks) lives in systems/xp/xpStore.js: game XP given
 * here is also offered to the season, which applies its own daily cap.
 * { "<personKey>": { number, lid, name, xp, coins, wins, lastXpAt, claims: { daily, weekly, monthly },
 *   pokeballs, radiantCrystals, prestigeLevel, omegaLevel, customTitle, titleEmoji, inventory } }
 */

const NAME = 'economy';
const MAX_TRANSFER = 1_000_000;
let doc = null;

export const loadEconomy = async () => {
    doc = await docStore.open(NAME, () => ({}));
    return doc;
};

const ensure = () => {
    if (!doc) throw new Error('Economy not loaded.');
    return doc;
};

const blank = (who) => ({
  number: who.number || '',
  lid: who.lid || '',
  name: '',
  xp: 0,
  coins: 0,
  wins: 0,
  lastXpAt: 0,
  claims: {},
  // Pokemon game fields
  pokeballs: 20,
  radiantCrystals: 0,
  prestigeLevel: 0,
  omegaLevel: 0,
  totalPrestigeCount: 0,
  totalOmegaCount: 0,
  userXP: 0,
  customTitle: null,
  titleEmoji: '⚜️',
  lastTitleEntrance: null,
  inventory: [],
  wandBlockSpawns: 0,
  diaperModeSpawns: 0,
  karenExpiry: null,
  lastOmegaDiaperBuy: null,
  cdBypass: false
});

/** The account of a person, or null when they have none yet. */
export const getAccount = (who) => findPerson(doc, who)?.record || null;

/** The account of a person, created when missing. */
export const ensureAccount = (who, name = '') => {
    const accounts = ensure();
    const key = personKey(who);
    if (!key) throw new Error('No person given.');
    let account = findPerson(accounts, who)?.record;
    if (!account) accounts[key] = account = blank(who);
    if (who.number && !account.number) account.number = who.number;
    if (who.lid && !account.lid) account.lid = who.lid;
    if (name) account.name = name;
    docStore.touch(NAME);
    return account;
};

/** Adds XP. Returns { xp, level, levelUp } (levelUp = the new level, or 0). */
export const addXp = (who, amount, { name = '', season = true } = {}) => {
    if (season && amount > 0) awardGame(who, amount, { name });
    const account = ensureAccount(who, name);
    const before = levelForXp(account.xp);
    account.xp = Math.max(0, account.xp + Math.round(amount));
    const level = levelForXp(account.xp);
    docStore.touch(NAME);
    return { xp: account.xp, level, levelUp: level > before ? level : 0 };
};

export const addCoins = (who, amount) => {
    const account = ensureAccount(who);
    account.coins = Math.max(0, account.coins + Math.round(amount));
    docStore.touch(NAME);
    return account.coins;
};

/** A game win: coins, XP and the win counter. */
export const rewardWin = (who, { coins = 0, xp = 0, name = '' } = {}) => {
    const result = addXp(who, xp, { name });
    addCoins(who, coins);
    getAccount(who).wins += 1;
    docStore.touch(NAME);
    return result;
};

/** XP for chatting, at most once per MESSAGE_XP.cooldownMs. Returns addXp's result or null. */
export const gainMessageXp = (who, { name = '', now = Date.now(), random } = {}) => {
    if (!personKey(who)) return null;
    const account = ensureAccount(who, name);
    if (account.lastXpAt && now - account.lastXpAt < MESSAGE_XP.cooldownMs) return null;
    account.lastXpAt = now;
    return addXp(who, rollMessageXp(random), { season: false }); // season chat XP: plugins/xp.js
};

/**
 * Claims a periodic reward (daily / weekly / monthly).
 * @returns {{ ok: true, reward, coins, levelUp } | { ok: false, remainingMs }}
 */
export const claimReward = (who, type, { name = '', now = Date.now() } = {}) => {
    const reward = CLAIMS[type];
    if (!reward) throw new Error(`Unknown reward "${type}".`);
    const account = ensureAccount(who, name);
    account.claims ||= {};
    const last = account.claims[type] || 0;
    if (last && now - last < reward.every) return { ok: false, remainingMs: last + reward.every - now };
    account.claims[type] = now;
    account.coins += reward.coins;
    const { levelUp } = addXp(who, reward.xp, { season: false });
    addWalletBonus(who, reward.xp, { now, note: `${type} reward` }); // spendable, not "earned
    docStore.touch(NAME);
    return { ok: true, reward, coins: account.coins, levelUp };
};

/** Moves coins between two people. Throws a UserError with the reason when not possible. */
export const transferCoins = (from, to, amount) => {
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_TRANSFER) throw new UserError(`Amount must be a whole number from 1 to ${MAX_TRANSFER}.`);
    if (samePerson(ensureAccount(from), to)) throw new UserError('You cannot give coins to yourself.');
    const sender = ensureAccount(from);
    if (sender.coins < amount) throw new UserError(`Not enough coins (you have ${sender.coins}).`);
    const receiver = ensureAccount(to);
    sender.coins -= amount;
    receiver.coins += amount;
    docStore.touch(NAME);
    return { from: sender.coins, to: receiver.coins };
};

/** Top accounts by "xp", "coins" or "wins". */
export const leaderboard = (by = 'xp', limit = 10) =>
    Object.values(doc || {})
        .filter((a) => a[by] > 0)
        .sort((a, b) => b[by] - a[by])
        .slice(0, limit);

/** 1-based position of a person by XP (0 when unranked). */
export const positionOf = (who) => {
    const all = leaderboard('xp', Infinity);
    return all.findIndex((a) => samePerson(a, who)) + 1;
};

// ===== Pokemon Game Economy Extensions =====

const TAX_RATE = 0.18;
const CRYSTAL_TO_COINS_RATE = 25;
const COINS_TO_CRYSTAL_RATE = 30;
const ITEM_EXCHANGE_PENALTY = 0.10;

const MARKET_ITEMS = {};
const OMEGA_MARKET_ITEMS = {};

// Load market items from data files
async function loadMarketItems() {
  if (Object.keys(MARKET_ITEMS).length > 0) return;

  try {
    const { default: itemsList } = await import('../../data/pokemon_items.json');
    for (const item of itemsList) {
      MARKET_ITEMS[item.id] = {
        displayName: item.displayName,
        emoji: item.emoji,
        description: item.description,
        price: item.price,
        quantity: item.quantity,
        category: item.category,
        aliases: item.aliases || [],
        guide: item.guide || ''
      };
    }
  } catch (e) {
    console.warn('[Economy] Failed to load pokemon_items.json:', e.message);
  }

  try {
    const { default: omegaItemsList } = await import('../../data/pokemon_omega_items.json');
    for (const item of omegaItemsList) {
      OMEGA_MARKET_ITEMS[item.id] = {
        id: item.id,
        displayName: item.displayName,
        emoji: item.emoji,
        description: item.description,
        price: item.price,
        quantity: item.quantity,
        category: item.category,
        aliases: item.aliases || [],
        guide: item.guide || '',
        requiresPrestige: item.requiresPrestige || 0,
        dailyLimit: item.dailyLimit || 0
      };
    }
  } catch (e) {
    console.warn('[Economy] Failed to load pokemon_omega_items.json:', e.message);
  }
}

function getItemDetails(nameOrAlias) {
  if (!nameOrAlias) return null;
  const cleaned = nameOrAlias.toLowerCase().trim();
  if (MARKET_ITEMS[cleaned]) {
    return { id: cleaned, ...MARKET_ITEMS[cleaned] };
  }
  for (const [id, details] of Object.entries(MARKET_ITEMS)) {
    if (details.aliases.some(a => a.toLowerCase() === cleaned)) {
      return { id, ...details };
    }
  }
  for (const [id, details] of Object.entries(MARKET_ITEMS)) {
    if (details.displayName.toLowerCase() === cleaned) {
      return { id, ...details };
    }
  }
  return getOmegaItemDetails(nameOrAlias);
}

function getOmegaItemDetails(nameOrAlias) {
  if (!nameOrAlias) return null;
  const cleaned = nameOrAlias.toLowerCase().trim();
  if (OMEGA_MARKET_ITEMS[cleaned]) {
    return { id: cleaned, ...OMEGA_MARKET_ITEMS[cleaned] };
  }
  for (const [id, details] of Object.entries(OMEGA_MARKET_ITEMS)) {
    if (details.aliases.some(a => a.toLowerCase() === cleaned)) {
      return { id, ...details };
    }
  }
  for (const [id, details] of Object.entries(OMEGA_MARKET_ITEMS)) {
    if (details.displayName.toLowerCase() === cleaned) {
      return { id, ...details };
    }
  }
  return null;
}

async function getWallet(userKey) {
  const accounts = ensure();
  let account = findPerson(accounts, { key: userKey })?.record;
  if (!account) {
    accounts[userKey] = account = blank({ key: userKey });
  }
  return account;
}

export async function addPokeballs(userKey, amount) {
  const wallet = await getWallet(userKey);
  wallet.pokeballs = (wallet.pokeballs || 0) + amount;
  docStore.touch(NAME);
  return wallet.pokeballs;
}

export async function consumePokeball(userKey) {
  const wallet = await getWallet(userKey);
  if ((wallet.pokeballs || 0) <= 0) return { success: false, remaining: 0 };
  wallet.pokeballs -= 1;
  docStore.touch(NAME);
  return { success: true, remaining: wallet.pokeballs };
}

export async function addRadiantCrystals(userKey, amount) {
  const wallet = await getWallet(userKey);
  wallet.radiantCrystals = (wallet.radiantCrystals || 0) + amount;
  docStore.touch(NAME);
  return wallet.radiantCrystals;
}

export async function deductRadiantCrystals(userKey, amount) {
  const wallet = await getWallet(userKey);
  const crystals = wallet.radiantCrystals || 0;
  if (crystals < amount) return { success: false, balance: crystals };
  wallet.radiantCrystals -= amount;
  docStore.touch(NAME);
  return { success: true, balance: wallet.radiantCrystals };
}

export async function getRadiantCrystals(userKey) {
  const wallet = await getWallet(userKey);
  return wallet.radiantCrystals || 0;
}

export async function addInventoryItem(userKey, itemName, quantity = 1) {
  await loadMarketItems();
  const wallet = await getWallet(userKey);
  const itemDetails = getItemDetails(itemName);
  const displayName = itemDetails?.displayName || itemName;

  const existing = wallet.inventory.find(i => i.itemName.toLowerCase() === displayName.toLowerCase());
  if (existing) {
    existing.quantity += quantity;
  } else {
    wallet.inventory.push({ itemName: displayName, quantity });
  }
  docStore.touch(NAME);
  return wallet.inventory;
}

export async function removeInventoryItem(userKey, itemName, quantity = 1) {
  const wallet = await getWallet(userKey);
  const existing = wallet.inventory.find(i => i.itemName.toLowerCase() === itemName.toLowerCase());
  if (!existing || existing.quantity < quantity) return false;
  existing.quantity -= quantity;
  if (existing.quantity <= 0) {
    wallet.inventory = wallet.inventory.filter(i => i.itemName.toLowerCase() !== itemName.toLowerCase());
  }
  docStore.touch(NAME);
  return true;
}

export async function getInventory(userKey) {
  const wallet = await getWallet(userKey);
  return {
    pokecoins: wallet.coins,
    pokeballs: wallet.pokeballs || 0,
    radiantCrystals: wallet.radiantCrystals || 0,
    items: wallet.inventory || []
  };
}

export async function buyItem(userKey, itemKey, qty = 1) {
  await loadMarketItems();
  const item = MARKET_ITEMS[itemKey] || OMEGA_MARKET_ITEMS[itemKey];
  if (!item) return { success: false, reason: 'not_found' };
  if (qty < 1) qty = 1;

  const wallet = await getWallet(userKey);
  let basePrice = item.price * qty;
  if (wallet.customTitle) basePrice = Math.floor(basePrice * 0.85);

  const totalQty = item.quantity * qty;
  const taxAmount = Math.ceil(basePrice * TAX_RATE);
  const buyerPays = basePrice + taxAmount;

  const { FATHER } = await import('../../config/config.js');
  const fatherKey = FATHER[0];

  if (wallet.coins < buyerPays) {
    return { success: false, reason: 'insufficient_coins', needed: buyerPays, have: wallet.coins };
  }

  wallet.coins -= buyerPays;
  if (userKey !== fatherKey) {
    const fatherWallet = await getWallet(fatherKey);
    fatherWallet.coins += basePrice;
    docStore.touch(NAME);
  }

  if (itemKey === 'pokeball') {
    wallet.pokeballs = (wallet.pokeballs || 0) + totalQty;
  } else {
    const existing = wallet.inventory.find(i => i.itemName === item.displayName);
    if (existing) existing.quantity += totalQty;
    else wallet.inventory.push({ itemName: item.displayName, quantity: totalQty });
  }

  docStore.touch(NAME);
  return {
    success: true,
    item: item.displayName,
    quantity: totalQty,
    basePrice,
    taxAmount,
    spent: buyerPays,
    newBalance: wallet.coins
  };
}

export async function useLevelOrb(userKey, pokemonName) {
  // This will be implemented in pokemonStore with the actual Pokemon entry
  // For now, just consume the item
  const wallet = await getWallet(userKey);
  const orbItem = wallet.inventory.find(i => i.itemName === 'Level Orb');
  if (!orbItem || orbItem.quantity <= 0) {
    return { success: false, reason: 'no_orbs' };
  }
  // Actual level up logic is in pokemonStore
  return { success: true, consume: true };
}

export function getMarketCatalog() {
  return MARKET_ITEMS;
}

export function getOmegaMarketCatalog() {
  return OMEGA_MARKET_ITEMS;
}

const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const DAILY_COINS = 800;
const DAILY_BALLS = 10;

export async function claimDaily(userKey) {
  const wallet = await getWallet(userKey);
  const now = Date.now();
  if (wallet.lastDaily) {
    const elapsed = now - wallet.lastDaily;
    if (elapsed < DAILY_COOLDOWN_MS) {
      const remaining = DAILY_COOLDOWN_MS - elapsed;
      const hours = Math.floor(remaining / (60 * 60 * 1000));
      const minutes = Math.floor(remaining % (60 * 60 * 1000) / (60 * 1000));
      return { success: false, reason: 'cooldown', hours, minutes };
    }
  }
  wallet.coins += DAILY_COINS;
  wallet.pokeballs = (wallet.pokeballs || 0) + DAILY_BALLS;
  wallet.lastDaily = now;
  docStore.touch(NAME);
  return { success: true, coinsAwarded: DAILY_COINS, ballsAwarded: DAILY_BALLS, totalCoins: wallet.coins, totalBalls: wallet.pokeballs };
}

const WEEKLY_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const WEEKLY_COINS = 10000;
const WEEKLY_BALLS = 50;
const WEEKLY_ORBS = 3;

export async function claimWeekly(userKey) {
  const wallet = await getWallet(userKey);
  const now = Date.now();
  if (wallet.lastWeekly) {
    const elapsed = now - wallet.lastWeekly;
    if (elapsed < WEEKLY_COOLDOWN_MS) {
      const remaining = WEEKLY_COOLDOWN_MS - elapsed;
      const days = Math.floor(remaining / (24 * 60 * 60 * 1000));
      const hours = Math.floor(remaining % (24 * 60 * 60 * 1000) / (60 * 60 * 1000));
      const minutes = Math.floor(remaining % (60 * 60 * 1000) / (60 * 1000));
      return { success: false, reason: 'cooldown', days, hours, minutes };
    }
  }
  wallet.coins += WEEKLY_COINS;
  wallet.pokeballs = (wallet.pokeballs || 0) + WEEKLY_BALLS;
  const existing = wallet.inventory.find(i => i.itemName === 'Level Orb');
  if (existing) existing.quantity += WEEKLY_ORBS;
  else wallet.inventory.push({ itemName: 'Level Orb', quantity: WEEKLY_ORBS });
  wallet.lastWeekly = now;
  docStore.touch(NAME);
  return { success: true, coinsAwarded: WEEKLY_COINS, ballsAwarded: WEEKLY_BALLS, orbsAwarded: WEEKLY_ORBS, totalCoins: wallet.coins, totalBalls: wallet.pokeballs };
}

const MONTHLY_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
const MONTHLY_COINS = 100000;
const MONTHLY_BALLS = 100;
const MONTHLY_ORBS = 15;
const MONTHLY_RAID_PASS = 15;
const MONTHLY_COMPASS = 30;

export async function claimMonthly(userKey) {
  const wallet = await getWallet(userKey);
  const now = Date.now();
  if (wallet.lastMonthly) {
    const elapsed = now - wallet.lastMonthly;
    if (elapsed < MONTHLY_COOLDOWN_MS) {
      const remaining = MONTHLY_COOLDOWN_MS - elapsed;
      const days = Math.floor(remaining / (24 * 60 * 60 * 1000));
      const hours = Math.floor(remaining % (24 * 60 * 60 * 1000) / (60 * 60 * 1000));
      const minutes = Math.floor(remaining % (60 * 60 * 1000) / (60 * 1000));
      return { success: false, reason: 'cooldown', days, hours, minutes };
    }
  }
  wallet.coins += MONTHLY_COINS;
  wallet.pokeballs = (wallet.pokeballs || 0) + MONTHLY_BALLS;
  const addItem = (itemName, qty) => {
    const existing = wallet.inventory.find(i => i.itemName === itemName);
    if (existing) existing.quantity += qty;
    else wallet.inventory.push({ itemName, quantity: qty });
  };
  addItem('Level Orb', MONTHLY_ORBS);
  addItem('Raid Pass', MONTHLY_RAID_PASS);
  addItem('Wishing Compass', MONTHLY_COMPASS);
  wallet.lastMonthly = now;
  docStore.touch(NAME);
  return { success: true, coinsAwarded: MONTHLY_COINS, ballsAwarded: MONTHLY_BALLS, orbsAwarded: MONTHLY_ORBS, raidPassAwarded: MONTHLY_RAID_PASS, compassAwarded: MONTHLY_COMPASS, totalCoins: wallet.coins, totalBalls: wallet.pokeballs };
}

const SUMMON_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export async function checkSummonCooldown(userKey) {
  const wallet = await getWallet(userKey);
  if (wallet.cdBypass) return { allowed: true };
  const now = Date.now();
  if (wallet.lastSummon) {
    const elapsed = now - wallet.lastSummon;
    if (elapsed < SUMMON_COOLDOWN_MS) {
      const remaining = SUMMON_COOLDOWN_MS - elapsed;
      const hours = Math.floor(remaining / (60 * 60 * 1000));
      const minutes = Math.floor(remaining % (60 * 60 * 1000) / (60 * 1000));
      return { allowed: false, hours, minutes };
    }
  }
  return { allowed: true };
}

export async function recordSummonUsage(userKey) {
  const wallet = await getWallet(userKey);
  wallet.lastSummon = Date.now();
  docStore.touch(NAME);
}

export async function setCooldownBypass(userKey, state) {
  const wallet = await getWallet(userKey);
  wallet.cdBypass = state;
  docStore.touch(NAME);
  return wallet.cdBypass;
}

export async function hasCooldownBypass(userKey) {
  const wallet = await getWallet(userKey);
  return !!(wallet.cdBypass || (wallet.karenExpiry && new Date(wallet.karenExpiry) > new Date()));
}

export { getItemDetails, getOmegaItemDetails };

export function getLevelCap(walletOrValues) {
  const prestige = walletOrValues.prestigeLevel || 0;
  const omega = walletOrValues.omegaLevel || 0;
  const masterBonus = walletOrValues.customTitle ? 100 : 0;
  return 100 + prestige * 100 + omega * 1000 + masterBonus;
}

export function getPrestigeMultiplier(prestigeLevel) {
  if (!prestigeLevel || prestigeLevel <= 0) return 1;
  return prestigeLevel * 5;
}

export function applyPrestigeToStats(baseStats, prestigeLevel) {
  if (!baseStats) return null;
  const mult = getPrestigeMultiplier(prestigeLevel);
  if (mult <= 1) return { ...baseStats };
  const boosted = {};
  for (const key in baseStats) {
    boosted[key] = Math.floor(baseStats[key] * mult);
  }
  return boosted;
}

export function applyPrestigeToAttacks(attacks, prestigeLevel) {
  if (!attacks || !Array.isArray(attacks)) return attacks;
  const mult = getPrestigeMultiplier(prestigeLevel);
  if (mult <= 1) return attacks;
  return attacks.map(atk => {
    if (atk && typeof atk.power === 'number' && atk.power > 0) {
      return { ...atk, power: Math.floor(atk.power * mult) };
    }
    return atk;
  });
}

export function getEffectivePrestige(ownerPrestigeLevel, pokemonPrestigeStamp) {
  const ownerPrestige = ownerPrestigeLevel || 0;
  const stamp = pokemonPrestigeStamp || 0;
  return Math.max(ownerPrestige, stamp);
}

export function getPrestigeRequirements(currentPrestige) {
  return {
    minDex: 100 + currentPrestige * 100,
    minLeveledPokemon: 20,
    minPokemonLevel: 100 + currentPrestige * 100,
    minCoins: 300000 + currentPrestige * 100000
  };
}

// These need access to PokemonEntry collection - will be implemented in pokemonStore
export async function checkPrestigeEligibility(userKey) {
  const wallet = await getWallet(userKey);
  const reqs = getPrestigeRequirements(wallet.prestigeLevel);
  // Note: actual Pokemon count check requires pokemonStore
  return { eligible: false, reason: 'not_implemented', requirements: reqs };
}

export async function performPrestige(userKey) {
  // Implemented in pokemonStore with full logic
  return { success: false, reason: 'not_implemented' };
}

export function getOmegaRequirements(currentOmega) {
  return {
    minPrestige: 10 + currentOmega,
    minCoins: 7500000,
    minLeveledPokemon: 50,
    minPokemonLevel: 1100 + currentOmega * 1100,
    minTotalPokemon: 1200
  };
}

export async function checkOmegaEligibility(userKey) {
  // Implemented in pokemonStore
  return { eligible: false, reason: 'not_implemented' };
}

export async function performOmega(userKey) {
  // Implemented in pokemonStore
  return { success: false, reason: 'not_implemented' };
}

export function calculateUserLevel(xp) {
  if (!xp || xp <= 0) return 1;
  const L = Math.floor((-1 + Math.sqrt(1 + 4 * (2 + xp / 25))) / 2);
  return Math.max(1, L);
}

export function xpForLevel(level) {
  return 100 + (level - 1) * 50;
}

export function totalXPForLevel(level) {
  if (level <= 1) return 0;
  return 25 * (level - 1) * (level + 2);
}

export async function addUserXP(userKey, amount) {
  const wallet = await getWallet(userKey);
  wallet.userXP = (wallet.userXP || 0) + amount;
  docStore.touch(NAME);
  return wallet.userXP;
}

export async function getUserProfile(userKey) {
  const wallet = await getWallet(userKey);
  // Pokemon stats need pokemonStore
  return {
    pokecoins: wallet.coins,
    pokeballs: wallet.pokeballs || 0,
    radiantCrystals: wallet.radiantCrystals || 0,
    prestigeLevel: wallet.prestigeLevel || 0,
    omegaLevel: wallet.omegaLevel || 0,
    totalPrestigeCount: wallet.totalPrestigeCount || 0,
    totalOmegaCount: wallet.totalOmegaCount || 0,
    userLevel: calculateUserLevel(wallet.userXP || 0),
    userXP: wallet.userXP || 0,
    levelCap: getLevelCap(wallet),
    inventory: wallet.inventory || [],
    customTitle: wallet.customTitle,
    titleEmoji: wallet.titleEmoji || '⚜️',
    createdAt: wallet.createdAt
  };
}

export function getRankBadge(level, levelCap = 100) {
  if (!levelCap || levelCap < 100) levelCap = 100;
  const ratio = level / levelCap;
  if (ratio > 0.90) return '🔥 S-Rank';
  if (ratio > 0.80) return '⭐ A-Rank';
  if (ratio > 0.70) return '🟢 B-Rank';
  if (ratio > 0.60) return '🔵 C-Rank';
  if (ratio > 0.50) return '🟣 D-Rank';
  return '⬜ F-Rank';
}

export { MARKET_ITEMS, TAX_RATE, OMEGA_MARKET_ITEMS, CRYSTAL_TO_COINS_RATE, COINS_TO_CRYSTAL_RATE, ITEM_EXCHANGE_PENALTY };
