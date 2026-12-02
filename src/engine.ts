// Line simulator engine: config-driven stations, lines, and a plant that links lines together.
// Deterministic fixed-step simulation (call plant.step(dt) with simulated seconds).

type Dict<T> = Record<string, T>;

interface CompDef { label: string; cap: number }
interface OutDef { to?: string; comp?: string; ship?: boolean; export?: string }
interface IntroduceDef { tag: string; rate: number; wearPerCycle?: number; firstPassOnly?: boolean; warnAt?: number; warnMsg?: string }
interface InspectDef { tag: string; reworkTo?: string; reworkShare: number; reworkMsg?: string; scrapMsg: string }
interface TimerCheckDef { timer: string; limit: number; reworkTo: string; msg: string }
interface ConsumableDef { label: string; capacity: number; perCycle: number; changeTime: number; warnAt: number }
interface ServiceDef { label: string; stop: number; doneMsg: string }
interface SupplyDelayDef { every: number; min: number; max: number; msg: string } // outside supplier runs late now and then
interface MeasureDef { char: string; target: number; sigma: number; wearDrift?: number; lowLevelDrift?: number; lsl?: number; usl?: number }
// tag: the defect this camera can see. gate: the station holds each part for the AI verdict:
// REJECT goes back to rejectTo for rework, REVIEW goes on quality hold, PASS goes on.
interface VisionDef { label: string; tag?: string; gate?: { rejectTo: string } }

interface StationDef {
  id: string; lane: number; name: string; ct: number; robot?: boolean; role?: string;
  src?: { prefix?: string; head?: boolean }; // creates new parts (prefix = tracked unit, none = anonymous component; head = starts new work for the plant, held during a controlled stop)
  needs?: Dict<number>;               // components consumed per cycle
  per?: number;                       // parts this station must make per finished unit
  out: OutDef;
  introduce?: IntroduceDef;           // may add a defect tag to the part
  inspect?: InspectDef;               // detects a defect tag, then rework or scrap
  startTimer?: string;                // stamps a timer on the part (e.g. adhesive dispensed)
  checkTimer?: TimerCheckDef;         // part must arrive before the timer limit
  consumable?: ConsumableDef;         // e.g. adhesive drum
  service?: ServiceDef;               // e.g. clean laser optics (resets wear)
  measure?: MeasureDef;               // reports a measured value each cycle (for SPC)
  vision?: VisionDef;                 // vision camera: reports each finished part to the inspector
  supplyDelay?: SupplyDelayDef;       // random late deliveries (with random faults on): a planned stop with no parts
}
interface LaneDef { name: string; note: string; feeders?: boolean }
interface LineDef {
  id: string; short: string; name: string; unitNames: Dict<string>; finalPrefix: string; idealCycle: number;
  perUnit?: number; // how many of this line's units go into one finished vehicle (Line 1: 4 modules)
  components: Dict<CompDef>; lanes: LaneDef[]; stations: StationDef[];
}
interface ConnectionDef { id: string; label: string; fromLine: string; toLine: string; toStation: string; capacity: number }

type Route = 'next' | 'scrap' | 'rework' | 'ship' | 'export' | 'hold';
type PlantMode = 'running' | 'stopping' | 'stopped' | 'estop';
type RunState = 'running' | 'starved' | 'blocked' | 'faulted';
interface Part {
  id?: string; tags: Dict<boolean>; timers: Dict<number>; installed: Dict<boolean>;
  rw?: boolean; route?: Route | null; back?: string; msg?: string;
}
interface LogEntry { t: number; msg: string; kind: string; line?: string }
interface MeasurementEvent { station: string; characteristic: string; value: number; simTime: number }
interface VisionEvent { station: string; part: string; simTime: number; defect: boolean; gated: boolean }
interface Hold { part: Part; line: Line; from: Station; since: number }
// Andon: a call for help from a station. Someone acknowledges it (on their way), then resolves it.
type AndonKind = 'maintenance' | 'quality' | 'material' | 'teamlead';
const ANDON_LABEL: Dict<string> = { maintenance: 'Maintenance', quality: 'Quality', material: 'Material', teamlead: 'Team lead' };
const ANDON_RESPONDER: Dict<string> = { maintenance: 'Maintenance tech', quality: 'Quality tech', material: 'Material handler', teamlead: 'Team lead' };
interface Andon { id: number; line: Line; station: Station; kind: AndonKind; by: string; since: number; ackAt: number; ackBy: string }

