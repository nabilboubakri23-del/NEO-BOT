# Pokemon Game Migration Plan: Kitsune → NEO-BOT

## Executive Summary
Migrate the 41-file Pokemon game from Kitsune bot to NEO-BOT by adapting the data layer (Mongoose → docStore), command structure (CommonJS → ESM), and integrating with NEO-BOT's permission/economy systems.

---

## Architecture Comparison

| Aspect | Kitsune (Source) | NEO-BOT (Target) |
|--------|------------------|------------------|
| **Database** | MongoDB + Mongoose models | docStore (JSON files or MongoDB) |
| **Module System** | CommonJS (`require`) | ESM (`import`/`export`) |
| **Pokemon Storage** | `PokemonEntry` collection per catch | Single docStore document with arrays |
| **Economy** | PlayerWallet model (coins, balls, crystals, prestige) | economyStore (XP, coins, levels, claims) |
| **Commands** | `module.exports = { name, execute }` | `export default { name, execute }` |
| **Spawn System** | In-memory `activeSpawns` per group | Needs adaptation to docStore or in-memory |
| **Battle System** | In-memory `activeBattles` + battleStore | Needs adaptation |
| **WhatsApp Lib** | Baileys (wrapped for wwebjs compat) | Baileys (native) |

---

## Migration Phases

### Phase 1: Data Layer Foundation (Week 1)
**Goal:** Create NEO-BOT compatible data structures for Pokemon game data.

#### 1.1 Pokemon Static Data (`data/pokemon.json`)
- **Action:** Copy `/tmp/kitsune-repo/data/pokemon.json` → `/opt/render/work/NEO-BOT/data/pokemon.json`
- **Note:** 19MB file with 1000+ Pokemon. Keep as-is; load via dynamic import.
- **Optimization:** Create a lightweight index file for fast name→data lookups.

#### 1.2 User Pokemon Collection (replaces `PokemonEntry` model)
```javascript
// systems/pokemon/pokemonStore.js
// DocStore document: "pokemon_collections"
// Structure: { [userKey]: { entries: [{ name, level, dexId, caughtAt, prestigeStamp }] } }
```

#### 1.3 Marketplace Listings (replaces `PokemonListing` model)
```javascript
// DocStore document: "pokemon_listings"
// Structure: { [listingId]: { sellerId, pokemonEntryId, pokemonName, level, price, createdAt } }
```

#### 1.4 Active Spawns & Battles (in-memory, not persisted)
```javascript
// systems/pokemon/spawnManager.js - in-memory Map<groupId, spawnData>
// systems/pokemon/battleManager.js - in-memory Map<groupId, battleData>
```

### Phase 2: Core Systems (Week 1-2)
**Goal:** Port the core logic from `pokemonStore.js`, `economyStore.js`, `battleStore.js`.

#### 2.1 Pokemon Store (`systems/pokemon/pokemonStore.js`)
Port these functions with docStore:
- `getUserPokedex(userKey)` → returns aggregated collection
- `getPokemonDetails(userKey, name)` → returns formatted details with prestige
- `getUserStats(userKey)` → total/unique counts
- `attemptCatch(groupId, userKey, guessedName)` → spawn validation + catch logic
- `spawnPokemon(groupId)` / `forceSpawnPokemon()` → spawn logic
- `giftPokemon(from, to, name)` → transfer ownership
- `sellPokemon()` / `buyPokemon()` → marketplace
- `getTrainerLeaderboard()` → rankings
- `calculateSpawnLevel()` / `calculateCoinReward()` → math utilities
- `pokemonMetaMap` / `nameToIdMap` / `getDexId()` → static lookups

#### 2.2 Economy Integration (`systems/pokemon/economyBridge.js`)
**Bridge Kitsune economy → NEO-BOT economy:**
- `PokéCoins` ↔ `coins` (1:1)
- `PokéBalls` → new inventory item "pokeball"
- `Radiant Crystals` → new inventory item "radiant_crystal"
- `Prestige/Omega` → map to NEO-BOT XP/level system or keep as separate fields
- `Level Orbs`, `Wishing Compass`, etc. → inventory items

#### 2.3 Battle System (`systems/pokemon/battleManager.js`)
Port from `battleStore.js` + fight.js logic:
- `createBattle(groupId, fighter1, fighter2)` 
- Turn management with `-attack` / `-defence` inputs
- Type effectiveness chart (TYPE_CHART)
- Move cooldowns, defence cooldowns
- Wager battles (card ownership transfer)

### Phase 3: Commands (Week 2-3)
**Goal:** Convert 41 command files to NEO-BOT ESM format.

