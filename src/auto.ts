// Auto crew: runs the whole plant hands-free when Auto is on.
const AUTO_RESPONSE = 45;   // seconds for the crew to reach a breakdown and get it running
const AUTO_MIN_CT = 0.85;   // stations can be sped up to 85% of their design cycle, no further
const AUTO_TUNE_EVERY = 5;  // seconds between cycle time checks
const autoDispatched = new Set<Station>();
let autoTuneT = 0;

// Quality tech: reviews each module on hold after a few minutes. With the module in hand they can see
// whether the fastener is really damaged: damaged goes back for rework, good is released.
const AUTO_HOLD_REVIEW = 300; // seconds
function autoHolds(p: Plant) {
  for (const h of p.holds.slice()) {
    if (p.t - h.since < AUTO_HOLD_REVIEW) continue;
    const tag = h.from.def.vision && h.from.def.vision.tag;
    p.decideHold(h, !(tag && h.part.tags[tag]), 'Auto quality tech');
  }
}

// Andon calls: the right person acknowledges within about 30 s and resolves the call about 90 s later.
// A maintenance call on a broken-down station also gets the station running again.
const AUTO_ANDON_ACK = 30, AUTO_ANDON_FIX = 90; // seconds
function autoAndons(p: Plant) {
  for (const a of p.andons.slice()) {
    if (a.ackAt == null) { if (p.t - a.since >= AUTO_ANDON_ACK) p.ackAndon(a); continue; }
    if (p.t - a.ackAt < AUTO_ANDON_FIX) continue;
    if (a.kind === 'maintenance' && a.station.fault > 0 && !a.station.planned) a.line.clearFault(a.station);
    p.closeAndon(a);
  }
}

// An E-stop always needs a person to reset it. With Auto on, the crew walks to the button that was hit,
// checks the area is clear, releases the button, presses Reset and restarts the lines.
const AUTO_ESTOP_RESET = 120; // seconds
const AUTO_GUARD_RESET = 60; // seconds to check and reset a robot cell after its light curtain was broken
function autoEStop(p: Plant) {
  if (p.mode !== 'estop' || p.t - p.estopAt < AUTO_ESTOP_RESET) return;
  p.log(`Auto crew checked ${p.estopWhere} with ${p.estopBy}: area clear.`);
  p.releaseEStop(); p.resetEStop(); p.startAll();
}

function autoCrew(p: Plant, dt: number) {
  autoTuneT += dt;
  const tune = autoTuneT >= AUTO_TUNE_EVERY;
  if (tune) autoTuneT = 0;

  for (const ln of p.lines) for (const s of ln.st) {
    // Robot cell guard: the team lead checks the cell is clear, then resets it at the cell.
    if (s.guard) { if (p.t - s.guardAt >= AUTO_GUARD_RESET) p.resetGuard(s, 'Team lead'); continue; }
    // Breakdowns: dispatch the crew once per fault.
    if (s.fault > 0 && !s.planned) {
      if (!autoDispatched.has(s)) {
        autoDispatched.add(s);
        s.fault = Math.min(s.fault, AUTO_RESPONSE);
        p.log(`Auto crew dispatched to ${s.name}`, '', ln);
      }
      continue;
    }
    autoDispatched.delete(s);
    if (s.fault > 0) continue; // planned stop already in progress

    // Consumables: change before they run dry.
    const c = s.def.consumable;
    if (c && s.level <= c.capacity * c.warnAt) { ln.changeConsumable(s); continue; }

    // Plant warnings (backup trigger): service when defect risk passes its warning level.
    const I = s.def.introduce;
    if (s.def.service && I && I.warnAt && ln.defectRate(s) > I.warnAt) { ln.service(s); continue; }

    if (tune) autoTuneCycle(s, ln.takt(), ln);
  }
}

// Speeds up stations slower than takt (within limits) and returns the rest to their design cycle.
function autoTuneCycle(s: Station, takt: number, ln: Line) {
  let want = s.ct0;
  if (s.ct0 * s.per > takt) want = Math.max(Math.ceil(s.ct0 * AUTO_MIN_CT), Math.floor(takt / s.per));
  if (want !== s.ct) {
    s.ct = want;
    ln.plant.log(`Auto: ${s.name} cycle time set to ${want} s`, '', ln);
  }
}