// Connects the simulator to the SPC monitor (spc-monitor, Go service).
// 1. Forwards every measurement reading to the monitor.
// 2. Sends each measured station's spec limits, so the monitor can calculate capability.
// 3. While Auto is on, watches the monitor for new rule violations and dispatches the auto crew.
// 4. Clears the simulator's own series on the monitor when a new shift starts.
// 5. Sends a production snapshot (units, scrap, yield, OEE, rate per line) for the monitor's gauges.
const SPC_BASE = 'http://localhost:8090';
const SPC_RETRY_MS = 10000;  // pause after a failed request (monitor not running)
const SPC_POLL_MS = 3000;    // how often the crew checks the monitor for alerts
const SPC_SPEC_MS = 15000;   // how often specs are re-sent (the monitor forgets them on restart)
const SPC_GRACE = 8;         // readings to ignore after a fix, so the old pattern doesn't re-trigger
const SPC_PROD_MS = 2000;    // how often a production snapshot is sent (units, yield, OEE, rate)
let spcPausedUntil = 0;
const spcHandledFrom: Dict<number> = {};

interface SpcSeries { station: string; characteristic: string; count: number }
interface SpcViolation { rule: number; index: number; value: number; description: string }

function connectSpc(p: Plant) {
  p.onMeasure = m => {
    if (Date.now() < spcPausedUntil) return;
    fetch(SPC_BASE + '/measurements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station: m.station, characteristic: m.characteristic, value: m.value }),
    }).catch(() => { spcPausedUntil = Date.now() + SPC_RETRY_MS; });
  };
  spcSendSpecs(p);
}

// Every measured station, with the series name the monitor knows it by (e.g. "L1-weld").
function spcMeasured(p: Plant) {
  const out: { name: string; M: MeasureDef }[] = [];
  for (const ln of p.lines) for (const s of ln.st) {
    if (s.def.measure) out.push({ name: `${ln.def.short}-${s.def.id}`, M: s.def.measure });
  }
  return out;
}

// Sends the spec limits of every measured station that has them.
function spcSendSpecs(p: Plant) {
  if (Date.now() < spcPausedUntil) return;
  for (const { name, M } of spcMeasured(p)) {
    if (M.lsl == null || M.usl == null) continue;
    fetch(SPC_BASE + '/specs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station: name, characteristic: M.char, lsl: M.lsl, usl: M.usl }),
    }).catch(() => { spcPausedUntil = Date.now() + SPC_RETRY_MS; });
  }
}

// Clears only the simulator's own series on the monitor, so a new shift starts with fresh charts.
function spcClearSeries(p: Plant) {
  for (const { name, M } of spcMeasured(p)) {
    delete spcHandledFrom[name + '|' + M.char];
    const q = `station=${encodeURIComponent(name)}&characteristic=${encodeURIComponent(M.char)}`;
    fetch(`${SPC_BASE}/series?${q}`, { method: 'DELETE' }).catch(() => { /* monitor not running */ });
  }
}

async function spcPoll() {
  if (!autoOn || Date.now() < spcPausedUntil) return;
  try {
    const series: SpcSeries[] = await (await fetch(SPC_BASE + '/series')).json();
    for (const sr of series) {
      const s = spcStation(sr.station);
      if (!s) continue;
      const key = sr.station + '|' + sr.characteristic;
      if (spcHandledFrom[key] == null) { spcHandledFrom[key] = sr.count; continue; } // skip history from before we watched
      if (sr.count < spcHandledFrom[key] - SPC_GRACE) spcHandledFrom[key] = 0;      // series was cleared: watch it fresh
      if (s.fault > 0) continue; // crew already busy at this station
      const q = `station=${encodeURIComponent(sr.station)}&characteristic=${encodeURIComponent(sr.characteristic)}`;
      const r = await fetch(`${SPC_BASE}/violations?${q}`);
      if (!r.ok) continue; // still collecting its baseline
      const body: { violations: SpcViolation[] } = await r.json();
      const v = body.violations.find(x => x.index >= spcHandledFrom[key]);
      if (!v) continue;
      spcHandledFrom[key] = sr.count + SPC_GRACE;
      spcDispatch(s, v);
    }
  } catch {
    spcPausedUntil = Date.now() + SPC_RETRY_MS;
  }
}