#### Command Mapping Strategy
| Kitsune Command | NEO-BOT Command | Category | Notes |
|-----------------|-----------------|----------|-------|
| `pokemon.js` (list/details/sell/buy) | `pokemon.js` | pokemon | Main entry point |
| `spawn.js` | `spawn.js` (admin) | pokemon | Force spawn |
| `catch.js` (implied in connect.js?) | `catch.js` | pokemon | Catch spawned Pokemon |
| `fight.js` | `fight.js` | pokemon | Battle system |
| `pokedex.js` | `pokedex.js` | pokemon | View collection |
| `inventory.js` | `inventory.js` | pokemon | View items |
| `pokemart.js` / `omegamart.js` | `shop.js` | pokemon | Buy items |
| `exchange.js` | `exchange.js` | pokemon | Sell duplicates |
| `trade.js` / `pokegift.js` | `trade.js` / `gift.js` | pokemon | Player trading |
| `pokeuse.js` | `use.js` | pokemon | Use items on Pokemon |
| `daily.js` / `weekly.js` / `monthly.js` | Use NEO-BOT claims | economy | Replace with claimReward |
| `profile.js` / `balance.js` / `baltop.js` | `profile.js` / `bal.js` / `baltop.js` | economy | Use NEO-BOT leaderboard |
| `prestige.js` / `omega.js` | `prestige.js` / `omega.js` | pokemon | Keep prestige system |
| `raid.js` / `wish.js` / `gacha.js` | `raid.js` / `wish.js` / `gacha.js` | pokemon | Special features |
| `connect.js` | `link.js` | system | Cross-platform linking |

#### Command Structure Template (NEO-BOT)
```javascript
// commands/pokemon/catch.js
import { getUserId } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'catch',
  aliases: ['c'],
  category: 'pokemon',
  description: 'Catch a spawned Pokémon. Usage: .catch <name>',
  minArgs: 1,
  scope: 'group',
  async execute(sock, message, args, ctx) {
    const userKey = getUserId(message);
    const groupId = message.chat;
    const guessedName = args.join(' ');
    
    const result = await pokemonStore.attemptCatch(groupId, userKey, guessedName);
    if (!result.success) {
      return message.reply(box('Catch Failed', [getFailReason(result.reason)]));
    }
    // Success message with Pokemon card image...
  }
};
```

### Phase 4: Assets & Static Data (Week 3)
**Goal:** Handle images, card assets, and static data files.

#### 4.1 Pokemon Card Images
- Kitsune uses external URLs (`https://images.pokemontcg.io/...`)
- **Strategy:** Keep external URLs; download on-demand and cache locally
- **Fallback:** If URL fails, send text-only card

#### 4.2 Special Assets
Copy from `/tmp/kitsune-repo/data/`:
- `items.json` → `data/pokemon_items.json`
- `omegaItems.json` → `data/pokemon_omega_items.json`
- `phrases.json` → `data/pokemon_phrases.json`
- `gachaBanner.json` → `data/pokemon_gacha_banner.json`
- `obtainedCards.json` → managed in pokemonStore

#### 4.3 Image Handling
Create `systems/pokemon/imageCache.js`:
- Download and cache card images locally
- Serve via Baileys `MessageMedia`
- Cleanup old cache entries

### Phase 5: Integration & Testing (Week 3-4)
**Goal:** Wire everything together and test.

#### 5.1 Message Handler Integration
In `core/messageHandler.js` or a new `systems/pokemon/messageListener.js`:
- Listen for group messages
- Call `pokemonStore.countMessage(groupId)` every message
- Auto-spawn Pokemon every 25 messages
- Send spawn announcement with card image

#### 5.2 Command Registration
Commands auto-load from `commands/pokemon/` via `commandHandler.load()`

#### 5.3 Permission Integration
- `spawn` command: `permission: 'creator'` (Father only)
- `catch`, `fight`, `pokedex`: `permission: 'user'` (public)
- `trade`, `gift`: `permission: 'user'` with cooldowns

#### 5.4 Economy Integration Points
- Catching gives: XP (via `economyStore.addXp`), coins, crystals
- Daily/weekly/monthly: Use NEO-BOT `claimReward` + Pokemon bonuses
- Shop purchases: Use NEO-BOT `transferCoins` + inventory

---

## File-by-File Migration Checklist