const QUEUE_CAP = 6, REWORK_CAP = 3;
const VISION_MAX_WAIT = 600; // sim seconds a gate waits for a verdict before passing the part uninspected
const DRIFT_RATE = 0.08;   // hidden drift, in sigmas per cycle
const PURGE_STOP = 45;     // seconds for the crew to correct a drifting station with no service action
const ESTOP_EVERY = 4 * 3600; // random E-stops: about one every 4 hours of running, at a random station
const GUARD_EVERY = 8 * 3600; // robot cells: a light curtain broken about once every 8 hours of running, per cell
// Breakdowns, as the PLC sees them: what went wrong and the input that never came on. robot: robot cells only.
const IO_FAULTS: { why: string; io: string; robot?: boolean; manual?: boolean }[] = [
  { why: 'clamp did not reach extended in 2.0 s', io: 'Clamp_Extended' },
  { why: 'stop gate did not drop, the part cannot leave', io: 'Gate_Down' },
  { why: 'part present eye blocked with no part expected', io: 'PE1_PartPresent' },
  { why: 'robot servo fault', io: 'Robot_CycleDone', robot: true },
  { why: 'tool fault, cycle not completed', io: 'Tool_OK', manual: true },
];
// Made-up operators. Each one covers two neighbouring stations, assigned in order down the lines.
const OPERATORS = ['R. Ortiz', 'K. Nguyen', 'M. Patel', 'J. Whitaker', 'S. Kowalski', 'A. Delgado', 'T. Brooks', 'L. Chen',
  'D. Okafor', 'B. Lindqvist', 'C. Ramirez', 'E. Hughes', 'F. Yamamoto', 'G. Mensah', 'H. Novak', 'I. Castillo',
  'N. Farah', 'P. Gallagher', 'Q. Ibarra', 'V. Sorensen'];
const SUPERVISOR = 'Shift supervisor';

class Station {
  part: Part = null; prog = 0; state: RunState = 'starved'; reason = 'main';
  fault = 0; planned = false; faultT = 0; plannedT = 0; busy = 0; starvedT = 0; blockedT = 0;
  starvedBy: Dict<number> = {}; done = 0; pass = 0; defects = 0;
  doneTimes: number[] = []; lastValues: number[] = []; // for the station screens: cycles in the last hour, recent readings
  buf: Part[] = []; rwq: Part[] = []; comps: Dict<number> = {}; qcap = QUEUE_CAP;
  wear = 0; warned = false; level = 0; ct: number; ct0: number; per: number; needs: Dict<number>;
  operator = '';
  awaitVision = false; visionVerdict: string = null; visionWait = 0; pendingRoute: Route = null; // vision gate
  drift = 0; driftRate = 0; // hidden process drift: only visible in measurements
  setpoint: number = null; // measured stations: target set from the Line HMI (null = the design target)
  faultWhy = ''; faultIO = '';  // breakdowns: what failed, and the input (sensor) that never came on (see io.ts)
  guard = false; guardAt = 0;   // robot cells: light curtain broken, robot in safe stop until reset at the cell
  constructor(public def: StationDef, public line: Line) {
    this.ct = this.ct0 = def.ct; this.per = def.per || 1; this.needs = def.needs || {};
    for (const k in this.needs) this.comps[k] = 0;
    if (def.consumable) this.level = def.consumable.capacity;
  }
  get id() { return this.def.id; }
  get name() { return this.def.name; }
  get effCycle() { return this.ct * this.per; }
  get installKey() { return this.line.def.id + ':' + this.def.id; }
}

