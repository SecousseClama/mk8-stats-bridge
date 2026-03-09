import fs from 'node:fs';
import path from 'node:path';
import { loadEnv } from './env.js';
import { createDb, upsertRace } from './appwrite.js';
import { Query } from 'node-appwrite';
import { extractPlayReports, isValidRaceReport, mapRace } from './parser.js';

loadEnv();

const logDir = process.env.RYUJINX_LOG_PATH;
if (!logDir) {
  console.error('Missing RYUJINX_LOG_PATH');
  process.exit(1);
}

const cfg = {
  tournamentId: process.env.TOURNAMENT_ID || 'mk8-season',
  seasonId: process.env.SEASON_ID || 'season-0',
  playerName: process.env.PLAYER_NAME || 'UnknownPlayer'
};

const dbCtx = createDb();
const files = fs.readdirSync(logDir).filter(f => f.toLowerCase().endsWith('.log'));

let activeSeasonId = cfg.seasonId;
try {
  const s = await dbCtx.db.listDocuments(dbCtx.dbId, 'mk8_seasons', [
    Query.equal('status', 'active'),
    Query.limit(1)
  ]);
  if (s.total > 0) activeSeasonId = String(s.documents[0].seasonId || cfg.seasonId);
} catch {}
console.log(`[replay] using season: ${activeSeasonId}`);

let created = 0, updated = 0, skipped = 0;
for (const f of files) {
  const full = path.join(logDir, f);
  const text = fs.readFileSync(full, 'utf8');
  const reports = extractPlayReports(text).filter(isValidRaceReport);
  for (const r of reports) {
    const race = mapRace(r, { ...cfg, seasonId: activeSeasonId });
    const res = await upsertRace(dbCtx, race);
    if (res.created) created++;
    else if (res.updated) updated++;
    else skipped++;
  }
}

console.log(`Replay complete. created=${created}, updated=${updated}, skipped=${skipped}`);