### Data Files (Copy & Adapt)
- [ ] `data/pokemon.json` (19MB) - **COPY AS-IS**
- [ ] `data/items.json` → `data/pokemon_items.json`
- [ ] `data/omegaItems.json` → `data/pokemon_omega_items.json`
- [ ] `data/phrases.json` → `data/pokemon_phrases.json`
- [ ] `data/gachaBanner.json` → `data/pokemon_gacha_banner.json`
- [ ] `data/obtainedCards.json` → managed in store

### Core Systems (Create New)
- [ ] `systems/pokemon/pokemonStore.js` - Main data layer
- [ ] `systems/pokemon/spawnManager.js` - Spawn logic + in-memory state
- [ ] `systems/pokemon/battleManager.js` - Battle logic + in-memory state
- [ ] `systems/pokemon/economyBridge.js` - Kitsune↔NEO-BOT economy mapping
- [ ] `systems/pokemon/imageCache.js` - Image download/caching
- [ ] `systems/pokemon/constants.js` - TYPE_CHART, TYPE_EMOJI, rarity badges

### Commands (Create 30+ files in `commands/pokemon/`)
**Priority 1 (Core Gameplay):**
- [ ] `catch.js` - Catch spawned Pokemon
- [ ] `pokemon.js` - List/details/sell/buy (main command)
- [ ] `pokedex.js` - View collection (inspect others)
- [ ] `spawn.js` - Force spawn (admin)
- [ ] `fight.js` - Battle system
- [ ] `inventory.js` - View items/Pokeballs
- [ ] `shop.js` - Buy items (merge pokemart + omegamart)

**Priority 2 (Social/Trading):**
- [ ] `trade.js` - Player-to-player trading
- [ ] `gift.js` - Gift Pokemon
- [ ] `exchange.js` - Sell duplicates for coins

**Priority 3 (Progression):**
- [ ] `use.js` - Use items on Pokemon (level orbs, etc.)
- [ ] `profile.js` - Trainer profile with stats
- [ ] `bal.js` / `baltop.js` - Balance/leaderboard
- [ ] `prestige.js` - Prestige system
- [ ] `omega.js` - Omega system

**Priority 4 (Special Features):**
- [ ] `raid.js` - Raid battles
- [ ] `wish.js` - Wishing compass/gacha
- [ ] `gacha.js` - Gacha pulls
- [ ] `daily.js` / `weekly.js` / `monthly.js` - Rewards (use NEO-BOT claims)
- [ ] `halloffame.js` - Hall of fame
- [ ] `pokeboard.js` - Leaderboard
- [ ] `compare.js` - Compare Pokemon
- [ ] `lockpokemon.js` / `unlockpokemon.js` - Lock favorites
- [ ] `itemgift.js` - Gift items
- [ ] `pokegift.js` - Gift Pokemon (alt)
- [ ] `radiant.js` - Radiant crystals
- [ ] `awardtitle.js` / `settitlemoji.js` - Custom titles
- [ ] `connect.js` → `link.js` - Cross-platform linking

---

## Key Technical Decisions

### 1. User Identification
- **Kitsune:** `userId` = WhatsApp JID (e.g., `123456789@s.whatsapp.net`)
- **NEO-BOT:** `personKey` = `{ number, lid }` object
- **Solution:** In `pokemonStore`, normalize to NEO-BOT `personKey` format. Use `getUserId()` from `utils/targets.js` which returns the unified key.

### 2. Data Persistence Strategy
| Data Type | Storage | Reason |
|-----------|---------|--------|
| Pokemon static data | `data/pokemon.json` (static import) | Read-only, large |
| User collections | docStore `"pokemon_collections"` | Persistent, queryable |
| Marketplace listings | docStore `"pokemon_listings"` | Persistent, transactional |
| Active spawns | In-memory `Map<groupId, SpawnData>` | Ephemeral, 2-min TTL |
| Active battles | In-memory `Map<groupId, BattleData>` | Ephemeral, session-based |
| Catch cooldowns | In-memory `Map<key, count>` | Short-lived, per-group |
| Pokelocks | In-memory `Map<userId, expiry>` | Short-lived (2 min) |

### 3. Prestige/Omega System
**Option A:** Keep as separate fields in user collection (closer to Kitsune)
**Option B:** Map to NEO-BOT XP/level system (simpler)
**Recommendation:** **Option A** - Keep prestige/omega as they're core to Pokemon game balance. Add fields to user collection doc.

### 4. Image Handling
- **Don't bundle** 19MB+ of images in repo
- **Download on-demand** from `cardImage` URLs in pokemon.json
- **Cache locally** in `data/pokemon_cache/` with LRU eviction
- **Graceful degradation:** If download fails, show text-only card