class Line {
  st: Station[]; byId: Dict<Station> = {};
  good = 0; fp = 0; scrap = 0; unitScrap = 0; rework = 0; outTimes: number[] = []; counters: Dict<number> = {};
  constructor(public def: LineDef, public plant: Plant) {
    this.st = def.stations.map(d => new Station(d, this));
    this.st.forEach(s => this.byId[s.id] = s);
  }
  // This line's own target and takt: the plant target in vehicles/hr, times the units each vehicle needs.
  target() { return this.plant.targetJPH * (this.def.perUnit || 1); }
  takt() { return 3600 / this.target(); }
  unitName(p: Part) { const pre = (p.id || '')[0]; return `${this.def.unitNames[pre] || 'Unit'} ${p.id}`; }
  reasonLabel(s: Station, r: string) {
    if (r === 'main') return null;
    if (r === 'stopped') return 'controlled stop';
    if (r === 'consumable') return s.def.consumable.label.toLowerCase();
    return this.def.components[r].label.toLowerCase();
  }

  // io: for a breakdown, the input that never came on (shown on the Line HMI's I/O table).
  fault(s: Station, dur: number, planned: boolean, why?: string, io = '') {
    s.fault = dur; s.planned = planned; s.faultWhy = planned ? '' : why || ''; s.faultIO = planned ? '' : io;
    if (planned) this.plant.log(`${s.name}: ${why || 'planned stop'}, ${fmtDur(dur)}`, '', this);
    else this.plant.log(`${s.name} faulted${why ? ': ' + why : ''}, about ${fmtDur(dur)} to recover`, 'alarm', this);
  }
  // A breakdown picked from the ones this station can have (clamp, gate, eye, robot or tool).
  ioFault(s: Station, dur: number) {
    const list = IO_FAULTS.filter(f => (!f.robot || s.def.robot) && (!f.manual || !s.def.robot));
    const f = list[Math.floor(this.plant.rand() * list.length) % list.length];
    this.fault(s, dur, false, f.why, f.io);
  }
  clearFault(s: Station) { if (s.fault > 0) { s.fault = 0; s.faultWhy = ''; s.faultIO = ''; this.plant.log(`${s.name} fault cleared by operator`, '', this); } }
  service(s: Station) {
    if (!s.def.service) return;
    s.wear = 0; s.warned = false; s.drift = 0; s.driftRate = 0;
    this.plant.log(s.def.service.doneMsg, '', this);
    this.fault(s, s.def.service.stop, true, s.def.service.label.toLowerCase());
  }
  changeConsumable(s: Station) {
    const c = s.def.consumable; if (!c) return;
    s.level = c.capacity; s.warned = false;
    this.fault(s, c.changeTime, true, `tech changing ${c.label.toLowerCase()}`);
  }
  defectRate(s: Station) { const I = s.def.introduce; return I ? I.rate + s.wear * (I.wearPerCycle || 0) : 0; }

  // Starts a silent process drift. No fault, no alarm: only the station's measurements change.
  injectDrift(s: Station) {
    if (!s.def.measure) return;
    s.driftRate = DRIFT_RATE;
    this.plant.log(`Hidden drift started at ${s.name}. No alarm, only SPC can see it.`, '', this);
  }
  // The crew's fix for a drifting station: its service action if it has one, otherwise a purge stop.
  correctDrift(s: Station) {
    if (s.def.service) { this.service(s); return; }
    s.drift = 0; s.driftRate = 0;
    this.fault(s, PURGE_STOP, true, 'crew purging and recalibrating');
  }

