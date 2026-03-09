import fs from 'node:fs';
import path from 'node:path';
import chokidar from 'chokidar';
import { loadEnv } from './env.js';
import { createDb, upsertRace } from './appwrite.js';
import { Query } from 'node-appwrite';
import { extractPlayReports, isValidRaceReport, mapRace } from './parser.js';

loadEnv();

function expandWindowsEnv(input = '') {
  let out = input;
  // %VAR% style
  out = out.replace(/%([^%]+)%/g, (_, name) => process.env[name] || `%${name}%`);
  // $VAR style
  out = out.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, name) => process.env[name] || `$${name}`);
  // ~ home style
  if (out.startsWith('~')) {
    const home = process.env.USERPROFILE || process.env.HOME || '';
    if (home) out = out.replace(/^~/, home);
  }
  return out;
}

const cfg = {
  logDir: expandWindowsEnv(process.env.RYUJINX_LOG_PATH || ''),
  playerName: process.env.PLAYER_NAME || 'UnknownPlayer',
  tournamentId: process.env.TOURNAMENT_ID || 'mk8-season',
  defaultSeasonId: process.env.SEASON_ID || 'season-0'
};

if (!cfg.logDir) {
  console.error('Missing RYUJINX_LOG_PATH');
  process.exit(1);
}

const dbCtx = createDb();
const offsets = new Map();
const buffers = new Map();
let activeSeasonId = cfg.defaultSeasonId;

async function refreshActiveSeason() {
  try {
    const res = await dbCtx.db.listDocuments(dbCtx.dbId, 'mk8_seasons', [
      Query.equal('status', 'active'),
      Query.limit(1)
    ]);
    if (res.total > 0) {
      const seasonId = String(res.documents[0].seasonId || cfg.defaultSeasonId);
      if (seasonId !== activeSeasonId) {
        console.log(`[bridge] season switch: ${activeSeasonId} -> ${seasonId}`);
      }
      activeSeasonId = seasonId;
      return;
    }
  } catch (e) {
    console.error('[bridge] season refresh error', e.message);
  }
  activeSeasonId = cfg.defaultSeasonId;
}

function tailRead(file) {
  const prev = offsets.get(file) || 0;
  const st = fs.statSync(file);
  if (st.size < prev) offsets.set(file, 0);
  const start = offsets.get(file) || 0;
  if (st.size === start) return '';
  const fd = fs.openSync(file, 'r');
  const len = st.size - start;
  const buff = Buffer.alloc(len);
  fs.readSync(fd, buff, 0, len, start);
  fs.closeSync(fd);
  offsets.set(file, st.size);
  return buff.toString('utf8');
}

async function processChunk(file, chunk) {
  const merged = (buffers.get(file) || '') + chunk;
  buffers.set(file, merged);

  const reports = extractPlayReports(merged).filter(isValidRaceReport);
  console.log(`[bridge] ${path.basename(file)} reports valid: ${reports.length}`);

  for (const r of reports) {
    const race = mapRace(r, { ...cfg, seasonId: activeSeasonId });
    const res = await upsertRace(dbCtx, race);
    console.log(res.created ? `+ race saved ${race.raceKey} [${activeSeasonId}]` : `= duplicate ${race.raceKey}`);
  }

  // keep a small tail to avoid losing partially written next report blocks
  if (reports.length > 0) {
    buffers.set(file, merged.slice(-8000));
  } else if (merged.length > 200000) {
    // cap memory growth if logs are noisy
    buffers.set(file, merged.slice(-20000));
  }
}

const glob = path.join(cfg.logDir, '*.log');
console.log(`MK8 Stats Bridge watching: ${cfg.logDir}`);
console.log(`[bridge] glob: ${glob}`);

async function scanAllLogsOnce() {
  const files = fs.readdirSync(cfg.logDir)
    .filter((f) => f.toLowerCase().endsWith('.log'))
    .map((f) => path.join(cfg.logDir, f));

  console.log(`[bridge] found ${files.length} log files`);
  for (const file of files) {
    try {
      if (!offsets.has(file)) offsets.set(file, 0);
      if (!buffers.has(file)) buffers.set(file, '');
      const chunk = tailRead(file);
      if (chunk) await processChunk(file, chunk);
    } catch (e) {
      console.error('[bridge] scan error', file, e.message);
    }
  }
}

await refreshActiveSeason();
console.log(`[bridge] active season: ${activeSeasonId}`);
await scanAllLogsOnce();

setInterval(() => {
  refreshActiveSeason().catch((err) => console.error('[bridge] season interval error', err.message));
}, 30000);

setInterval(() => {
  scanAllLogsOnce().catch((err) => console.error('[bridge] interval error', err.message));
}, 2000);

const watcher = chokidar.watch(glob, {
  ignoreInitial: false,
  usePolling: true,
  interval: 1000,
  awaitWriteFinish: false
});

watcher.on('ready', () => console.log('[bridge] ready'));

watcher.on('add', async (file) => {
  try {
    console.log(`[bridge] add ${file}`);
    if (!offsets.has(file)) offsets.set(file, 0);
    if (!buffers.has(file)) buffers.set(file, '');
    const chunk = tailRead(file);
    if (chunk) await processChunk(file, chunk);
  } catch (e) {
    console.error('add error', e.message);
  }
});

watcher.on('change', async (file) => {
  try {
    console.log(`[bridge] change ${file}`);
    const chunk = tailRead(file);
    if (chunk) await processChunk(file, chunk);
  } catch (e) {
    console.error('change error', e.message);
  }
});

watcher.on('error', (e) => console.error('[bridge] watcher error', e));