### 5. Command Prefix
- Kitsune: `-catch`, `-pokemon`, `-fight`
- NEO-BOT: `.catch`, `.pokemon`, `.fight` (configurable via `config.bot.prefix`)
- **Use NEO-BOT prefix** throughout; update help text accordingly

---

## Testing Strategy

### Unit Tests (per system)
- `pokemonStore.test.js` - catch logic, spawn math, collection queries
- `battleManager.test.js` - type effectiveness, turn flow, wager resolution
- `economyBridge.test.js` - currency conversion, item mapping

### Integration Tests
- Spawn → catch → collection flow
- Battle challenge → accept → fight → reward
- Marketplace list → buy → ownership transfer
- Daily claim → Pokemon bonus coins

### Manual Testing Checklist
- [ ] Spawn appears every 25 messages in group
- [ ] Catch works with correct name (case-insensitive)
- [ ] Wrong name → pokelock (2 min)
- [ ] Catch cooldown (2 catches per spawn)
- [ ] Pokemon added to collection with correct level
- [ ] Coins/crystals awarded on catch
- [ ] Battle: challenge → accept → turns → winner
- [ ] Wager battle transfers ownership
- [ ] Marketplace: list → buy → tax applied
- [ ] Trade: both confirm → swap
- [ ] Items: buy → use on Pokemon → level up
- [ ] Prestige: meets requirements → resets Pokemon levels
- [ ] Images load and display in WhatsApp

---

## Rollout Plan

### Step 1: Feature Branch
```bash
git checkout -b feat/pokemon-game
# Implement all phases
git add -A && git commit -m "feat: add Pokemon game (from Kitsune)"
git push origin feat/pokemon-game
```

### Step 2: Staging Deploy
- Deploy to test environment
- Run integration tests
- Manual testing in test group

### Step 3: Gradual Rollout
- Enable in 1-2 groups first
- Monitor for errors (spawn loops, memory leaks)
- Fix issues
- Enable globally

### Step 4: Documentation
- Update `README.md` with Pokemon commands
- Create `POKEMON_GUIDE.md` for users

---

## Risk Mitigation

| Risk | Impact | Mitigation |
|------|--------|------------|
| 19MB pokemon.json slows startup | High | Lazy-load: `const POKEMON_LIST = await import('../data/pokemon.json')` |
| Memory leaks from in-memory Maps | High | Cleanup on spawn expire, battle end, bot restart |
| MongoDB connection issues | Medium | docStore falls back to JSON files automatically |
| Image download failures | Medium | Graceful text-only fallback, retry with backoff |
| Command name conflicts | Low | Prefix with `pokemon:` in interaction IDs; use unique names |
| Economy imbalance | Medium | Test extensively; config multipliers for rewards |

---

## Estimated Effort

| Phase | Files | Est. Days |
|-------|-------|-----------|
| 1. Data Layer | 6 | 3 |
| 2. Core Systems | 6 | 4 |
| 3. Commands (30+) | 30 | 8 |
| 4. Assets | 4 | 2 |
| 5. Integration & Testing | - | 5 |
| **Total** | **~46** | **~22 days** |

---

## Quick Start: First 3 Files to Create

### 1. `systems/pokemon/constants.js` (Shared constants)
```javascript
export const TYPE_EMOJI = { ... };
export const TYPE_CHART = { ... };
export const SPAWN_INTERVAL = 25;
export const SPAWN_EXPIRY_MS = 2 * 60 * 1000;
export const GRACE_PERIOD_MS = 5000;
export const POKELOCK_DURATION_MS = 2 * 60 * 1000;
```

### 2. `systems/pokemon/pokemonStore.js` (Core data layer)
```javascript
import docStore from '../database/docStore.js';
import { COLLECTION_NAME, LISTINGS_NAME } from './constants.js';
// ... port functions from kitsune store/pokemonStore.js using docStore
```

### 3. `commands/pokemon/catch.js` (First command)
```javascript
import { getUserId } from '../../utils/targets.js';
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';

export default { name: 'catch', ... };
```

---

## Next Steps

1. **Create feature branch:** `git checkout -b feat/pokemon-game`
2. **Copy static data:** `cp -r /tmp/kitsune-repo/data/* /opt/render/work/NEO-BOT/data/`
3. **Create `systems/pokemon/` directory and constants.js**
4. **Build pokemonStore.js incrementally** (start with `getUserPokedex`, `attemptCatch`)
5. **Create first command:** `catch.js`
6. **Test spawn→catch flow** in isolation
7. **Iterate** through remaining commands

---

*Generated from analysis of both codebases. Adjust timelines based on team capacity.*