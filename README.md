# EV battery plant simulator

**Demo video:** [Watch the full plant demo](EV%20Battery%20Plant%20Demo%20Video/EV-Battery-Plant-Full-Demo.mp4)

A config-driven production plant simulator with a live dashboard, connected to a real-time [SPC monitor](https://github.com/bladesdaniel-bot/spc-monitor) written in Go.

Together they form a closed loop: a hidden process problem starts at a station, the SPC monitor detects the drift from its measurements, and an automated maintenance crew is dispatched to find and fix the root cause, with no human in the loop.

The SPC monitor also serves the plant's control screens: a supervisor's **Line HMI**, live **associate station screens** at each station, and an **AI vision gate** tile. They are all fed live by this simulator, and they send commands back to it.

Two connected lines run on the same simulated clock:

- **Line 1, battery module production:** cell intake, cell test, cooling tube
  install, cell installation on the cooling tubes, fiberglass pads and side
  mounts, then an **AI vision gate** that checks the cell tops before the
  clamshell covers them, the laser busbar weld, module check, and module out.
- **Line 2, vehicle battery install:** finished vehicles arrive from a
  warehouse (deliveries sometimes run late), and each one gets **four modules**
  from Line 1 set into its battery tray. Then the HV and coolant lines are
  connected, coolant is filled, the battery gets an end-of-line test and a
  final audit, and the vehicle ships. Fastener kits and HV harnesses are
  delivered by component feeders.

The plant target is set in vehicles per hour (25 by default). Line 1 runs at
four times that rate, since every vehicle takes four modules.

Line 1 hands its modules to Line 2 through a transfer buffer (16 modules). If
Line 2 stops, the buffer fills and then blocks Line 1, the same way stations
inside a line interact.

## SPC integration and Auto mode

**Measured stations.** Eight stations report a measurement every cycle: cell
voltage at Cell test, mount bolt torque at Side mounts, weld resistance at the
Busbar weld, insulation resistance at Module check, tray bolt torque at Module
install, HV connector torque at HV and coolant connect, fill volume at Coolant
fill, and battery capacity at the end-of-line test. The Busbar weld reports weld
resistance, which rises as spatter builds up on the laser optics. Coolant fill
reports fill volume, which drops as the coolant tote runs low. Each reading is
streamed to the SPC monitor along with the station's engineering spec limits, so
the monitor can chart the process and calculate Cp and Cpk.

**Auto mode.** The **Auto** button hands the plant to a virtual crew that:

- clears breakdowns within a realistic response time
- changes drums and totes before they run dry
- services stations when their defect risk passes its warning level
- tunes cycle times toward takt, never below 85% of a station's design cycle
- watches the SPC monitor for rule violations, investigates each alert, and
  fixes the real cause, or logs it as a false alarm when nothing is wrong
- answers andon calls: acknowledges them, then resolves them
- decides modules on quality hold: real defects go to rework, good ones are released
- resets E-stops the way a team lead would: checks the area, releases the
  button, presses Reset, then restarts the lines
- resets a robot cell's guard after its light curtain was broken

**Inject drift.** Factories have two kinds of problems. Loud ones, like a
breakdown, stop the line and trigger an alarm immediately. Quiet ones slowly
push a process off target while every part still passes inspection. The
**Inject drift** button creates a quiet one: no fault, no alarm, only a change
in the station's measurements. The only thing that can see it is SPC. With
Auto on, the event log shows the whole story: drift started, SPC alert, crew
investigating, fix applied, and the chart returning to normal.

### Running both together

1. Start the monitor from the spc-monitor folder: `go run ./cmd/spc-monitor`
   (or double-click `spc-monitor.exe` on Windows)
2. Open `http://localhost:8090` for the SPC dashboard.
3. Build and open this simulator (see Build below), then pick 60× speed.
4. Turn on **Auto**, wait for the weld and coolant fill charts to show "In control",
   then select Busbar weld and click **Inject drift**.

The simulator runs fine on its own too. If the monitor isn't running, readings
are simply skipped and it reconnects automatically once the monitor starts.

### Running all three together

The plant can also run with the AI vision inspector (see Vision inspector below).
Each service runs in its own terminal:

1. **Vision inspector** (port 8091), from the `vision-inspector` folder:
   `.venv\Scripts\python.exe service.py`, or double-click `start_inspector.bat`.
   Wait until it says it is ready (the model takes about 15 to 30 seconds to load).
2. **SPC monitor** (port 8090), from the spc-monitor folder: `go run ./cmd/spc-monitor`,
   or double-click `spc-monitor.exe`.
3. **Simulator:** build and open `dist/Dashboard.html` (see Build below).

Each service is optional. The plant keeps running if either one is down and
reconnects when it comes back. With the inspector down, modules pass the vision
gate uninspected.

**One click on Windows.** With this repo and the spc-monitor repo side by side in
one folder, `tools/Start Plant.bat` starts all three in order: it starts
the inspector and waits until the model is loaded, starts the monitor, then opens
the simulator and the Line HMI. Anything already running is left alone, and a
simulator that is already open is not opened twice. Run it from the `tools`
folder, or copy it into the folder that holds both repos and run it from there.
Build the simulator first (`npm run build`).

## Plant control and E-stops

The toolbar has the supervisor's plant controls:

- **Start all** starts every line.
- **Controlled stop** starts no new modules or vehicles; work in process
  finishes, then the plant stops.
- **E-STOP** halts everything at once. Every station also has an **E-stop here**
  button, and with random faults on, an operator hits one now and then.

An E-stop is reset the way it is on a real line, in three steps:

1. The button stays latched (pushed in). After checking why it was pressed and
   that the area is clear, someone **releases** it at that button.
2. Someone presses the blue **Reset** at that station, which turns the safety
   circuit back on. Nothing restarts by itself.
3. The supervisor presses **Start all**. The downtime is logged with its cause.

Reset is refused while the button is still pushed in, and the Line HMI cannot
reset a station's E-stop; only that station can. The screens show which button
was hit, not who hit it: a real safety circuit knows which button opened, not
the person at it.

**Robot cell guards.** Robot stations have a light curtain and a door interlock.
With random faults on, someone breaks a light curtain about once every 8 hours of
running per cell. That robot goes to safe stop and holds position; only that cell
stops, and the rest of the line runs until it starves or backs up. It is reset at
the cell with **Reset cell guard**. This is not an E-stop. The **Break light
curtain** button on a robot station starts one on demand.

**Andons and quality holds.** From the station screens, an associate can call an
andon (maintenance, quality, material or team lead) or report a defect, which puts
the module on quality hold and calls Quality. The simulator's dashboard lists open
andons and held modules, with buttons to acknowledge, resolve, release or rework.

## Line HMI, station screens and station I/O

The SPC monitor serves three live screens fed by this simulator (see the
spc-monitor README for details):

- **Line HMI** (`http://localhost:8090/hmi`): the supervisor's overview. Both
  lines as a mimic with stack lights, I/O lights on every station, robots,
  sensors, parts on the conveyors, tanks, setpoints, trends, alarms and a PLC tag
  table. Its push buttons, setpoints and station faceplates send commands back to
  the simulator.
- **Associate station screens** (`http://localhost:8090/operator`): the touch
  panel at each station, with work instructions, a cycle timer against takt, the
  latest readings, andon buttons, defect reports and the E-stop reset.
- **SPC dashboard** (`http://localhost:8090`): control charts, production numbers
  and the vision gate tile.

**Station I/O model** (`src/io.ts`). Every station has the sensors and actuators
a PLC would see: a part present eye, a stop gate with up and down switches, a
clamp with retracted and extended switches, a tool or robot, a conveyor zone
drive and a stack light, plus a light curtain, door interlock and servo power on
robot cells. Each cycle runs the same five-step sequence: wait for a part, extend
the clamp, do the work, retract the clamp, then lower the gate and release the
part. Each step waits for a sensor and has a time limit. The I/O is addressed like
a PLC rack (`I:11/4 L1_sides_Clamp_Extended`).

Breakdowns say what failed and which input never came on, for example "clamp did
not reach extended in 2.0 s", "stop gate did not drop", "part present eye blocked
with no part expected", "robot servo fault" or "tool fault".

**Supervisor setpoints.** From the Line HMI, the supervisor can change the plant
target (15 to 40 vehicles per hour; the simulator's own slider follows) and the
setpoint of any measured station, within its spec limits. Readings follow the new
setpoint.

## Vision inspector

The `vision-inspector` folder adds an AI visual inspection station: a model
that learns what good parts look like and flags anything different, with a
heatmap showing where the defect is.

It uses PatchCore (via anomalib), trained only on good parts, the way real
inspection works when defects are rare. Results on the metal nut category of
the public MVTec AD dataset, trained on CPU in about 20 minutes:

| Metric      | Score |
|-------------|-------|
| Image AUROC | 0.998 |
| Image F1    | 0.989 |
| Pixel AUROC | 0.987 |
| Pixel F1    | 0.840 |

### Battery cell top model

The plant's vision gate uses a second model, trained on battery cell tops: the
round tops of 2170 cells, the view a camera has of a module before the clamshell
goes on. `make_battery_tops.py` generates the dataset: 200 good cell tops for
training, and a test set of 30 good tops and 30 each of three defects, scratches,
dents and dings on the rim, with ground-truth masks. Trained the same way
(`train_battery_tops.bat`), it separates good tops from damaged ones on the test
set:

| Metric      | Score |
|-------------|-------|
| Image AUROC | 1.000 |
| Image F1    | 0.989 |

Good cell tops scored 0.44 to 0.51 and every defective one scored above 0.55, so
this model uses its own band: PASS below 0.52, REVIEW from 0.52 to 0.55, REJECT
above 0.55. Each model's band is set in `inspection.py`.

### PASS / REVIEW / REJECT band

A single pass/fail threshold forces a tradeoff between escapes (defects that
ship) and false rejects (good parts scrapped). Instead, the inspector uses a
review band, the way automated inspection is run on real lines: the model makes
the clear calls and routes uncertain parts to a human inspector.

Results for the metal nut model:

| Verdict (anomaly score)  | Good parts (22) | Defective parts (93) |
|--------------------------|-----------------|----------------------|
| PASS (below 0.35)        | 18              | 0                    |
| REVIEW (0.35 to 0.55)    | 4               | 4                    |
| REJECT (above 0.55)      | 0               | 89                   |

Zero escapes and zero false rejects, with about 7% of parts sent to manual
review. The band was chosen on the same 115 test parts it is scored on, so these
results are optimistic; a real deployment would set the band on a separate batch.

**Validated the deployment path.** Exporting the model to a standalone file
changed its scores: one good part moved from 0.499 to 0.653, which would have
been auto-rejected. The service instead runs the same in-memory pipeline that
produced the results above (`check_pipeline.py` verifies the scores match
exactly), at about 0.7 seconds per part on CPU.

### In the plant

Line 1's **Vision inspection** station, between Side mounts and the Clamshell
install, is a quality gate (`src/vision.ts`). Its camera sends every module to
the inspection service, and the station holds the module until the verdict comes
back:

- **PASS** goes on to the clamshell.
- **REJECT** goes back to Cell installation, where the damaged cell is replaced.
- **REVIEW** goes on quality hold for a person to release or rework.

One inspection runs at a time; a module that arrives while the inspector is busy
waits at the gate. If the inspector is offline, or takes too long, modules pass
uninspected so the line keeps moving.

Each module gets a photo that matches its real condition in the simulation:
about 3% of modules get a cell top scratched or dented in handling at Cell
installation, and those get a defective photo; good modules get a good one. So
the AI can be right or wrong, and the dashboard shows which.

The dashboard's **Vision inspection** panel shows the latest photo and heatmap,
the score and verdict, whether the AI agreed with the plant, running totals, and
the modules on quality hold. REVIEW and REJECT results also appear in the event
log, and each inspection is sent on to the SPC monitor's vision tile.

The tests use a stand-in for the inspector that returns set verdicts, so every
test result stays deterministic.

At 60× speed the real inspector (about 0.7 seconds per module) becomes the
bottleneck at the gate; 10× is the best speed for watching it work.

### Running it

Requires Python (tested on 3.14). From the `vision-inspector` folder:

    python -m venv .venv
    .venv\Scripts\Activate.ps1
    pip install -r requirements.txt
    python download.py            # downloads MVTec AD (about 5 GB) into datasets/
    python train.py metal_nut     # trains the model and prints test scores
    python band_report.py         # PASS / REVIEW / REJECT counts on the test set
    python service.py metal_nut   # starts the inspection service on port 8091

For the battery cell top model the plant uses (no download needed):

    train_battery_tops.bat    # makes the images, trains, and prints the PASS / REVIEW / REJECT counts
    start_inspector.bat       # starts the service with the battery top model

`train_battery_tops.bat` runs `make_battery_tops.py`, `train.py battery_top` and
`band_report.py battery_top`; `train.py` on its own trains the battery top model.

`service.py` picks the battery top model once it has been trained, otherwise the
metal nut model. To choose one, pass its name: `python service.py battery_top`.

The datasets and trained models are not included in this repo. MVTec AD is
licensed for non-commercial use under CC BY-NC-SA 4.0; see
https://www.mvtec.com/company/research/datasets/mvtec-ad

## Layout

- `src/engine.ts`: simulation engine (`Station`, `Line`, `Plant`). Fixed-step and
  deterministic when given a seeded `rand`, so runs are reproducible and testable.
  Measurements are handed out through an optional `onMeasure` callback, so the
  engine never touches the network. Also plant control (Start all, controlled
  stop, E-stop release and reset), andons, quality holds, the vision gate,
  setpoints, I/O faults and robot cell guards.
- `src/line1.ts`: Line 1 (battery module production) definition as data.
- `src/line2.ts`: Line 2 (vehicle battery install) definition as data, plus
  `PLANT_LINES` and `PLANT_CONNECTIONS`.
- `src/spc.ts`: SPC monitor connection. Sends readings and spec limits, sends the
  production snapshot, and dispatches the auto crew on SPC alerts.
- `src/vision.ts`: vision inspector connection. Sends each module at the vision
  gate to the inspection service, one at a time, delivers the verdict back to the
  gate, and keeps results for the dashboard.
- `src/auto.ts`: the auto crew (breakdowns, consumables, service, cycle times,
  andons, quality holds, E-stops and cell guards).
- `src/io.ts`: station I/O model: sensors, actuators and the five-step sequence
  for every station, worked out from its state.
- `src/stations.ts`: live station data for the Line HMI and station screens, and
  the commands that come back from them.
- `src/ui.ts`: dashboard; renders any number of lines from their definitions.
  Runs the plant clock on a Web Worker timer, so the simulation keeps going in a
  background browser tab.
- `test/sim.test.ts`: headless checks for each line, the connection between them,
  plant control, E-stops, the vision gate, andons, setpoints, station I/O and cell guards.
- `src/index.html`: page shell; the build inlines the compiled app into it.
- `vision-inspector/`: Python defect-detection models (PatchCore via anomalib); see Vision inspector above.
- `tools/Start Plant.bat`: one-click start for the vision inspector, the SPC monitor, the simulator and the Line HMI (Windows).

Full annotated tree: [Directory Tree](Directory%20Tree/Directory%20Tree)

## Build

Requires Node.js (18 or newer). From the project folder:

    npm install       # one time, installs TypeScript locally
    npm run build     # compiles, runs tests, writes dist/Dashboard.html

Open `dist/Dashboard.html` in a browser to run the simulator.

## Adding another line

1. Create `src/lineN.ts` with a `LineDef`. Its first station has no `src`, so it
   pulls from its queue, which the upstream line fills.
2. Point the upstream line's last station at it with `out: { export: '<connection id>' }`.
3. Add it to `PLANT_LINES` and add a connection to `PLANT_CONNECTIONS`:

       { id: 'l2-l3', label: 'Transfer, Line 2 to Line 3', fromLine: 'line2',
         toLine: 'line3', toStation: '<first station id>', capacity: 8 }

   These lists live in the last line file (now `src/line2.ts`), since each file
   can only use lines defined before it. Move them to the new file.
4. Add the new file to `files` in both tsconfig files, after the line it depends on
   and before `spc.ts`, `vision.ts`, `auto.ts`, `io.ts`, `stations.ts` and `ui.ts`.

A line whose export is not connected ships its output, so any line can still run
and be tested on its own. A line's `perUnit` sets how many of its units go into one
finished vehicle (Line 1 uses 4), which sets that line's own target and takt.

## Station behaviours

Stations are composed from optional behaviours rather than special-cased code:
`src` (creates parts), `needs` (consumes components), `introduce` (adds a defect,
optionally with drift over time), `inspect` (detects a defect, then rework or
scrap), `startTimer` / `checkTimer` (open-time limits), `consumable` (drums,
totes; an empty one stops the station until a tech changes it), `service`
(planned maintenance that resets drift, such as cleaning laser optics), and
`measure` (reports a measured value each cycle, with a target, sigma, optional
drift from wear or a low consumable, and spec limits). A `vision` setting adds a
camera that reports each finished part to the vision inspector, with an optional
defect tag it can see; with a `gate`, the station holds each part for the verdict
and sends rejects back to the station named in `rejectTo`. `supplyDelay` makes an
outside supplier run late now and then (Line 2's warehouse deliveries), and
`robot` marks a robot cell, which gets a light curtain, door interlock and servo
power in its I/O.

## Project history

Earlier versions of this simulator modelled a three-line plant:

- **Line 1, battery pack assembly:** module subassembly (cell test, stacking,
  laser busbar weld), component feeders, and pack assembly with adhesive
  dispense, open-time limits, end-of-line test, and rework loops.
- **Line 2, pack finishing and vehicle integration:** HV harness install, BMS
  flash, charge and discharge test, then pack marriage into a chassis, HV and
  coolant connect, coolant fill, and a vehicle function check.
- **Line 3, final trim and quality audit:** seats, interior trim, wheels and
  tires, and fluid fill, then panel, torque, and final quality audits before
  the vehicle ships.

In that version, Adhesive dispense reported bead width, which thinned as the
adhesive drum ran low, and the vision camera sat on Line 1's Module check. It
reported results without routing parts, like an audit camera sampling the line.
The plant was then rebuilt around battery modules: Line 1 makes modules, finished
vehicles come from a warehouse, and Line 2 installs four modules in each one.

## Note

Generic demonstration model inspired by battery module production and vehicle
battery install. Cycle times, defect rates and layout are invented for
illustration.
