import { Client, Databases, ID, Query } from 'node-appwrite';

export function createDb() {
  const client = new Client()
    .setEndpoint(process.env.APPWRITE_ENDPOINT)
    .setProject(process.env.APPWRITE_PROJECT_ID)
    .setKey(process.env.APPWRITE_API_KEY);

  const db = new Databases(client);
  return {
    db,
    ID,
    Query,
    dbId: process.env.APPWRITE_DATABASE_ID,
    racesCol: process.env.COLLECTION_RACES || 'mk8_races'
  };
}

export async function upsertRace(dbCtx, race) {
  const { db, Query, dbId, racesCol, ID } = dbCtx;
  const dup = await db.listDocuments(dbId, racesCol, [
    Query.equal('raceKey', race.raceKey),
    Query.limit(1)
  ]);

  if (dup.total > 0) {
    const existing = dup.documents[0];
    const patch = {};

    // backfill fields that were previously null/missing
    if ((!existing.driver || existing.driver === 'Unknown') && race.driver) patch.driver = race.driver;
    if ((!existing.body || existing.body === 'Unknown') && race.body) patch.body = race.body;
    if ((!existing.tire || existing.tire === 'Unknown') && race.tire) patch.tire = race.tire;
    if ((!existing.wing || existing.wing === 'Unknown') && race.wing) patch.wing = race.wing;
    if ((!existing.beginTimeRaw) && race.beginTimeRaw) patch.beginTimeRaw = race.beginTimeRaw;
    if ((!existing.endTimeRaw) && race.endTimeRaw) patch.endTimeRaw = race.endTimeRaw;
    if ((!existing.raceTimeSec || Number(existing.raceTimeSec) <= 0) && Number(race.raceTimeSec) > 0) patch.raceTimeSec = race.raceTimeSec;
    if ((!existing.raceTimeMs || Number(existing.raceTimeMs) <= 0) && Number(race.raceTimeMs) > 0) patch.raceTimeMs = race.raceTimeMs;
    if ((!existing.seasonId) && race.seasonId) patch.seasonId = race.seasonId;

    if (Object.keys(patch).length) {
      await db.updateDocument(dbId, racesCol, existing.$id, patch);
      return { created: false, updated: true, id: existing.$id };
    }

    return { created: false, updated: false, id: existing.$id };
  }

  const doc = await db.createDocument(dbId, racesCol, ID.unique(), race);
  return { created: true, updated: false, id: doc.$id };
}
