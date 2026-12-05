import docStore from '../database/docStore.js';

const DOC = 'valdora-games';
export async function gamesDocument() {
  const data = await docStore.open(DOC, () => ({ version: 1, games: {} }));
  if (!data.games || typeof data.games !== 'object') data.games = {};
  return data;
}
export async function persistGames(data) {
  docStore.touch(DOC);
  await docStore.saveNow(DOC);
  return data;
}