// Finds the simulator station behind a monitor series name like "L1-weld".
function spcStation(name: string): Station {
  const [short, id] = name.split('-');
  const ln = plant.lines.find(l => l.def.short === short);
  return ln ? ln.byId[id] : null;
}

// The crew investigates the alert and fixes the real cause, if there is one.
function spcDispatch(s: Station, v: SpcViolation) {
  const M = s.def.measure, c = s.def.consumable, ln = s.line;
  plant.log(`SPC alert at ${s.name}, rule ${v.rule}: ${v.description}. Auto crew investigating.`, 'warn', ln);
  const wearShift = M ? s.wear * (M.wearDrift || 0) / M.sigma : 0;
  if (c && s.level < c.capacity * 0.5) ln.changeConsumable(s);
  else if (s.drift > 0.5 || wearShift > 0.5) ln.correctDrift(s);
  else plant.log(`Crew found no assignable cause at ${s.name}. Likely a false alarm.`, '', ln);
}

// Output rate in finished units per hour over the last hour, counted from the line's first
// finished unit. Counting from shift start would include the time the first unit spent
// travelling down the line, and show a rate well below what the line is really running at.
function spcRate(ln: Line): number {
  const o = ln.outTimes, n = o.length;
  if (n < 3) return null;
  const span = ln.plant.t - o[0];
  return span > 0 ? (n - 1) * 3600 / span : null;
}

// Sends one plant-wide production snapshot to the monitor.
function spcSendProduction(p: Plant) {
  if (Date.now() < spcPausedUntil) return;
  const lines = p.lines.map(ln => ({
    id: ln.def.id, short: ln.def.short, name: ln.def.name,
    unit: ln.def.unitNames[ln.def.finalPrefix],
    good: ln.good, scrap: ln.unitScrap, rework: ln.rework, wip: ln.wip(),
    fpy: ln.fpy(), oee: ln.lineOee(), jph: spcRate(ln), target: ln.target(),
  }));
  const stations = p.lines.flatMap(ln => ln.st.filter(s => s.def.measure).map(s => ({
    series: `${ln.def.short}-${s.def.id}`, name: s.name, line: ln.def.short, characteristic: s.def.measure.char,
  })));
  const body = {
    simTime: p.t, running, speed, auto: autoOn, targetJPH: p.targetJPH, mode: p.mode, estopAt: p.estopAt, estopWhere: p.estopWhere, estopBy: p.estopBy, estopLatched: p.estopLatched, estopStation: p.estopStation ? `${p.estopStation.line.def.short}-${p.estopStation.id}` : '',
    shipped: p.lines[p.lines.length - 1].good, lines, stations, holds: p.holds.length,
    vision: { online: Date.now() >= visionPausedUntil, ...visionCounts },
  };
  fetch(SPC_BASE + '/production', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => { spcPausedUntil = Date.now() + SPC_RETRY_MS; });
}

// Called on every tick of the plant clock (ui.ts). That clock keeps running in a background tab,
// where the browser slows ordinary timers to about once a minute and the monitor would show the sim as offline.
let spcLastPoll = 0, spcLastProd = 0, spcLastSpec = 0;
function spcTick() {
  const now = Date.now();
  if (now - spcLastPoll >= SPC_POLL_MS) { spcLastPoll = now; spcPoll(); }
  if (now - spcLastProd >= SPC_PROD_MS) { spcLastProd = now; spcSendProduction(plant); }
  if (now - spcLastSpec >= SPC_SPEC_MS) { spcLastSpec = now; spcSendSpecs(plant); }
}