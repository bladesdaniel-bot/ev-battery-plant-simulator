// Connects the simulator to the vision inspector (vision-inspector/service.py, Python service).
// The camera at Line 1's Vision inspection station sends every module to the inspector. That station is a
// quality gate: it holds the module until the verdict comes back (about 0.7 s of real time each) and the
// engine routes it (PASS on, REJECT to rework, REVIEW to quality hold). A module with a damaged cell top
// is shown to the AI as a defect photo (scratch or dent), a good one as a good photo, so the AI can be right or wrong.
// If the inspector is offline, modules pass uninspected. Results are kept for the dashboard's panel.
const VISION_BASE = 'http://localhost:8091';
const VISION_RETRY_MS = 10000;  // pause after a failed request (inspector not running)
const VISION_KEEP = 20;         // recent results kept for the dashboard
const VISION_TIMEOUT_MS = 8000; // give up on one inspection after this long
let visionPausedUntil = 0;
let visionBusy = false;

interface VisionResult {
  image: string; truth: string; score: number; verdict: string;
  photo: string; heatmap: string;  // base64 PNGs
}
interface VisionRecord extends VisionResult { station: string; part: string; simTime: number }

const visionLog: VisionRecord[] = [];  // newest first
const visionCounts = { inspected: 0, pass: 0, review: 0, reject: 0, skipped: 0 };

let visionQueued: VisionEvent = null; // a gated module waiting for the inspector to be free

function connectVision(p: Plant) {
  p.onVision = v => {
    if (Date.now() < visionPausedUntil) { visionCounts.skipped++; return false; }
    if (visionBusy) {
      if (!v.gated) { visionCounts.skipped++; return false; }
      visionQueued = v; return true; // the gate waits; it is sent as soon as the inspector is free
    }
    visionSend(p, v);
    return true;
  };
}

function visionSend(p: Plant, v: VisionEvent) {
  visionBusy = true;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), VISION_TIMEOUT_MS);
  fetch(`${VISION_BASE}/inspect?kind=${v.defect ? 'defect' : 'good'}`, { signal: ctl.signal })
    .then(r => { if (!r.ok) throw new Error('inspector returned ' + r.status); return r.json(); })
    .then((res: VisionResult) => { visionRecord(p, v, res); p.deliverVision(v.station, v.part, res.verdict); })
    .catch(() => { visionPausedUntil = Date.now() + VISION_RETRY_MS; visionCounts.skipped++; p.deliverVision(v.station, v.part, 'NONE'); })
    .finally(() => {
      clearTimeout(timer); visionBusy = false;
      const q = visionQueued; visionQueued = null;
      if (q) { if (Date.now() < visionPausedUntil) { visionCounts.skipped++; p.deliverVision(q.station, q.part, 'NONE'); } else visionSend(p, q); }
    });
}

function visionRecord(p: Plant, v: VisionEvent, res: VisionResult) {
  visionLog.unshift({
    image: res.image, truth: res.truth, score: res.score, verdict: res.verdict,
    photo: res.photo, heatmap: res.heatmap, station: v.station, part: v.part, simTime: v.simTime,
  });
  if (visionLog.length > VISION_KEEP) visionLog.pop();
  // Show it on the SPC monitor too (its vision station tile), if the monitor is running.
  fetch(SPC_BASE + '/vision', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ station: v.station, part: v.part, simTime: v.simTime, verdict: res.verdict, score: res.score, truth: res.truth, photo: res.photo, heatmap: res.heatmap }),
  }).catch(() => { /* monitor not running */ });
  visionCounts.inspected++;
  if (res.verdict === 'PASS') visionCounts.pass++;
  else if (res.verdict === 'REVIEW') visionCounts.review++;
  else visionCounts.reject++;
  if (res.verdict !== 'PASS') {
    const ln = p.lines.find(l => v.station.indexOf(l.def.short + '-') === 0);
    const kind = res.verdict === 'REJECT' ? 'warn' : '';
    p.log(`Vision ${res.verdict} on ${v.part || 'module'} at ${v.station} (score ${res.score.toFixed(2)})`, kind, ln);
  }
}

// Clears results and totals, so a new shift starts fresh.
function visionReset() {
  visionLog.length = 0; visionQueued = null;
  visionCounts.inspected = visionCounts.pass = visionCounts.review = visionCounts.reject = visionCounts.skipped = 0;
}
