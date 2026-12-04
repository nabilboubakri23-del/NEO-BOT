// ============================================
// FIXED FUNCTIONS FOR pokemonStore.js
// ============================================

// 1. إضافة marketplaceLocks في أعلى الملف (بعد السطور الأخرى من المتغيرات)
const marketplaceLocks = new Map();  // userKey -> Promise (mutex lock)

// ============================================
// 2. FIXED: spawnPokemon()
// ============================================
export function spawnPokemon(groupId, isMaster = false) {
  if (!pokemonListCache) {
    console.warn('[Pokemon] Attempted spawn before data loaded');
    return null;
  }

  let pkmn = null;

  if (Math.random() < 0.25) {
    const obtainedCards = getObtainedCardsSync();
    const availableSpecials = SPECIAL_CARDS.filter(c => !obtainedCards.includes(c.name));
    if (availableSpecials.length > 0) {
      const totalWeight = availableSpecials.reduce((sum, card) => sum + card.weight, 0);
      let rand = Math.random() * totalWeight;
      for (const card of availableSpecials) {
        if (rand < card.weight) {
          pkmn = pokemonListCache.find(p => p.name.toLowerCase() === card.name);
          break;
        }
        rand -= card.weight;
      }
    }
  }

  if (!pkmn) {
    let spawnableList = pokemonListCache.filter(p => p.isSpawnable !== false);
    if (isMaster && Math.random() < 0.05) {
      const rareList = spawnableList.filter(p => p.isLegendary || p.isMythical);
      if (rareList.length > 0) spawnableList = rareList;
    }
    pkmn = spawnableList[Math.floor(Math.random() * spawnableList.length)];
  }

  if (!pkmn) return null;

  const level = calculateSpawnLevel(pkmn);
  const now = Date.now();
  const spawn = {
    name: pkmn.name,
    level,
    cardImage: pkmn.cardImage,
    spriteUrl: pkmn.spriteUrl,
    types: pkmn.types,
    hp: pkmn.hp,
    description: pkmn.description,
    attacks: pkmn.attacks,
    abilities: pkmn.abilities,
    dexId: pkmn.id,
    baseStats: pkmn.baseStats || null,
    weight: pkmn.weight || null,
    height: pkmn.height || null,
    genus: pkmn.genus || null,
    captureRate: pkmn.captureRate || null,
    isLegendary: pkmn.isLegendary || false,
    isMythical: pkmn.isMythical || false,
    rarity: pkmn.rarity || null,
    // FIXED: Three separate timing fields instead of spawnedAt hack
    createdAt: now,
    announcedAt: null,
    expiresAt: now + SPAWN_EXPIRY_MS
  };

  activeSpawns.set(groupId, spawn);

  // FIXED: Use expiresAt for expiry check
  setTimeout(() => {
    const current = activeSpawns.get(groupId);
    if (current && current.expiresAt === spawn.expiresAt) {
      activeSpawns.delete(groupId);
      console.log(`[Pokemon] Spawn expired in ${groupId}: ${spawn.name}`);
    }
  }, SPAWN_EXPIRY_MS);

  return spawn;
}

// ============================================
// 3. FIXED: forceSpawnPokemon()
// ============================================
export async function forceSpawnPokemon(groupId, pokemonName) {
  await loadPokemonData();
  if (!pokemonListCache) return null;

  const pkmn = pokemonListCache.find(p => p.name.toLowerCase() === pokemonName.toLowerCase());
  if (!pkmn) return null;

  const level = calculateSpawnLevel(pkmn);
  const now = Date.now();
  const spawn = {
    name: pkmn.name,
    level,
    cardImage: pkmn.cardImage,
    spriteUrl: pkmn.spriteUrl,
    types: pkmn.types,
    hp: pkmn.hp,
    description: pkmn.description,
    attacks: pkmn.attacks,
    abilities: pkmn.abilities,
    dexId: pkmn.id,
    baseStats: pkmn.baseStats || null,
    weight: pkmn.weight || null,
    height: pkmn.height || null,
    genus: pkmn.genus || null,
    captureRate: pkmn.captureRate || null,
    isLegendary: pkmn.isLegendary || false,
    isMythical: pkmn.isMythical || false,
    rarity: pkmn.rarity || null,
    // FIXED: Three separate timing fields
    createdAt: now,
    announcedAt: null,
    expiresAt: now + SPAWN_EXPIRY_MS
  };

  activeSpawns.set(groupId, spawn);

  setTimeout(() => {
    const current = activeSpawns.get(groupId);
    if (current && current.expiresAt === spawn.expiresAt) {
      activeSpawns.delete(groupId);
      console.log(`[Pokemon] Force spawn expired in ${groupId}: ${spawn.name}`);
    }
  }, SPAWN_EXPIRY_MS);

  return spawn;
}

// ============================================
// 4. FIXED: markSpawnSent()
// ============================================
export function markSpawnSent(groupId) {
  const spawn = activeSpawns.get(groupId);
  if (spawn) {
    // FIXED: Set announcedAt instead of modifying spawnedAt
    spawn.announcedAt = Date.now();
  }
}

// ============================================
// 5. FIXED: getActiveSpawn()
// ============================================
export function getActiveSpawn(groupId) {
  const spawn = activeSpawns.get(groupId);
  if (!spawn) return null;
  // FIXED: Check expiresAt instead of calculating from spawnedAt
  if (Date.now() > spawn.expiresAt) {
    activeSpawns.delete(groupId);
    return null;
  }
  return spawn;
}

