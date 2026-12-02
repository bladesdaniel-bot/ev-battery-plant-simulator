// Station I/O: the sensors and actuators a PLC would see at each station, worked out from the station's state.
// Every station runs the same five-step sequence: wait for a part (stop gate up), clamp it, do the work,
// unclamp, then drop the gate and release the part. Robot cells also have a light curtain and a door interlock.
interface IOPoint { addr: string; tag: string; desc: string; on: boolean; bad?: boolean }
interface SeqStep { n: number; label: string; cond: string; limit: number }
const T_CLAMP = 0.7; // seconds to move the clamp each way, inside the station's cycle time

const IO_WORK: Dict<string> = {
  'L1-intake': 'Load cells', 'L1-test': 'Test cells', 'L1-tubes': 'Lay cooling tubes', 'L1-cellinst': 'Place cells',
  'L1-pads': 'Fit pads', 'L1-sides': 'Torque 4 bolts', 'L1-vision': 'Image cell tops, wait for AI verdict',
  'L1-clam': 'Close clamshell', 'L1-weld': 'Weld busbars', 'L1-mcheck': 'Check module', 'L1-mout': 'Transfer to Line 2',
  'L2-mreceive': 'Stage modules', 'L2-ffast': 'Kit fasteners', 'L2-fharness': 'Kit harness', 'L2-vreceive': 'Check in vehicle',
  'L2-modinst': 'Set 4 modules, torque tray', 'L2-connect': 'Connect HV and coolant', 'L2-fill': 'Fill coolant',
  'L2-eol': 'Run battery test', 'L2-audit': 'Audit vehicle', 'L2-ship': 'Release vehicle',
};
function ioKey(s: Station) { return `${s.line.def.short}-${s.id}`; }
function ioTool(s: Station) {
  if (s.def.robot) return 'Robot';
  if (s.def.vision) return 'Camera';
  const c = s.def.measure ? s.def.measure.char : '';
  return /torque/.test(c) ? 'Nutrunner' : c ? 'Tester' : 'Tool';
}
function ioSteps(s: Station): SeqStep[] {
  const tool = ioTool(s);
  return [
    { n: 1, label: 'Wait for part', cond: 'PE-1 on, gate up', limit: 0 },
    { n: 2, label: 'Extend clamp', cond: 'PX-4 on', limit: 2 },
    { n: 3, label: IO_WORK[ioKey(s)] || 'Run the operation', cond: tool === 'Robot' ? 'robot cycle done' : `${tool.toLowerCase()} OK`, limit: Math.round(s.ct0 * 1.5) },
    { n: 4, label: 'Retract clamp', cond: 'PX-3 on', limit: 2 },
    { n: 5, label: 'Lower gate, release part', cond: 'room downstream, PX-2 on', limit: 3 },
  ];
}
// Which step the station is on, and for how long.
function ioStep(s: Station): { step: number; t: number } {
  if (s.faultIO === 'Clamp_Extended') return { step: 2, t: 2 };
  if (s.faultIO === 'Gate_Down') return { step: 5, t: 3 };
  if (!s.part) return { step: 1, t: 0 };
  if (s.part.route) return { step: 5, t: 0 }; // done, waiting for room downstream
  if (s.awaitVision) return { step: 3, t: s.prog };
  if (s.prog < T_CLAMP) return { step: 2, t: s.prog };
  if (s.prog > s.ct - T_CLAMP) return { step: 4, t: s.prog - (s.ct - T_CLAMP) };
  return { step: 3, t: s.prog - T_CLAMP };
}
// slot: this station's place in the plant (0, 1, 2...): inputs on I:<2*slot+1>, outputs on O:<2*slot+2>.
function stationIO(p: Plant, s: Station, slot: number) {
  const { step, t } = ioStep(s), F = s.faultIO, estop = p.mode === 'estop', halted = estop || s.guard;
  const broke = s.fault > 0 && !s.planned;
  const pe = !!s.part || F === 'PE1_PartPresent';
  let ext = step === 3 || (step === 2 && t > 0.45), ret = step === 1 || step === 5 || (step === 4 && t > 0.45);
  if (F === 'Clamp_Extended') { ext = false; ret = false; }
  const gateUp = F !== 'Gate_Down', gateDown = false; // the gate drops for an instant as each part leaves
  const inCycle = step === 3 && s.state === 'running' && !halted;
  const done = step >= 4 && !(broke && (F === 'Tool_OK' || F === 'Robot_CycleDone'));
  const red = estop || s.guard || broke;
  const amber = !red && (s.state === 'starved' || s.state === 'blocked' || (s.state === 'faulted' && s.planned) || s.warned);
  const green = !halted && s.state === 'running';
  const pre = `${s.line.def.short}_${s.id}_`, inSlot = 2 * slot + 1, outSlot = 2 * slot + 2;
  const robot = !!s.def.robot, tool = ioTool(s);
  const ins: [string, string, boolean, boolean?][] = [
    ['PE1_PartPresent', 'Part present eye (PE-1)', pe, F === 'PE1_PartPresent'],
    ['Gate_Up', 'Stop gate up (PX-1)', gateUp],
    ['Gate_Down', 'Stop gate down (PX-2)', gateDown, F === 'Gate_Down'],
    ['Clamp_Retracted', 'Clamp retracted (PX-3)', ret],
    ['Clamp_Extended', 'Clamp extended (PX-4)', ext, F === 'Clamp_Extended'],
    [robot ? 'Robot_InCycle' : 'Tool_InCycle', `${tool} in cycle`, inCycle],
    [robot ? 'Robot_CycleDone' : 'Tool_OK', robot ? 'Robot cycle done' : `${tool} result OK`, done, F === 'Tool_OK' || F === 'Robot_CycleDone'],
    ['EStop_OK', 'E-stop circuit healthy', !estop, estop],
  ];
  if (robot) ins.push(['LightCurtain_OK', 'Light curtain clear (LC-1)', !s.guard, s.guard], ['Door_Closed', 'Cell door closed (DS-1)', true]);
  const outs: [string, string, boolean][] = [
    ['Gate_Up_Sol', 'Stop gate up solenoid', !estop && gateUp],
    ['Clamp_Extend_Sol', 'Clamp extend solenoid', !estop && (step === 2 || step === 3)],
    ['Clamp_Retract_Sol', 'Clamp retract solenoid', !estop && !(step === 2 || step === 3)],
    [robot ? 'Robot_Start' : 'Tool_Enable', robot ? 'Robot start' : `${tool} enable`, inCycle],
    ['Zone_Run', 'Conveyor zone run', !halted && step === 1 && (p.mode === 'running' || p.mode === 'stopping')],
    ['Stack_Green', 'Stack light green', green], ['Stack_Amber', 'Stack light amber', amber], ['Stack_Red', 'Stack light red', red],
  ];
  if (robot) outs.push(['Robot_ServoOn', 'Robot servo power', !halted]);
  return {
    step, stepT: Math.max(0, t), steps: ioSteps(s), tool,
    inputs: ins.map(([tag, desc, on, bad], b): IOPoint => ({ addr: `I:${inSlot}/${b}`, tag: pre + tag, desc, on, bad: !!bad })),
    outputs: outs.map(([tag, desc, on], b): IOPoint => ({ addr: `O:${outSlot}/${b}`, tag: pre + tag, desc, on })),
  };
}
