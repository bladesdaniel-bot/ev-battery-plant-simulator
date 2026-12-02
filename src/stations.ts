// Live station screens. Once a second the sim shares every station's state with the SPC monitor, which
// serves the associate station screens (http://localhost:8090/operator). Andon calls and defect reports
// made on those screens come back through the monitor as commands, which the sim picks up here.
const ST_SEND_MS = 1000, ST_CMD_MS = 1000;
let stLastSend = 0, stLastCmd = 0, stPausedUntil = 0;

// type andon, cancel or defect come from the station screens; type plant comes from the Line HMI, with
// action start, stop, estop, reset, target (value), clear, service or setpoint (station and value).
interface StationCommand { type: string; station: string; kind?: string; id?: number; by?: string; action?: string; value?: number; where?: string }

function stationSnapshot(p: Plant) {
  const key = (s: Station) => `${s.line.def.short}-${s.id}`;
  return {
    simTime: p.t, mode: p.mode, estopWhere: p.estopWhere, estopBy: p.estopBy, running, speed,
    estopLatched: p.estopLatched, estopStation: p.estopStation ? key(p.estopStation) : '',
    targetJPH: p.targetJPH, randomFaults: p.randomFaults,
    buffers: p.connections.map(c => {
      const t = p.station(c.toLine, c.toStation);
      return { id: c.id, label: c.label, from: p.byId[c.fromLine].def.short, to: key(t), count: t.buf.length, cap: t.qcap };
    }),
    lines: p.lines.map(ln => ({
      short: ln.def.short, name: ln.def.name, unit: ln.def.unitNames[ln.def.finalPrefix], target: ln.target(), takt: ln.takt(),
    })),
    stations: p.lines.flatMap(ln => ln.st.map(s => ({ s, ln }))).map(({ s, ln }, slot) => {
      const M = s.def.measure;
      return {
        key: key(s), line: ln.def.short, id: s.id, name: s.name, robot: !!s.def.robot,
        feeder: !!(ln.def.lanes[s.def.lane] && ln.def.lanes[s.def.lane].feeders),
        operator: s.operator, role: s.def.role || '',
        state: s.state, stateText: stateText(s), stateClass: stateClass(s), fault: s.fault,
        part: s.part ? s.part.id || '' : '', rework: !!(s.part && s.part.rw), awaitVision: s.awaitVision,
        prog: s.prog, ct: s.ct, ct0: s.ct0,
        done: s.done, hour: s.doneTimes.length, avg: s.done ? s.busy / s.done : null, fpy: s.done ? s.pass / s.done : null,
        measure: M ? { char: M.char, lsl: M.lsl, usl: M.usl, values: s.lastValues.slice(0, 4),
          target: M.target, setpoint: s.setpoint != null ? s.setpoint : M.target, trend: s.lastValues.slice() } : null,
        // For the Line HMI: what is waiting, line-side stock, consumables, service and where parts go next
        queue: s.buf.length, qcap: s.qcap, rwq: s.rwq.length, planned: s.planned, warned: s.warned,
        outTo: s.def.out.to ? `${ln.def.short}-${s.def.out.to}` : '', outComp: s.def.out.comp || '',
        ship: !!s.def.out.ship, export: s.def.out.export || '', head: !!(s.def.src && s.def.src.head),
        vision: !!s.def.vision, service: s.def.service ? s.def.service.label : '', risk: s.def.introduce ? ln.defectRate(s) : null,
        stock: Object.keys(s.needs).map(k => ({ key: k, label: ln.def.components[k].label, have: s.comps[k], cap: ln.def.components[k].cap, need: s.needs[k] })),
        consumable: s.def.consumable ? { label: s.def.consumable.label, level: s.level, capacity: s.def.consumable.capacity, warnAt: s.def.consumable.warnAt } : null,
        faultWhy: s.faultWhy, faultIO: s.faultIO, guard: s.guard, guardAt: s.guard ? s.guardAt : null,
        io: stationIO(p, s, slot), // sensors, actuators and the step of the station's sequence
      };
    }),
    andons: p.andons.map(a => ({ id: a.id, station: key(a.station), kind: a.kind, by: a.by, since: a.since, ackAt: a.ackAt, ackBy: a.ackBy })),
    holds: p.holds.map(h => ({ part: h.part.id || '', station: key(h.from), since: h.since })),
    messages: p.logs.filter(e => e.kind).slice(0, 12).map(e => ({ t: e.t, msg: e.msg, kind: e.kind, line: e.line || '' })),
  };
}