// ============================================
// 6. FIXED: attemptCatch() - grace period check
// ============================================
// في دالة attemptCatch، استبدل:
//   const elapsed = Date.now() - spawn.spawnedAt;
// بـ:
//   const elapsed = spawn.announcedAt ? Date.now() - spawn.announcedAt : 0;
//   // If not yet announced, no grace period has started
//   if (!spawn.announcedAt) {
//     // Spawn not announced yet - allow catch (shouldn't happen normally)
//   }

// ============================================
// 7. FIXED: buyPokemon() with mutex lock and atomic operations
// ============================================
export async function buyPokemon(buyerKey, sellerKey, pokemonName) {
  await loadPokemonData();
  if (buyerKey === sellerKey) return { success: false, reason: 'cannot_buy_own' };

  // FIXED: Acquire lock to prevent concurrent purchases
  const lockKey = `${sellerKey}:${pokemonName.toLowerCase()}`;
  if (marketplaceLocks.has(lockKey)) {
    return { success: false, reason: 'concurrent_purchase' };
  }

  let releaseLock;
  const lockPromise = new Promise((resolve) => {
    releaseLock = resolve;
  });
  marketplaceLocks.set(lockKey, lockPromise);

  try {
    const listings = await getListingsDoc();
    const listingEntry = Object.entries(listings).find(([, L]) =>
      L.sellerKey === sellerKey && L.pokemonName.toLowerCase() === pokemonName.toLowerCase()
    );
    if (!listingEntry) return { success: false, reason: 'not_listed' };

    const [listingId, listing] = listingEntry;

    // FIXED: Verify seller actually has the Pokemon BEFORE any money transfer
    const collection = await getCollectionDoc();
    const sellerData = collection[sellerKey];
    if (!sellerData?.entries) {
      return { success: false, reason: 'seller_no_collection' };
    }

    const entryIdx = sellerData.entries.findIndex(
      (e) => e.name.toLowerCase() === listing.pokemonName.toLowerCase() && e.userId === 'marketplace_listed'
    );
    if (entryIdx < 0) {
      // Listing exists but Pokemon doesn't - clean up stale listing
      delete listings[listingId];
      docStore.touch(LISTINGS_NAME);
      return { success: false, reason: 'listing_stale' };
    }

    const tax = Math.ceil(listing.price * 0.18);
    const total = listing.price + tax;

    const buyerWallet = await ensureAccount({ number: buyerKey, lid: buyerKey });
    if ((buyerWallet.coins || 0) < total) {
      return { success: false, reason: 'insufficient_coins', have: buyerWallet.coins || 0, needed: total };
    }

    // FIXED: Atomic transfer - all operations happen after validation
    // 1. Transfer coins
    buyerWallet.coins -= total;
    const sellerWallet = await ensureAccount({ number: sellerKey, lid: sellerKey });
    sellerWallet.coins = (sellerWallet.coins || 0) + listing.price;
    docStore.touch('economy');

    // 2. Transfer Pokemon
    const [entry] = sellerData.entries.splice(entryIdx, 1);
    entry.userId = undefined;
    if (!collection[buyerKey]) collection[buyerKey] = { entries: [] };
    collection[buyerKey].entries.push(entry);

    // 3. Remove listing
    delete listings[listingId];

    docStore.touch(COLLECTION_NAME);
    docStore.touch(LISTINGS_NAME);

    return {
      success: true,
      pokemonName: listing.pokemonName,
      level: listing.level,
      paid: total
    };
  } finally {
    // FIXED: Always release the lock
    marketplaceLocks.delete(lockKey);
    releaseLock();
  }
}

// ============================================
// 8. Also add sellPokemon lock for consistency
// ============================================
export async function sellPokemon(sellerKey, cost, pokemonName) {
  await loadPokemonData();

  if (isNaN(cost) || cost <= 0) {
    return { success: false, reason: 'invalid_price' };
  }

  // Lock to prevent concurrent sells of same Pokemon
  const lockKey = `sell:${sellerKey}:${pokemonName.toLowerCase()}`;
  if (marketplaceLocks.has(lockKey)) {
    return { success: false, reason: 'concurrent_operation' };
  }

  let releaseLock;
  const lockPromise = new Promise((resolve) => {
    releaseLock = resolve;
  });
  marketplaceLocks.set(lockKey, lockPromise);

  try {
    const collection = await getCollectionDoc();
    const sellerData = collection[sellerKey];
    if (!sellerData || !sellerData.entries) {
      return { success: false, reason: 'not_owned' };
    }

    const entryIndex = sellerData.entries.findIndex(e =>
      e.name.toLowerCase() === pokemonName.toLowerCase() && e.userId !== 'marketplace_listed'
    );
    if (entryIndex === -1) {
      return { success: false, reason: 'not_owned' };
    }

    const entry = sellerData.entries[entryIndex];
    const listings = await getListingsDoc();
    const listingId = `listing_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    listings[listingId] = {
      sellerKey,
      pokemonName: entry.name,
      level: entry.level,
      price: cost,
      entryIndex,
      createdAt: new Date().toISOString()
    };

    entry.userId = 'marketplace_listed';
    docStore.touch(COLLECTION_NAME);
    docStore.touch(LISTINGS_NAME);

    return {
      success: true,
      pokemonName: entry.name,
      level: entry.level,
      price: cost,
      listingId
    };
  } finally {
    marketplaceLocks.delete(lockKey);
    releaseLock();
  }
}