  private canStart(s: Station): string | null {
    if (s.def.src && s.def.src.head && !s.rwq.length && this.plant.mode !== 'running') return 'stopped';
    const next = s.rwq[0] || (s.def.src ? null : s.buf[0]);
    if (!next && !s.def.src) return 'main';
    if (s.def.consumable && s.level < s.def.consumable.perCycle) return 'consumable';
    if (!(next && next.installed[s.installKey])) for (const k in s.needs) if (s.comps[k] < s.needs[k]) return k;
    return null;
  }
  private start(s: Station) {
    const P = this.plant;
    let p: Part;
    if (s.rwq.length) p = s.rwq.shift();
    else if (s.def.src) {
      const pre = s.def.src.prefix;
      p = { tags: {}, timers: {}, installed: {} };
      if (pre) { this.counters[pre] = (this.counters[pre] || 0) + 1; p.id = pre + this.counters[pre]; }
    } else p = s.buf.shift();
    s.part = p; s.prog = 0;
    const tc = s.def.checkTimer;
    if (tc && p.timers[tc.timer] != null && P.t - p.timers[tc.timer] > tc.limit) {
      s.done++; p.route = 'rework'; p.back = tc.reworkTo;
      p.msg = `${tc.msg} (${fmtDur(P.t - p.timers[tc.timer])} old), sent back to ${this.byId[tc.reworkTo].name}`;
      return;
    }
    if (!p.installed[s.installKey]) {
      for (const k in s.needs) s.comps[k] -= s.needs[k];
      if (Object.keys(s.needs).length) p.installed[s.installKey] = true;
    }
  }
  private decide(s: Station) {
    const P = this.plant, d = s.def, p = s.part;
    s.done++; p.route = 'next';
    s.doneTimes.push(P.t);
    while (s.doneTimes.length && s.doneTimes[0] < P.t - 3600) s.doneTimes.shift();
    const I = d.introduce;
    if (I && !(I.firstPassOnly && p.rw)) {
      if (I.wearPerCycle) s.wear++;
      if (P.rand() < this.defectRate(s)) { p.tags[I.tag] = true; s.defects++; }
      if (I.warnAt && !s.warned && this.defectRate(s) > I.warnAt) { s.warned = true; P.log(I.warnMsg, 'warn', this); }
    }
    const M = d.measure;
    if (M) s.drift += s.driftRate;
    if (M && P.onMeasure) {
      let mean = (s.setpoint != null ? s.setpoint : M.target) + s.wear * (M.wearDrift || 0) + s.drift * M.sigma;
      if (M.lowLevelDrift && d.consumable) mean += M.lowLevelDrift * (1 - s.level / d.consumable.capacity);
      const noise = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
      const value = Math.round((mean + noise * M.sigma) * 1000) / 1000;
      P.onMeasure({ station: `${this.def.short}-${d.id}`, characteristic: M.char, value, simTime: P.t });
      s.lastValues.unshift(value); if (s.lastValues.length > 40) s.lastValues.pop(); // 40 for the Line HMI trends
    }
    const X = d.inspect;
    if (X && p.tags[X.tag]) {
      if (X.reworkTo && P.rand() < X.reworkShare) { p.route = 'rework'; p.back = X.reworkTo; p.msg = X.reworkMsg; }
      else { p.route = 'scrap'; p.msg = X.scrapMsg; }
    }
    if (d.startTimer) p.timers[d.startTimer] = P.t;
    const c = d.consumable;
    if (c) {
      s.level -= c.perCycle;
      if (!s.warned && s.level <= c.capacity * c.warnAt) { s.warned = true; P.log(`${c.label} below ${Math.round(c.warnAt * 100)}%. Plan a change.`, 'warn', this); }
      if (s.level < c.perCycle) P.log(`${c.label} empty. ${s.name} stopped until a tech changes it.`, 'alarm', this);
    }
    if (p.route === 'next') {
      if (d.out.ship) p.route = 'ship';
      else if (d.out.export) p.route = 'export';
      s.pass++;
    }
    if (d.vision && P.onVision) {
      const gated = !!d.vision.gate;
      // A gate holds the part until the verdict arrives (deliverVision), then routes it.
      if (gated) { s.pendingRoute = p.route; p.route = null; s.awaitVision = true; s.visionVerdict = null; s.visionWait = 0; }
      const ok = P.onVision({ station: `${this.def.short}-${d.id}`, part: p.id || '', simTime: P.t, defect: !!(d.vision.tag && p.tags[d.vision.tag]), gated });
      if (gated && ok === false) { s.awaitVision = false; p.route = s.pendingRoute; } // inspector offline: pass uninspected
    }
  }
  // Routes the part at a vision gate once its verdict is in (or the wait ran out).
  private applyVision(s: Station) {
    const p = s.part, v = s.visionVerdict, G = s.def.vision.gate;
    s.awaitVision = false; s.visionVerdict = null;
    if (v === 'REJECT') { p.route = 'rework'; p.back = G.rejectTo; p.msg = `vision REJECT, sent back to ${this.byId[G.rejectTo].name}`; s.pass--; }
    else if (v === 'REVIEW') { p.route = 'hold'; s.pass--; }
    else p.route = s.pendingRoute || 'next';
  }
  private recordOut(p: Part) { this.good++; if (!p.rw) this.fp++; this.outTimes.push(this.plant.t); }
  private move(s: Station): boolean {
    const P = this.plant, p = s.part, d = s.def;
    switch (p.route) {
      case 'scrap':
        this.scrap++; if ((p.id || '')[0] === this.def.finalPrefix) this.unitScrap++;
        P.log(`${this.unitName(p)} scrapped at ${s.name}: ${p.msg}`, 'warn', this); return true;
      case 'ship': this.recordOut(p); return true;
      case 'export': {
        const c = P.connection(d.out.export);
        if (!c) { this.recordOut(p); return true; } // not connected (line run on its own): ship it
        const t = P.station(c.toLine, c.toStation);
        if (t.buf.length >= t.qcap) return false;
        this.recordOut(p); p.route = null; p.rw = false; t.buf.push(p); return true;
      }
      case 'hold':
        P.holds.push({ part: p, line: this, from: s, since: P.t });
        P.log(`${this.unitName(p)} on quality hold: vision REVIEW at ${s.name}`, 'warn', this); return true;
      case 'rework': {
        const t = this.byId[p.back];
        if (t.rwq.length >= REWORK_CAP) return false;
        P.log(`${this.unitName(p)} failed ${s.name}: ${p.msg}`, '', this);
        p.rw = true; p.tags = {}; p.route = null; t.rwq.push(p); this.rework++; return true;
      }
      default: {
        const t = this.byId[d.out.to];
        if (d.out.comp) {
          if (t.comps[d.out.comp] >= this.def.components[d.out.comp].cap) return false;
          t.comps[d.out.comp]++; return true;
        }
        if (t.buf.length >= t.qcap) return false;
        p.route = null; t.buf.push(p); return true;
      }
    }
  }
  step(dt: number) {
    const P = this.plant;
    for (let i = this.st.length - 1; i >= 0; i--) {
      const s = this.st[i];
      if (s.fault > 0) {
        s.fault -= dt;
        if (s.planned) s.plannedT += dt; else s.faultT += dt;
        s.state = 'faulted';
        if (s.fault <= 0) { s.fault = 0; s.faultWhy = ''; s.faultIO = ''; P.log(`${s.name} back in auto`, '', this); }
        continue;
      }
      if (s.guard) { s.state = 'faulted'; s.planned = false; s.faultT += dt; continue; } // robot cell in safe stop
      if (s.awaitVision) {
        s.visionWait += dt; s.state = 'running'; s.busy += dt;
        if (s.visionVerdict == null && s.visionWait < VISION_MAX_WAIT) continue;
        this.applyVision(s);
      }
      if (s.part && s.part.route) {
        if (this.move(s)) { s.part = null; s.prog = 0; }
        else { s.state = 'blocked'; s.blockedT += dt; continue; }
      }
      if (!s.part) {
        const why = this.canStart(s);
        if (why) { s.state = 'starved'; s.reason = why; s.starvedT += dt; s.starvedBy[why] = (s.starvedBy[why] || 0) + dt; continue; }
        this.start(s);
      }
      s.state = 'running'; s.busy += dt; s.prog += dt;
      if (s.prog >= s.ct && !s.part.route) this.decide(s);
      if (P.randomFaults && P.rand() < dt / 9000) this.ioFault(s, 60 + P.rand() * 240);
      if (s.def.robot && P.randomEStops && P.rand() < dt / GUARD_EVERY) P.tripGuard(s); // like E-stops: needs a person to reset
      const D = s.def.supplyDelay;
      if (D && P.randomFaults && P.rand() < dt / D.every) this.fault(s, D.min + P.rand() * (D.max - D.min), true, D.msg);
    }
    const cut = P.t - 3600;
    while (this.outTimes.length && this.outTimes[0] < cut) this.outTimes.shift();
  }