function applyStationCommand(p: Plant, c: StationCommand) {
  const [short, id] = String(c.station || '').split('-');
  const ln = p.lines.find(l => l.def.short === short), s = ln && ln.byId[id];
  if (c.type === 'plant') { applyPlantCommand(p, c, s); return; }
  // The E-stop button at a station: released and reset there, from that station's screen.
  if (c.type === 'estop') {
    if (!s || p.estopStation !== s) return;
    if (c.action === 'release') p.releaseEStop(c.by || s.operator);
    else if (c.action === 'reset') p.resetEStop(c.by || s.operator);
    return;
  }
  if (!s) return;
  const by = c.by || s.operator;
  if (c.type === 'andon' && ANDON_LABEL[c.kind]) p.callAndon(s, c.kind as AndonKind, by);
  else if (c.type === 'cancel') {
    const a = p.andons.find(x => x.station === s && x.kind === c.kind && x.ackAt == null);
    if (a) p.closeAndon(a, `${by} (cancelled)`);
  } else if (c.type === 'defect') {
    if (!p.reportDefect(s, by)) p.log(`Defect report from ${s.name} not taken: no module in the station right now`, 'warn', s.line);
  }
}

// Called on every tick of the plant clock (ui.ts), so it keeps going when the sim tab is in the background.
function stationTick(p: Plant) {
  const now = Date.now();
  if (now < stPausedUntil) return;
  const fail = () => { stPausedUntil = Date.now() + SPC_RETRY_MS; };
  if (now - stLastSend >= ST_SEND_MS) {
    stLastSend = now;
    fetch(SPC_BASE + '/stations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(stationSnapshot(p)) })
      .catch(fail);
  }
  if (now - stLastCmd >= ST_CMD_MS) {
    stLastCmd = now;
    fetch(SPC_BASE + '/commands')
      .then((r): Promise<StationCommand[]> => r.ok ? r.json() : Promise.resolve([]))
      .then((cmds: StationCommand[]) => { for (const c of cmds || []) applyStationCommand(p, c); if (cmds && cmds.length) refresh(); })
      .catch(fail);
  }
}

// Supervisor commands from the Line HMI (http://localhost:8090/hmi).
function applyPlantCommand(p: Plant, c: StationCommand, s: Station) {
  const by = c.by || 'Line HMI';
  switch (c.action) {
    case 'start': p.startAll(); break;
    case 'stop': p.controlledStop(); break;
    case 'estop': p.eStop(c.where || (s ? `${s.line.def.short} ${s.name}` : 'Line HMI'), by, '', s || null); break;
    // The HMI can only release and reset its own E-stop. A station's button is released and reset at the station.
    case 'release':
      if (p.estopStation) p.log(`Release refused from the Line HMI: the E-stop button at ${p.estopWhere} has to be released at that station`, 'warn');
      else p.releaseEStop(by);
      break;
    case 'reset':
      if (p.estopStation) p.log(`Reset refused from the Line HMI: reset the E-stop at ${p.estopWhere}, at that station`, 'warn');
      else p.resetEStop(by);
      break;
    case 'target':
      if (typeof c.value === 'number') { p.setTarget(c.value); syncTargetSlider(p); }
      break;
    case 'clear': if (s) s.line.clearFault(s); break;
    case 'guardreset': if (s) p.resetGuard(s, by); break; // robot cell: light curtain cleared, reset at the cell
    case 'service': if (s && s.def.service && !(s.fault > 0)) s.line.service(s); break;
    case 'setpoint':
      if (s && typeof c.value === 'number' && !p.setSetpoint(s, c.value)) p.log(`Setpoint ${c.value} for ${s.name} not taken: outside its spec limits`, 'warn', s.line);
      break;
  }
}

// Keeps the sim's own target slider in step when the target is changed from the Line HMI.
function syncTargetSlider(p: Plant) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('target') as HTMLInputElement, out = document.getElementById('targetOut'), takt = document.getElementById('taktOut');
  if (el) el.value = String(p.targetJPH);
  if (out) out.textContent = String(p.targetJPH);
  if (takt) takt.textContent = `takt ${p.takt().toFixed(1)} s`;
}
