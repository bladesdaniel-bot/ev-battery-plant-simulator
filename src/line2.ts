// Line 2: vehicle battery install. Finished vehicles arrive from the warehouse, get four modules
// from Line 1 in their battery tray, then are connected, filled, tested, audited and shipped.
const LINE2: LineDef = {
  id: 'line2', short: 'L2', name: 'Line 2: Vehicle battery install',
  unitNames: { V: 'Vehicle' }, finalPrefix: 'V', idealCycle: 88, // paced by Line 1: 4 modules x 22 s
  components: {
    module: { label: 'Modules', cap: 8 },
    fasteners: { label: 'Fastener kits', cap: 6 },
    harness: { label: 'HV harnesses', cap: 6 },
  },
  lanes: [
    { name: 'Module supply', note: 'Modules from Line 1 are received and staged at Module install, four per vehicle.' },
    { name: 'Component feeders', note: 'Fastener kits and HV harnesses are kitted and delivered to their stations.', feeders: true },
    { name: 'Battery install', note: 'Vehicles arrive finished from the warehouse. Each gets four modules in its battery tray, HV and coolant connections, coolant, an end-of-line battery test and a final audit, then ships.' },
  ],
  stations: [
    { id: 'mreceive', lane: 0, name: 'Module receive', ct: 10, out: { to: 'modinst', comp: 'module' }, role: 'Takes modules from the Line 1 transfer buffer and stages them at Module install.' },
    { id: 'ffast', lane: 1, name: 'Fastener kit feed', ct: 25, src: {}, out: { to: 'modinst', comp: 'fasteners' }, role: 'Delivers fastener kits to Module install.' },
    { id: 'fharness', lane: 1, name: 'HV harness feed', ct: 25, src: {}, out: { to: 'connect', comp: 'harness' }, role: 'Delivers HV harnesses to HV and coolant connect.' },
    { id: 'vreceive', lane: 2, name: 'Vehicle receive', ct: 30, src: { prefix: 'V', head: true }, out: { to: 'modinst' },
      supplyDelay: { every: 3600, min: 300, max: 900, // every = hours of receiving; it receives ~1/3 of the time, so about one late delivery per 3 hours
      msg: 'warehouse delivery late, no vehicles to receive' },
      role: 'Receives finished vehicles from the warehouse and checks them in. Now and then a delivery runs late.' },
    { id: 'modinst', lane: 2, name: 'Module install', ct: 60, robot: true, needs: { module: 4, fasteners: 1 }, out: { to: 'connect' },
      introduce: { tag: 'boltMiss', rate: 0.008, firstPassOnly: true },
      measure: { char: 'tray_bolt_torque_nm', target: 25, sigma: 0.4, lsl: 23, usl: 27 },
      role: 'Robot sets four modules into the battery tray and torques the bolts.' },
    { id: 'connect', lane: 2, name: 'HV and coolant connect', ct: 45, needs: { harness: 1 }, out: { to: 'fill' },
      introduce: { tag: 'connFault', rate: 0.012, firstPassOnly: true },
      measure: { char: 'hv_connector_torque_nm', target: 12.0, sigma: 0.25, lsl: 10.75, usl: 13.25 },
      role: 'Connects the HV harness and coolant lines to the modules. About 1% of connections are not fully seated.' },
    { id: 'fill', lane: 2, name: 'Coolant fill', ct: 36, robot: true, out: { to: 'eol' },
      consumable: { label: 'Coolant tote', capacity: 32, perCycle: 1, changeTime: 180, warnAt: 0.15 },
      measure: { char: 'coolant_fill_l', target: 8.5, sigma: 0.04, lowLevelDrift: -0.1, lsl: 8.3, usl: 8.7 },
      role: 'Fills the battery cooling loop. Fill volume drops as the tote runs low; when it is empty the station stops until a tech changes it.' },
    { id: 'eol', lane: 2, name: 'Battery end-of-line test', ct: 50, out: { to: 'audit' },
      inspect: { tag: 'connFault', reworkTo: 'connect', reworkShare: 0.8, reworkMsg: 'HV or coolant connection fault, sent back to HV and coolant connect', scrapMsg: 'connection fault not repairable on the line' },
      measure: { char: 'battery_capacity_kwh', target: 82.0, sigma: 0.3, lsl: 80.5, usl: 83.5 },
      role: 'Powers up the battery, checks capacity, isolation and connections. Faults go back to HV and coolant connect.' },
    { id: 'audit', lane: 2, name: 'Final audit', ct: 40, out: { to: 'ship' },
      inspect: { tag: 'boltMiss', reworkTo: 'modinst', reworkShare: 1, reworkMsg: 'tray bolt torque low, sent back to Module install', scrapMsg: 'sent to off-line repair' },
      role: 'Walk-around audit and tray bolt check before release. Misses go back to Module install.' },
    { id: 'ship', lane: 2, name: 'Ship', ct: 20, out: { ship: true }, role: 'Vehicles with their batteries installed leave the plant.' },
  ],
};

const PLANT_LINES: LineDef[] = [LINE1, LINE2];
const PLANT_CONNECTIONS: ConnectionDef[] = [
  { id: 'l1-l2', label: 'Module transfer, Line 1 to Line 2', fromLine: 'line1', toLine: 'line2', toStation: 'mreceive', capacity: 16 },
];
