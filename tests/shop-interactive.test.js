import test from 'node:test';
import assert from 'node:assert/strict';
import shop, { buildShopCategories, resolveItemKey } from '../commands/pokemon/shop.js';
import { ensureMarketReady, getMarketCatalog, getOmegaMarketCatalog } from '../systems/economy/economyStore.js';

const makeMessage = () => ({
  chat: '100000000000@s.whatsapp.net',
  sender: '100000000001@s.whatsapp.net',
  pushName: 'Shop Test',
  reply: async (text) => text
});

test('shop categories keep standard and Omega catalogs separate and include every item once', async () => {
  await ensureMarketReady();
  const standard = getMarketCatalog();
  const omega = getOmegaMarketCatalog();
  const groups = buildShopCategories(standard, omega);
  assert.equal(groups.filter((group) => group.source === 'standard').flatMap((group) => group.items).length, Object.keys(standard).length);
  assert.equal(groups.filter((group) => group.source === 'omega').flatMap((group) => group.items).length, Object.keys(omega).length);
  assert.ok(groups.some((group) => group.source === 'standard' && group.slug === 'catching'));
  assert.ok(groups.some((group) => group.source === 'omega' && group.slug === 'training'));
  assert.notEqual(
    groups.find((group) => group.source === 'standard' && group.slug === 'training'),
    groups.find((group) => group.source === 'omega' && group.slug === 'training')
  );
});

test('shop item lookup accepts Arabic names regardless of display locale', async () => {
  await ensureMarketReady();
  const catalog = { ...getMarketCatalog(), ...getOmegaMarketCatalog() };
  assert.equal(resolveItemKey('كرة عظيمة', catalog, 'en'), 'great ball');
});

test('category selection opens item list, and selecting a product asks for confirmation before purchase', async () => {
  let sent;
  const sock = {
    user: { id: 'bot@s.whatsapp.net' },
    relayMessage: async (_jid, message) => { sent = message; },
    sendMessage: async (_jid, message) => { sent = message; }
  };
  const message = makeMessage();
  await shop.onSelect(sock, message, ['category', 'standard', 'catching'], { prefix: '.' });
  let buttons = sent?.interactiveMessage?.nativeFlowMessage?.buttons;
  assert.ok(buttons?.some((button) => button.name === 'single_select'));
  let selection = JSON.parse(buttons.find((button) => button.name === 'single_select').buttonParamsJson);
  const products = selection.sections[0].rows;
  assert.equal(products.length, 4);
  assert.ok(products.some((row) => row.title.includes('كرة عظيمة')));
  assert.ok(products.find((row) => row.title.includes('كرة عظيمة')).description.includes('كرة إمساك أقوى'));
  assert.ok(products.every((row) => row.id.startsWith('shop:item:')));

  sent = null;
  await shop.onSelect(sock, message, ['item', 'standard', 'catching', 'great%20ball'], { prefix: '.' });
  buttons = sent?.interactiveMessage?.nativeFlowMessage?.buttons;
  assert.equal(buttons?.length, 2);
  const confirmation = JSON.parse(buttons[0].buttonParamsJson);
  assert.equal(confirmation.id, '.shop buy great ball');
  assert.match(buttons[0].name, /quick_reply/);
  const cancel = JSON.parse(buttons[1].buttonParamsJson);
  assert.equal(cancel.id, 'shop:category:standard:catching');
});