  // ---- metrics ----
  oee(s: Station) {
    const t = this.plant.t || 1, up = Math.max(0, t - s.faultT - s.plannedT);
    const A = up / t, Pf = up > 0 ? Math.min(1, s.done * s.ct0 / up) : 0;
    let Q = 1;
    if (s.done) {
      if (s.def.inspect) Q = s.pass / s.done;
      else if (s.def.introduce && s.def.introduce.wearPerCycle) Q = Math.max(0, 1 - s.defects / s.done);
    }
    return { A, P: Pf, Q, O: A * Pf * Q };
  }
  jph() { const t = this.plant.t; return t < 600 ? null : this.outTimes.length * 3600 / Math.min(t, 3600); }
  fpy() { const n = this.good + this.unitScrap; return n ? this.fp / n : null; }
  lineOee() { const t = this.plant.t; return t > 60 ? Math.min(1, this.good * this.def.idealCycle / t) : null; }
  wip() { return this.st.reduce((a, s) => a + s.buf.length + s.rwq.length + (s.part && s.part.id ? 1 : 0), 0); }
}

class Plant {
  t = 0; lines: Line[]; byId: Dict<Line> = {}; logs: LogEntry[] = []; logVersion = 0;
  randomFaults = true; targetJPH = 25;
  mode: PlantMode = 'running'; estopAt: number = null; idleT = 0;
  estopWhere = ''; estopBy = ''; randomEStops = false;
  // E-stop reset, like a real safety circuit: the button latches when pressed and has to be pulled back out
  // at that button (release), then the blue Reset is pressed there (reset). estopStation: the station whose
  // button was hit, or null for the supervisor console / Line HMI.
  estopStation: Station = null; estopLatched = false; estopWhy = '';
  rand: () => number = Math.random;
  onMeasure: ((m: MeasurementEvent) => void) | null = null; // set by the UI to forward readings to the SPC monitor
  onVision: ((v: VisionEvent) => boolean | void) | null = null; // set by the UI to send parts to the vision inspector; false = not inspected
  holds: Hold[] = []; // parts on quality hold, waiting for a person
  andons: Andon[] = []; andonSeq = 0;

