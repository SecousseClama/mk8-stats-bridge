import { Client, Databases, Permission, Role, Query } from 'node-appwrite';
import { loadEnv } from './env.js';

loadEnv();

const endpoint = process.env.APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const dbId = process.env.APPWRITE_DATABASE_ID || 'mk8db';
const col = process.env.COLLECTION_RACES || 'mk8_races';
const seasonsCol = process.env.COLLECTION_SEASONS || 'mk8_seasons';

if (!endpoint || !projectId || !apiKey) {
  console.error('Missing APPWRITE_ENDPOINT / APPWRITE_PROJECT_ID / APPWRITE_API_KEY');
  process.exit(1);
}

const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
const db = new Databases(client);

const perms = [
  Permission.read(Role.any()),
  Permission.create(Role.any()),
  Permission.update(Role.any()),
  Permission.delete(Role.any())
];

async function ensureDatabase() {
  try {
    await db.get(dbId);
    console.log('Database exists:', dbId);
  } catch {
    await db.create(dbId, 'MK8 MMR');
    console.log('Database created:', dbId);
  }
}

async function ensureCollection(id, name) {
  try {
    await db.getCollection(dbId, id);
    console.log('Collection exists:', id);
  } catch {
    await db.createCollection(dbId, id, name, perms, false, true);
    console.log('Collection created:', id);
  }
}

async function ensureAttr(fn, label) {
  try { await fn(); console.log('Attr ok:', label); }
  catch (e) {
    if ((e.message || '').includes('already exists')) console.log('Attr exists:', label);
    else throw e;
  }
}

await ensureDatabase();
await ensureCollection(col, 'MK8 Races');
await ensureCollection(seasonsCol, 'MK8 Seasons');

await ensureAttr(() => db.createStringAttribute(dbId, col, 'raceKey', 255, true), 'raceKey');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'tournamentId', 128, true), 'tournamentId');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'seasonId', 64, false), 'seasonId');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'playerName', 128, true), 'playerName');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'mode', 64, false), 'mode');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'rule', 64, false), 'rule');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'engine', 64, false), 'engine');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'course', 128, false), 'course');
await ensureAttr(() => db.createIntegerAttribute(dbId, col, 'raceNo', false), 'raceNo');
await ensureAttr(() => db.createIntegerAttribute(dbId, col, 'rank', false), 'rank');
await ensureAttr(() => db.createIntegerAttribute(dbId, col, 'points', false), 'points');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'driver', 128, false), 'driver');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'body', 128, false), 'body');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'tire', 128, false), 'tire');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'wing', 128, false), 'wing');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'finishReason', 64, false), 'finishReason');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'beginTimeRaw', 64, false), 'beginTimeRaw');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'endTimeRaw', 64, false), 'endTimeRaw');
await ensureAttr(() => db.createFloatAttribute(dbId, col, 'raceTimeSec', false), 'raceTimeSec');
await ensureAttr(() => db.createIntegerAttribute(dbId, col, 'raceTimeMs', false), 'raceTimeMs');
await ensureAttr(() => db.createStringAttribute(dbId, col, 'createdAtIso', 64, false), 'createdAtIso');

await ensureAttr(() => db.createStringAttribute(dbId, seasonsCol, 'seasonId', 64, true), 'seasons.seasonId');
await ensureAttr(() => db.createStringAttribute(dbId, seasonsCol, 'name', 128, true), 'seasons.name');
await ensureAttr(() => db.createStringAttribute(dbId, seasonsCol, 'status', 32, true), 'seasons.status');
await ensureAttr(() => db.createStringAttribute(dbId, seasonsCol, 'startsAt', 64, false), 'seasons.startsAt');
await ensureAttr(() => db.createStringAttribute(dbId, seasonsCol, 'endsAt', 64, false), 'seasons.endsAt');

try {
  const existing = await db.listDocuments(dbId, seasonsCol, [
    Query.equal('seasonId', 'season-0'),
    Query.limit(1),
  ]);
  if (!existing.total) {
    await db.createDocument(dbId, seasonsCol, 'season-0', {
      seasonId: 'season-0',
      name: 'Saison 0 · Prémices',
      status: 'active',
      startsAt: '2026-03-01T00:00:00Z',
      endsAt: '',
    });
    console.log('Seeded default season: season-0');
  }
} catch (e) {
  // Fallback if queries are not ready yet / not indexed
  try {
    await db.createDocument(dbId, seasonsCol, 'season-0', {
      seasonId: 'season-0',
      name: 'Saison 0 · Prémices',
      status: 'active',
      startsAt: '2026-03-01T00:00:00Z',
      endsAt: '',
    });
    console.log('Seeded default season: season-0');
  } catch {}
}

console.log('MK8 Appwrite setup complete');
