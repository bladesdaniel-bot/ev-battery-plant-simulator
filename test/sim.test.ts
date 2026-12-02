// Headless checks: Line 1 alone, Line 1 into a stub Line 2, then the full plant (modules into vehicles).
declare const process: { exit(n: number): void };
declare const console: { log(...a: unknown[]): void };

function seeded(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
// The test tech changes any empty tote right away, so long runs keep going.
function tech(p: Plant) { for (const l of p.lines) for (const s of l.st) { const c = s.def.consumable; if (c && s.level < c.perCycle && !(s.fault > 0)) l.changeConsumable(s); } }
function run(p: Plant, hours: number, withTech = true) { for (let i = 0; i < hours * 7200; i++) { p.step(0.5); if (withTech) tech(p); } }
let fails = 0;
function check(name: string, ok: boolean, info = '') { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${info}`); if (!ok) fails++; }

{
  const p = new Plant([LINE1]); p.rand = seeded(1); run(p, 4);
  const l = p.lines[0];
  check('line 1 produces modules', l.good > 400, `good=${l.good}`);
  check('weld rework loop does not deadlock', l.jph() > 100, `modules/hr=${l.jph().toFixed(1)}`);
}
{
  const L1 = JSON.parse(JSON.stringify(LINE1)) as LineDef;
  const L2: LineDef = {
    id: 'line2', short: 'L2', name: 'Line 2: Stub', unitNames: { M: 'Module' }, finalPrefix: 'M', idealCycle: 26,
    components: {}, lanes: [{ name: 'Stub', note: '' }],
    stations: [
      { id: 'mreceive', lane: 0, name: 'Receive', ct: 10, out: { to: 'out' } },
      { id: 'out', lane: 0, name: 'Ship', ct: 20, out: { ship: true } },
    ],
  };
  const p = new Plant([L1, L2], [{ id: 'l1-l2', label: 'Transfer', fromLine: 'line1', toLine: 'line2', toStation: 'mreceive', capacity: 16 }]);
  p.rand = seeded(3); run(p, 3);
  const [a, b] = p.lines;
  check('modules transfer from L1 to L2', b.good > 300, `L1 out=${a.good} L2 out=${b.good}`);
  check('L2 never receives more than L1 sent', b.good <= a.good);
  p.lines[1].fault(p.lines[1].byId.mreceive, 3600, false); run(p, 0.75); // 16-module buffer fills in ~8 min
  check('a stopped L2 backs up L1 (blocked)', a.byId.mout.blockedT > 60, `blocked=${a.byId.mout.blockedT.toFixed(0)}s`);
}
{
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(5); run(p, 4);
  const [a, b] = p.lines;
  check('Line 2 ships vehicles with Line 1 modules', b.good > 100, `L1 modules=${a.good} L2 vehicles=${b.good}`);
  check('every vehicle took four modules', b.good * 4 <= a.good, `${b.good} vehicles x 4 <= ${a.good} modules`);
  check('plant beats the 25 vehicles/hr target', b.jph() > 25, `vehicles/hr=${b.jph().toFixed(1)}`);
  check('coolant tote gets changed by the tech', b.byId.fill.plannedT > 0);
}
{
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(4); p.randomFaults = false; run(p, 3, false);
  const f = p.lines[1].byId.fill;
  check('empty coolant tote stops Coolant fill until a tech changes it', f.level === 0 && f.state === 'starved', `state=${f.state}`);
}
{
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(6); run(p, 12);
  check('the warehouse runs late now and then', p.logs.some(e => /warehouse delivery late/.test(e.msg)) || p.lines[1].byId.vreceive.plannedT > 0, `vehicle receive planned stop ${p.lines[1].byId.vreceive.plannedT.toFixed(0)}s`);
}
{
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(7); p.randomFaults = false; run(p, 1);
  const shipped = p.lines[1].good;
  p.eStop(); run(p, 0.5);
  check('E-stop halts every line', p.mode === 'estop' && p.lines[1].good === shipped && p.estopAt != null);
  p.startAll();
  check('Start all is refused until the E-stop is reset', p.mode === 'estop');
  check('Reset is refused while the E-stop button is still pushed in', !p.resetEStop() && p.mode === 'estop');
  check('the button can be released', p.releaseEStop() && !p.estopLatched && p.mode === 'estop');
  check('releasing the button alone does not restart anything', (run(p, 0.1), p.mode === 'estop' && p.lines[1].good === shipped));
  p.resetEStop(); run(p, 0.25);
  check('after reset the lines stay stopped', p.mode === 'stopped' && p.lines[1].good === shipped);
  p.startAll(); run(p, 1);
  check('Start all logs the E-stop downtime', p.logs.some(e => /Downtime logged: E-stop at Supervisor console/.test(e.msg)));
  check('lines run again after Start all', p.mode === 'running' && p.lines[1].good > shipped, `shipped ${shipped} -> ${p.lines[1].good}`);
  const modules = p.lines[0].counters.M, vehicles = p.lines[1].counters.V;
  p.controlledStop(); run(p, 2);
  check('controlled stop takes in no new cells or vehicles', p.lines[0].counters.M === modules && p.lines[1].counters.V === vehicles);
  check('controlled stop finishes and stops the plant', p.mode === 'stopped');
}
{
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(8); p.randomFaults = false; run(p, 0.5);
  const s = p.station('line2', 'fill');
  p.eStop(`L2 ${s.name}`, s.operator, '', s);
  check('a station E-stop records where and who', p.estopWhere === 'L2 Coolant fill' && p.estopBy === s.operator && s.operator !== '', `${p.estopWhere} by ${p.estopBy}`);
  check('a station E-stop latches at that station', p.estopStation === s && p.estopLatched);
  check('every station has an operator', p.lines.every(l => l.st.every(x => x.operator)));
  run(p, 0.1); autoEStop(p);
  check('auto crew resets an E-stop after checking the area', p.mode === 'running' && p.estopWhere === '');
}
{
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(9); p.randomEStops = true; let n = 0;
  for (let i = 0; i < 24 * 7200; i++) { p.step(0.5); if (p.mode === 'estop') { n++; p.releaseEStop(); p.resetEStop(); p.startAll(); } }
  check('random E-stops happen now and then', n >= 1 && n <= 20, `${n} in 24 h`);
}
{
  // Vision gate with a fake inspector: 1st module REJECT, 2nd REVIEW, the rest PASS.
  const p = new Plant([LINE1]); p.rand = seeded(10); p.randomFaults = false; let n = 0;
  p.onVision = v => { n++; p.deliverVision(v.station, v.part, n === 1 ? 'REJECT' : n === 2 ? 'REVIEW' : 'PASS'); return true; };
  run(p, 1);
  check('vision REJECT sends the module back to Cell installation', p.logs.some(e => /vision REJECT, sent back to Cell installation/.test(e.msg)));
  check('vision REVIEW puts the module on quality hold', p.holds.length === 1, `holds=${p.holds.length}`);
  const out = p.lines[0].good;
  check('a person can release a held module', p.decideHold(p.holds[0], true) && p.holds.length === 0);
  run(p, 0.1);
  check('the line keeps running with the gate', p.lines[0].good > out && out > 80, `modules ${out} -> ${p.lines[0].good}`);
}
{
  // Inspector offline: the gate lets modules through uninspected.
  const p = new Plant([LINE1]); p.rand = seeded(11); p.randomFaults = false;
  p.onVision = () => false; run(p, 1);
  check('modules pass uninspected when the inspector is offline', p.lines[0].good > 80 && p.holds.length === 0, `modules=${p.lines[0].good}`);
}
{
  // Auto quality tech: real defects on hold go to rework, good ones are released.
  const p = new Plant([LINE1]); p.rand = seeded(12); p.randomFaults = false;
  p.onVision = v => { p.deliverVision(v.station, v.part, 'REVIEW'); return true; };
  run(p, 0.5);
  const held = p.holds.length;
  p.t += 400; autoHolds(p);
  check('auto quality tech clears the holds', held > 0 && p.holds.length < held, `holds ${held} -> ${p.holds.length}`);
}
{
  // Andon calls and defect reports from the station screens.
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(13); p.randomFaults = false; run(p, 0.5);
  const s = p.station('line1', 'sides');
  const a = p.callAndon(s, 'maintenance');
  check('an associate can call an andon', !!a && p.andons.length === 1 && a.by === s.operator);
  check('only one open call per kind per station', p.callAndon(s, 'maintenance') === null);
  p.t += 40; autoAndons(p);
  check('auto crew acknowledges an andon', a.ackAt != null && a.ackBy === 'Maintenance tech');
  p.t += 100; autoAndons(p);
  check('auto crew resolves an andon', p.andons.length === 0);
  let reported = false;
  for (let i = 0; i < 200 && !reported; i++) { p.step(0.5); reported = p.reportDefect(s); }
  check('reporting a defect puts the module on hold and calls Quality', reported && p.holds.length === 1 && p.andons.some(x => x.kind === 'quality'));
  check('stations count their cycles for the last hour', s.doneTimes.length > 0 && s.doneTimes.length <= s.done);
}
{
  // Line HMI setpoints: plant target and a measured station's setpoint.
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(14); p.randomFaults = false;
  p.setTarget(55);
  check('HMI target is clamped to the 15 to 40 range', p.targetJPH === 40);
  p.setTarget(30);
  check('HMI target sets the line targets', p.targetJPH === 30 && p.byId.line1.target() === 120);
  const s = p.station('line1', 'sides'), vals: number[] = [];
  check('a setpoint outside the spec limits is refused', !p.setSetpoint(s, 9.5) && s.setpoint == null);
  check('a setpoint inside the spec limits is taken', p.setSetpoint(s, 8.3) && s.setpoint === 8.3);
  p.onMeasure = m => { if (m.station === 'L1-sides') vals.push(m.value); };
  run(p, 1);
  const avg = vals.reduce((a, v) => a + v, 0) / vals.length;
  check('readings follow the new setpoint', vals.length > 20 && Math.abs(avg - 8.3) < 0.08, `avg ${avg.toFixed(3)} over ${vals.length}`);
  check('stations keep 40 readings for the HMI trends', s.lastValues.length === 40);
}
{
  // Station I/O: sensors, actuators and the five-step sequence.
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(15); p.randomFaults = false; run(p, 0.5);
  const s = p.station('line1', 'sides'), slot = p.lines[0].st.indexOf(s);
  const at = (io: ReturnType<typeof stationIO>, tag: string) => io.inputs.concat(io.outputs).find(x => x.tag === 'L1_sides_' + tag);
  let io = stationIO(p, s, slot), seen3 = false;
  for (let i = 0; i < 400 && !seen3; i++) { p.step(0.25); io = stationIO(p, s, slot); seen3 = io.step === 3 && s.state === 'running'; }
  check('a working station has its part clamped under the gate', seen3 && at(io, 'PE1_PartPresent').on && at(io, 'Clamp_Extended').on && at(io, 'Gate_Up').on && at(io, 'Tool_Enable').on);
  check('I/O addresses follow the station slot', io.inputs[0].addr === `I:${2 * slot + 1}/0` && io.outputs[0].addr === `O:${2 * slot + 2}/0`);
  p.lines[0].fault(s, 120, false, 'clamp did not reach extended in 2.0 s', 'Clamp_Extended');
  io = stationIO(p, s, slot);
  check('a clamp fault shows the sensor that never came on', io.step === 2 && !at(io, 'Clamp_Extended').on && at(io, 'Clamp_Extended').bad && at(io, 'Stack_Red').on);
  p.lines[0].clearFault(s);
  check('clearing the fault clears its reason', s.faultWhy === '' && s.faultIO === '');
  p.eStop(); io = stationIO(p, s, slot);
  check('an E-stop drops every actuator output', !at(io, 'Clamp_Extend_Sol').on && !at(io, 'Gate_Up_Sol').on && !at(io, 'EStop_OK').on);
}
{
  // Robot cell guard: a broken light curtain stops only that cell until it is reset there.
  const p = new Plant(PLANT_LINES, PLANT_CONNECTIONS); p.rand = seeded(16); p.randomFaults = false; run(p, 0.5);
  const w = p.station('line1', 'weld'), done = w.done, sides = p.station('line1', 'sides');
  check('only robot cells have a light curtain', !p.tripGuard(sides) && p.tripGuard(w));
  const sidesDone = sides.done; run(p, 0.05);
  check('a broken light curtain stops that cell only', w.done === done && w.state === 'faulted' && p.mode === 'running' && sides.done > sidesDone);
  const io = stationIO(p, w, p.lines[0].st.indexOf(w));
  check('the light curtain input shows it', io.inputs.some(x => x.tag === 'L1_weld_LightCurtain_OK' && !x.on && x.bad));
  p.resetGuard(w); run(p, 0.1);
  check('after the cell guard is reset the robot runs again', !w.guard && w.done > done);
  p.tripGuard(w); p.t += 70; autoCrew(p, 0);
  check('auto crew resets a cell guard', !w.guard);
}
process.exit(fails ? 1 : 0);