  // An associate calls for help from their station. One open call per kind per station.
  callAndon(s: Station, kind: AndonKind, by = s.operator) {
    if (!ANDON_LABEL[kind] || this.andons.some(a => a.station === s && a.kind === kind)) return null;
    const a: Andon = { id: ++this.andonSeq, line: s.line, station: s, kind, by, since: this.t, ackAt: null, ackBy: '' };
    this.andons.push(a);
    this.log(`Andon at ${s.name}: ${ANDON_LABEL[kind]} called by ${by}`, 'warn', s.line);
    return a;
  }
  ackAndon(a: Andon, by = ANDON_RESPONDER[a.kind]) {
    if (a.ackAt != null) return;
    a.ackAt = this.t; a.ackBy = by;
    this.log(`${ANDON_LABEL[a.kind]} andon at ${a.station.name} acknowledged by ${by}`, '', a.line);
  }
  closeAndon(a: Andon, by = ANDON_RESPONDER[a.kind]) {
    const i = this.andons.indexOf(a); if (i < 0) return;
    this.andons.splice(i, 1);
    this.log(`${ANDON_LABEL[a.kind]} andon at ${a.station.name} resolved by ${by}`, '', a.line);
  }
  // An associate reports a defect on the part in their station: it goes on quality hold and Quality is called.
  reportDefect(s: Station, by = s.operator) {
    const p = s.part;
    if (!p || !p.id || p.route || s.awaitVision || !s.def.out.to) return false;
    s.part = null; s.prog = 0;
    this.holds.push({ part: p, line: s.line, from: s, since: this.t });
    this.log(`${s.line.unitName(p)} put on quality hold at ${s.name}: defect reported by ${by}`, 'warn', s.line);
    this.callAndon(s, 'quality', by);
    return true;
  }

