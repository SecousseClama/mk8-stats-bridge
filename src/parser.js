function fallbackParse(block) {
  const pick = (re) => {
    const m = block.match(re);
    return m ? m[1] : undefined;
  };
  const report = {
    BeginTime: pick(/"BeginTime"\s*:\s*([0-9]+)/),
    EndTime: pick(/"EndTime"\s*:\s*([0-9]+)/),
    RaceNo: Number(pick(/"RaceNo"\s*:\s*([0-9]+)/) || 0),
    Course: pick(/"Course"\s*:\s*"([^"]+)"/),
    Rank: Number(pick(/"Rank"\s*:\s*([0-9]+)/) || 0),
    Points: Number(pick(/"Points"\s*:\s*([0-9]+)/) || 0),
    FinishReason: pick(/"FinishReason"\s*:\s*"([^"]+)"/),
    Mode: pick(/"Mode"\s*:\s*"([^"]+)"/),
    Rule: pick(/"Rule"\s*:\s*"([^"]+)"/),
    Engine: pick(/"Engine"\s*:\s*"([^"]+)"/),
    Driver: pick(/"Driver"\s*:\s*"([^"]+)"/),
    Body: pick(/"Body"\s*:\s*"([^"]+)"/),
    Tire: pick(/"Tire"\s*:\s*"([^"]+)"/),
    Wing: pick(/"Wing"\s*:\s*"([^"]+)"/)
  };
  return report.EndTime && report.Course ? report : null;
}

function extractReportJson(block) {
  const rep = block.indexOf('Report:');
  if (rep === -1) return null;
  const start = block.indexOf('{', rep);
  if (start === -1) return fallbackParse(block);

  // brace matching for nested JSON
  let depth = 0;
  let end = -1;
  for (let i = start; i < block.length; i++) {
    const ch = block[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end === -1) return fallbackParse(block);

  const body = block.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    // tolerate trailing commas from some Ryujinx log blocks
    const cleaned = body.replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(cleaned); } catch { return fallbackParse(block); }
  }
}

export function extractPlayReports(chunk) {
  const items = [];
  const marker = 'PlayReport log:';
  let idx = 0;
  while (true) {
    const m = chunk.indexOf(marker, idx);
    if (m === -1) break;
    const next = chunk.indexOf(marker, m + marker.length);
    const block = next === -1 ? chunk.slice(m) : chunk.slice(m, next);
    const parsed = extractReportJson(block);
    if (parsed) items.push(parsed);
    idx = next === -1 ? chunk.length : next;
  }
  return items;
}

export function isValidRaceReport(r) {
  if (!r) return false;
  // Accept Local (LAN/online) and Offline (solo/VS CPU on emulator) races
  if ((r.Mode || '') !== 'Local' && (r.Mode || '') !== 'Offline') return false;
  if (!r.EndTime && !r.BeginTime) return false;
  if (!r.Course || r.Course === 'Unknown') return false;
  if (r.Rank == null || Number(r.Rank) <= 0) return false;
  if (r.FinishReason && r.FinishReason !== 'Finish') return false;
  return true;
}

function parseCompactTs(v) {
  const s = String(v || '').trim();
  if (!/^\d{14}$/.test(s)) return null;
  const y = Number(s.slice(0, 4));
  const mo = Number(s.slice(4, 6)) - 1;
  const d = Number(s.slice(6, 8));
  const h = Number(s.slice(8, 10));
  const mi = Number(s.slice(10, 12));
  const se = Number(s.slice(12, 14));
  const dt = new Date(Date.UTC(y, mo, d, h, mi, se));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function mapRace(report, cfg) {
  const raceNo = Number(report.RaceNo ?? 0);
  const beginTime = String(report.BeginTime ?? '');
  const endTime = String(report.EndTime ?? '');
  const keyTs = endTime || beginTime;
  if (!keyTs) throw new Error('Invalid report: missing BeginTime/EndTime');

  const beginDt = parseCompactTs(beginTime);
  const endDt = parseCompactTs(endTime);
  let raceTimeMs = 0;
  if (beginDt && endDt) {
    raceTimeMs = Math.max(0, endDt.getTime() - beginDt.getTime());
  }
  const raceTimeSec = raceTimeMs > 0 ? Number((raceTimeMs / 1000).toFixed(3)) : 0;

  const raceKey = `${cfg.tournamentId}-${keyTs}-${report.Course || 'Unknown'}-${cfg.playerName}`;
  return {
    raceKey,
    tournamentId: cfg.tournamentId,
    seasonId: cfg.seasonId || 'season-0',
    playerName: cfg.playerName,
    mode: report.Mode ?? 'Unknown',
    rule: report.Rule ?? 'Unknown',
    engine: report.Engine ?? 'Unknown',
    course: report.Course ?? 'Unknown',
    raceNo,
    rank: Number(report.Rank ?? 0),
    points: Number(report.Points ?? 0),
    driver: report.Driver ?? 'Unknown',
    body: report.Body ?? 'Unknown',
    tire: report.Tire ?? 'Unknown',
    wing: report.Wing ?? 'Unknown',
    finishReason: report.FinishReason ?? 'Unknown',
    beginTimeRaw: beginTime || undefined,
    endTimeRaw: endTime || undefined,
    raceTimeMs,
    raceTimeSec,
    createdAtIso: new Date().toISOString()
  };
}