  // The vision inspector's verdict for the part waiting at a gate ("L1-vision", "M30", "PASS").
  deliverVision(station: string, partId: string, verdict: string) {
    const [short, id] = station.split('-'), ln = this.lines.find(l => l.def.short === short), s = ln && ln.byId[id];
    if (s && s.awaitVision && s.part && (s.part.id || '') === partId) s.visionVerdict = verdict;
  }
  // A person decides a held part: release it on down the line, or send it back for rework.
  decideHold(h: Hold, release: boolean, by = 'Quality tech') {
    const ln = h.line, p = h.part, G = h.from.def.vision && h.from.def.vision.gate;
    const t = release ? ln.byId[h.from.def.out.to] : ln.byId[G ? G.rejectTo : h.from.id];
    if (!t || t.rwq.length >= REWORK_CAP) return false; // no room yet, try again shortly
    if (!release) { p.rw = true; p.tags = {}; ln.rework++; }
    p.route = null; t.rwq.push(p);
    this.holds.splice(this.holds.indexOf(h), 1);
    this.log(`${ln.unitName(p)} ${release ? 'released from hold' : 'sent from hold to ' + t.name + ' for rework'} by ${by}`, '', ln);
    return true;
  }
  constructor(defs: LineDef[], public connections: ConnectionDef[] = []) {
    this.lines = defs.map(d => new Line(d, this));
    this.lines.forEach(l => this.byId[l.def.id] = l);
    connections.forEach(c => { this.station(c.toLine, c.toStation).qcap = c.capacity; });
    let i = 0;
    for (const l of this.lines) for (const s of l.st) s.operator = OPERATORS[Math.floor(i++ / 2) % OPERATORS.length];
  }
  station(line: string, id: string) { return this.byId[line].byId[id]; }
  connection(id: string) { return this.connections.find(c => c.id === id); }
  takt() { return 3600 / this.targetJPH; }
  // Supervisor setpoints from the Line HMI. Target is clamped to the slider's range, a measured station's
  // setpoint to its spec limits.
  setTarget(v: number) {
    const t = Math.round(Math.min(40, Math.max(15, v)));
    if (t === this.targetJPH) return;
    this.targetJPH = t; this.log(`Target changed to ${t}/hr`);
  }
  setSetpoint(s: Station, v: number) {
    const M = s.def.measure; if (!M || !isFinite(v)) return false;
    const lo = M.lsl != null ? M.lsl : -Infinity, hi = M.usl != null ? M.usl : Infinity;
    if (v < lo || v > hi) return false;
    s.setpoint = v; this.log(`${s.name} setpoint changed to ${v} (design ${M.target})`, '', s.line);
    return true;
  }
  log(msg: string, kind = '', line?: Line) {
    this.logs.unshift({ t: this.t, msg, kind, line: line ? line.def.short : undefined });
    if (this.logs.length > 80) this.logs.pop();
    this.logVersion++;
  }
  // Plant control, like a supervisor's Start all, Controlled stop and E-stop buttons.
  // running: normal. stopping: no new work starts, work in process finishes. stopped: idle.
  // estop: everything halts at once. The button stays latched (pushed in) until someone releases it at
  // that button, then the blue Reset is pressed there. Only then can Start all bring the lines back.
  // where: the E-stop button that was hit; by: the operator at it (kept for the crew's log, not shown);
  // station: that button's station (null for the supervisor console or the Line HMI).
  eStop(where = 'Supervisor console', by = SUPERVISOR, why = '', station: Station = null) {
    if (this.mode === 'estop') return;
    this.mode = 'estop'; this.estopAt = this.t; this.estopWhere = where; this.estopBy = by;
    this.estopStation = station; this.estopLatched = true; this.estopWhy = why;
    this.log(`E-STOP at ${where}${why ? ` (${why})` : ''}. All lines stopped.`, 'alarm'); // the safety circuit knows which button, not who
  }
  // Robot cells: someone breaks the light curtain (or opens the door). Only that cell stops, in safe stop.
  // Not an E-stop: the rest of the line runs until it starves or backs up. Reset at the cell.
  tripGuard(s: Station, why = 'light curtain broken') {
    if (!s.def.robot || s.guard || s.fault > 0) return false;
    s.guard = true; s.guardAt = this.t;
    this.log(`${s.name}: ${why}. Robot in safe stop, the rest of the line keeps running. Reset at the cell.`, 'alarm', s.line);
    return true;
  }
  resetGuard(s: Station, by = 'Team lead') {
    if (!s.guard) return false;
    s.guard = false;
    this.log(`${s.name}: cell guard reset by ${by}, robot back in auto`, '', s.line);
    return true;
  }
  // Step 1: pull the latched button back out. It has to be done at that button.
  releaseEStop(by = 'Team lead') {
    if (this.mode !== 'estop' || !this.estopLatched) return false;
    this.estopLatched = false;
    this.log(`E-stop button at ${this.estopWhere} released by ${by}. Press Reset there to reset the safety circuit.`, 'warn');
    return true;
  }
  // Step 2: the blue Reset resets the safety circuit. Refused while the button is still pushed in.
  // Lines stay stopped: a reset never restarts anything by itself.
  resetEStop(by = 'Team lead') {
    if (this.mode !== 'estop') return false;
    if (this.estopLatched) { this.log(`Reset refused: the E-stop button at ${this.estopWhere} is still pushed in. Release it first.`, 'warn'); return false; }
    this.mode = 'stopped';
    this.log(`Safety circuit reset at ${this.estopWhere} by ${by}. Lines stay stopped until Start all.`, 'warn');
    return true;
  }
  controlledStop() {
    if (this.mode !== 'running') return;
    this.mode = 'stopping'; this.idleT = 0;
    this.log('Controlled stop: no new modules or packs started, lines finishing work in process.', 'warn');
  }
  startAll() {
    if (this.mode === 'estop' || this.mode === 'running') return;
    if (this.estopAt != null) // downtime record, like a reason code on the shift log
      this.log(`Downtime logged: E-stop at ${this.estopWhere}${this.estopWhy ? ` (${this.estopWhy})` : ''}, lines down ${fmtDur(this.t - this.estopAt)}.`);
    this.mode = 'running'; this.estopAt = null; this.estopWhere = ''; this.estopBy = '';
    this.estopStation = null; this.estopLatched = false; this.estopWhy = '';
    this.log('All lines started.');
  }
  step(dt: number) {
    this.t += dt;
    if (this.mode === 'estop' || this.mode === 'stopped') return;
    for (let i = this.lines.length - 1; i >= 0; i--) this.lines[i].step(dt); // downstream first
    if (this.randomEStops && this.mode === 'running' && this.rand() < dt / ESTOP_EVERY) {
      const all = this.lines.flatMap(l => l.st), s = all[Math.floor(this.rand() * all.length)];
      this.eStop(`${s.line.def.short} ${s.name}`, s.operator, 'pulled to clear a jam', s);
    }
    if (this.mode === 'stopping') {
      // Done once nothing has worked for a minute and no faulted station is still holding a part.
      const busy = this.lines.some(l => l.st.some(s => s.state === 'running' || (s.state === 'faulted' && s.part)));
      this.idleT = busy ? 0 : this.idleT + dt;
      if (this.idleT >= 60) { this.mode = 'stopped'; this.log('Controlled stop complete. Work in process finished.'); }
    }
  }
}

function fmt(t: number) { t = Math.max(0, Math.floor(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60; return [h, m, s].map(n => String(n).padStart(2, '0')).join(':'); }
function fmtDur(s: number) { s = Math.round(s); return s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ' ' + (s % 60) + ' s' : ''}` : `${s} s`; }
function pct(x: number) { return (x * 100).toFixed(1) + '%'; }