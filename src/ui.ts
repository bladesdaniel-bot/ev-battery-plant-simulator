// Dashboard: renders every line in the plant, a station panel, stations table, lost-time Pareto and event log.
const $ = (s: string) => document.querySelector(s) as HTMLElement;
let plant = new Plant(PLANT_LINES, PLANT_CONNECTIONS);
connectSpc(plant);
connectVision(plant);
let running = true, speed = 10, autoOn = false;
plant.randomEStops = plant.randomFaults; // random E-stops follow the Random faults checkbox
let sel = { li: 0, si: plant.lines[0].st.findIndex(s => s.id === 'weld') };
let selShown = '', logShown = -1;

interface CardEls { root: HTMLElement; state: HTMLElement; ct: HTMLElement; bar: HTMLElement; q?: HTMLElement; meter?: HTMLElement; comps: Dict<HTMLElement>; cache: Dict<string> }
let cards: CardEls[][] = [];
let kpiEls: Dict<HTMLElement>[] = [];
let transferEls: { el: HTMLElement; conn: ConnectionDef }[] = [];

function selStation() { return plant.lines[sel.li].st[sel.si]; }
function selLine() { return plant.lines[sel.li]; }
function stateClass(s: Station) { return s.state === 'faulted' && s.planned ? 'planned' : s.state; }
function stateLabel(s: Station) {
  if (plant.mode === 'estop') return 'E-stop';
  if (plant.mode === 'stopped') return 'Stopped';
  if (s.state === 'starved' && s.reason === 'stopped') return 'Held for controlled stop';
  if (s.guard) return 'Light curtain broken, robot in safe stop';
  if (s.state === 'faulted') return s.planned ? 'Planned stop' : 'Faulted';
  if (s.state === 'starved') { const r = s.line.reasonLabel(s, s.reason); return r ? `Waiting for ${r}` : 'Starved'; }
  return s.state === 'running' ? 'Running' : 'Blocked';
}
function stateText(s: Station) {
  if (plant.mode === 'estop' || plant.mode === 'stopped') return stateLabel(s);
  if (s.guard) return `${stateLabel(s)}: reset at the cell`;
  if (s.state === 'faulted') return `${stateLabel(s)}${s.faultWhy ? ': ' + s.faultWhy : ''}, ${fmtDur(s.fault)} left`;
  if (s.awaitVision && s.part) return `AI inspecting ${s.part.id}`;
  if (s.state === 'running' && s.part && s.part.id) return `Running ${s.part.id}${s.part.rw ? ' (rework)' : ''}`;
  return stateLabel(s);
}
function ctText(s: Station) { return s.per > 1 ? `${s.ct} s ×${s.per}` : `${s.ct} s`; }
function esc(x: string) { return x.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Dict<string>)[c]); }

function build() {
  const multi = plant.lines.length > 1;
  $('#plant').innerHTML = plant.lines.map((ln, li) => {
    const conn = plant.connections.find(c => c.toLine === ln.def.id);
    const transfer = conn ? `<div class="transfer" data-conn="${conn.id}"><span class="t-label">${esc(conn.label)}</span><span class="slots" data-f="tq"></span></div>` : '';
    return `${transfer}<section class="line-block" aria-label="${esc(ln.def.name)}">
      <h2 class="line-title">${esc(ln.def.name)}</h2>
      <div class="kpis" data-li="${li}">
        <div class="kpi"><div class="l">Output</div><div class="v" data-k="jph">—</div><div class="s" data-k="jphS"></div></div>
        <div class="kpi"><div class="l">First-pass yield</div><div class="v" data-k="fpy">—</div><div class="s" data-k="fpyS"></div></div>
        <div class="kpi"><div class="l">Line OEE</div><div class="v" data-k="oee">—</div><div class="s">against ${ln.def.idealCycle} s design cycle</div></div>
        <div class="kpi"><div class="l">Work in process</div><div class="v" data-k="wip">0</div><div class="s" data-k="wipS"></div></div>
      </div>
      ${ln.def.lanes.map((lane, lj) => {
        const sts = ln.st.map((s, si) => ({ s, si })).filter(x => x.s.def.lane === lj);
        return `<div class="lane${lane.feeders ? ' feeders' : ''}"><h3>${esc(lane.name)}</h3><p class="lane-note">${esc(lane.note)}</p>
          <div class="stations" style="--n:${sts.length > 7 ? Math.ceil(sts.length / 2) : sts.length}">${sts.map(({ s, si }) => card(ln, li, s, si)).join('')}</div></div>`;
      }).join('')}
    </section>`;
  }).join('');
  cards = plant.lines.map((): CardEls[] => []);
  document.querySelectorAll<HTMLElement>('.st').forEach(b => {
    const li = +b.dataset.li, si = +b.dataset.si;
    const e: CardEls = { root: b, state: null, ct: null, bar: null, comps: {}, cache: {} };
    b.querySelectorAll<HTMLElement>('[data-f]').forEach(x => {
      const f = x.dataset.f;
      if (f.startsWith('c-')) e.comps[f.slice(2)] = x; else (e as any)[f] = x;
    });
    cards[li][si] = e;
    b.onclick = () => select(li, si);
  });
  kpiEls = plant.lines.map((_, li) => {
    const box = document.querySelector(`.kpis[data-li="${li}"]`), o: Dict<HTMLElement> = {};
    box.querySelectorAll<HTMLElement>('[data-k]').forEach(x => o[x.dataset.k] = x);
    return o;
  });
  transferEls = Array.from(document.querySelectorAll<HTMLElement>('.transfer')).map(el => ({ el, conn: plant.connection(el.dataset.conn) }));
  document.body.classList.toggle('multi', multi);
}
function card(ln: Line, li: number, s: Station, si: number) {
  const d = s.def, comps = ln.def.components;
  let to = '';
  if (d.out.comp) to = `To ${esc(ln.byId[d.out.to].name)}`;
  if (d.out.export) { const c = plant.connection(d.out.export); to = `To ${esc(plant.byId[c.toLine].def.short)}`; }
  return `<button class="st" data-li="${li}" data-si="${si}">
    <span class="st-top"><span class="st-name">${esc(d.name)}</span><span class="st-ct" data-f="ct"></span></span>
    <span class="st-state" data-f="state"></span>
    ${d.src ? '' : `<span class="row">Queue<span class="slots" data-f="q"></span></span>`}
    ${Object.keys(s.needs).map(k => `<span class="row">${esc(comps[k].label)}<span class="slots" data-f="c-${k}"></span></span>`).join('')}
    ${d.consumable ? `<span class="row">${esc(d.consumable.label)}<span class="meter"><i data-f="meter"></i></span></span>` : ''}
    ${to ? `<span class="feeds">${to}</span>` : ''}
    <span class="bar"><i data-f="bar"></i></span>
  </button>`;
}
function put(e: CardEls, key: string, el: HTMLElement, html: string) { if (e.cache[key] !== html) { e.cache[key] = html; el.innerHTML = html; } }
function slotsQ(s: Station) {
  let h = '';
  for (let j = 0; j < s.qcap; j++) { const p = s.buf[j]; h += p ? (p.rw ? '<i class="rw"></i>' : '<i class="on"></i>') : '<i></i>'; }
  return h + s.rwq.map(() => '<i class="rw"></i>').join('');
}
function slotsN(n: number, cap: number) { let h = ''; for (let j = 0; j < cap; j++) h += j < n ? '<i class="on"></i>' : '<i></i>'; return h; }

function updateLine() {
  plant.lines.forEach((ln, li) => ln.st.forEach((s, si) => {
    const T = ln.takt();
    const e = cards[li][si];
    const cls = 'st ' + stateClass(s) + (li === sel.li && si === sel.si ? ' sel' : '') + (s.part && s.part.rw ? ' rw' : '') + (plant.mode === 'estop' ? ' estopped' : '') + (plant.andons.some(a => a.station === s) ? ' andon' : '');
    if (e.root.className !== cls) e.root.className = cls;
    put(e, 'state', e.state, stateText(s));
    put(e, 'ct', e.ct, ctText(s));
    e.ct.classList.toggle('over', s.effCycle > T);
    if (e.q) put(e, 'q', e.q, slotsQ(s));
    for (const k in e.comps) put(e, 'c' + k, e.comps[k], slotsN(s.comps[k], ln.def.components[k].cap));
    if (e.meter) { const c = s.def.consumable; e.meter.style.width = (s.level / c.capacity * 100).toFixed(1) + '%'; e.meter.classList.toggle('low', s.level <= c.capacity * c.warnAt); }
    e.bar.style.width = s.part ? Math.min(100, s.prog / s.ct * 100).toFixed(1) + '%' : '0';
  }));
  transferEls.forEach(({ el, conn }) => {
    const t = plant.station(conn.toLine, conn.toStation);
    (el.querySelector('[data-f="tq"]') as HTMLElement).innerHTML = slotsN(t.buf.length, t.qcap);
  });
}

function setKpi(el: HTMLElement, text: string, cls = '') { el.textContent = text; el.className = 'v' + (cls ? ' ' + cls : ''); }
function renderUI() {
  $('#clock').textContent = fmt(plant.t);
  const T = selLine().takt();
  plant.lines.forEach((ln, li) => {
    const k = kpiEls[li], unit = (ln.def.unitNames[ln.def.finalPrefix] || 'unit').toLowerCase() + 's';
    const jph = ln.jph();
    if (jph == null) { setKpi(k.jph, '—'); k.jphS.textContent = `${unit}/hr, warming up`; }
    else { const tgt = ln.target(), r = jph / tgt; setKpi(k.jph, jph.toFixed(0), r >= 1 ? 'ok' : r >= .9 ? 'warn' : 'alarm'); k.jphS.textContent = `${unit}/hr vs ${tgt} target`; }
    const f = ln.fpy();
    if (f == null) { setKpi(k.fpy, '—'); k.fpyS.textContent = `no ${unit} yet`; }
    else { setKpi(k.fpy, pct(f), f >= .97 ? '' : f >= .93 ? 'warn' : 'alarm'); k.fpyS.textContent = `${ln.rework} reworks, ${ln.scrap} scrapped units`; }
    const o = ln.lineOee(); setKpi(k.oee, o == null ? '—' : pct(o));
    setKpi(k.wip, String(ln.wip())); k.wipS.textContent = `${ln.good} out, ${ln.scrap} scrapped`;
  });

  const s = selStation(), ln = selLine(), o = ln.oee(s), d = s.def;
  $('#pLine').textContent = ln.def.name;
  $('#pName').textContent = d.name;
  const ps = $('#pState'); ps.textContent = stateText(s); ps.className = 'state ' + stateClass(s);
  $('#pRole').textContent = d.role || '';
  $('#pOp').textContent = `Operator: ${s.operator}`;
  ($('#stEstopBtn') as HTMLButtonElement).disabled = plant.mode === 'estop';
  const key = sel.li + ':' + sel.si;
  if (selShown !== key) { ($('#ct') as HTMLInputElement).value = String(s.ct); selShown = key; }
  $('#ctOut').textContent = String(s.ct);
  const effTxt = s.per > 1 ? `${s.effCycle} s per unit (${s.per} parts)` : `${s.effCycle} s`;
  $('#ctNote').textContent = s.effCycle > T ? `${effTxt} is slower than takt (${T.toFixed(1)} s). This station will limit output.` : `${effTxt}, within takt (${T.toFixed(1)} s). Design cycle ${s.ct0} s.`;
  ($('#faultBtn') as HTMLButtonElement).disabled = s.fault > 0;
  ($('#clearBtn') as HTMLButtonElement).disabled = !(s.fault > 0);
  const gb = $('#guardBtn') as HTMLButtonElement; gb.hidden = !d.robot;
  gb.textContent = s.guard ? 'Reset cell guard' : 'Break light curtain'; gb.disabled = !s.guard && s.fault > 0;
  const sb = $('#serviceBtn'); sb.hidden = !d.service; if (d.service) sb.textContent = d.service.label;
  const cb = $('#consumeBtn'); cb.hidden = !d.consumable; if (d.consumable) cb.textContent = `Change ${d.consumable.label.toLowerCase()}`;
  const t = plant.t || 1;
  const rows: [string, string | number][] = [['Availability', pct(o.A)], ['Performance', pct(o.P)], ['Quality', pct(o.Q)], ['OEE', pct(o.O)], ['Cycles completed', s.done], ['Starved', pct(s.starvedT / t)], ['Blocked', pct(s.blockedT / t)]];
  if (d.introduce && d.introduce.wearPerCycle) rows.push(['Cycles since service', s.wear], ['Defect risk per cycle', pct(ln.defectRate(s))]);
  if (d.consumable) rows.push([`${d.consumable.label} left`, pct(s.level / d.consumable.capacity)], ['Cycles until change', s.level]);
  if (d.checkTimer) rows.push(['Open time limit', fmtDur(d.checkTimer.limit)]);
  $('#pStats').innerHTML = rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');

  // Every line's stations, grouped under a header row for each line.
  $('#tbody').innerHTML = plant.lines.map((l, li) => `<tr class="grp"><th colspan="4">${esc(l.def.name)}</th></tr>` + l.st.map((x, i) => {
    const on = li === sel.li && i === sel.si;
    return `<tr data-li="${li}" data-i="${i}" aria-selected="${on}" tabindex="0">
    <td>${esc(x.name)}</td><td class="state ${stateClass(x)}">${stateLabel(x)}</td>
    <td class="num${x.effCycle > l.takt() ? ' over' : ''}">${x.effCycle} s</td><td class="num">${plant.t > 60 ? pct(l.oee(x).O) : '—'}</td></tr>`;
  }).join('')).join('');
  const multi = plant.lines.length > 1;
  // Root causes are stops that start at a station. Knock-on effects are the starved/blocked time they cause elsewhere.
  type Loss = { k: string; v: number; c: string };
  const causes: Loss[] = [], effects: Loss[] = [];
  plant.lines.forEach(l => l.st.forEach(x => {
    const n = (multi ? l.def.short + ' ' : '') + x.name;
    if (x.faultT > 1) causes.push({ k: `${n}, fault`, v: x.faultT, c: 'faulted' });
    if (x.plannedT > 1) causes.push({ k: `${n}, planned stop`, v: x.plannedT, c: 'planned' });
    if (x.blockedT > 1) effects.push({ k: `${n}, blocked`, v: x.blockedT, c: 'blocked' });
    for (const r in x.starvedBy) if (x.starvedBy[r] > 1) {
      const lbl = l.reasonLabel(x, r);
      if (r === 'consumable') causes.push({ k: `${n}, ${lbl} empty`, v: x.starvedBy[r], c: 'faulted' });
      else effects.push({ k: lbl ? `${n}, waiting for ${lbl}` : `${n}, starved`, v: x.starvedBy[r], c: 'starved' });
    }
  }));
  const keep = (a: Loss[], n: number) => a.sort((p, q) => q.v - p.v).filter(it => plant.t < 900 || it.v > 20).slice(0, n);
  const topC = keep(causes, 5), topE = keep(effects, 3);
  const max = Math.max(1, ...topC.map(it => it.v), ...topE.map(it => it.v));
  const bars = (a: Loss[]) => a.map(it => `<div class="pbar"><span>${esc(it.k)}</span><span class="val">${(it.v / 60).toFixed(1)} min</span><div class="track"><div class="fill ${it.c}" style="width:${(it.v / max * 100).toFixed(1)}%"></div></div></div>`).join('');
  $('#pareto').innerHTML = !topC.length && !topE.length
    ? '<p class="empty">Nothing lost yet. Inject a fault or slow a station to see where time goes.</p>'
    : `<h3 class="psub">Root causes</h3>${topC.length ? bars(topC) : '<p class="empty">No stops yet.</p>'}`
      + (topE.length ? `<h3 class="psub">Knock-on effects</h3>${bars(topE)}` : '');

  if (logShown !== plant.logVersion) {
    $('#log').innerHTML = plant.logs.map(e => `<li class="${e.kind}"><time>${fmt(e.t)}</time><span>${multi && e.line ? `<b class="tag">${e.line}</b> ` : ''}${esc(e.msg)}</span></li>`).join('');
    logShown = plant.logVersion;
  }
  renderPlantControl();
  $('#runBtn').textContent = running ? 'Pause' : 'Run';
  const ab = $('#autoBtn'); ab.textContent = autoOn ? 'Auto: on' : 'Auto: off'; ab.setAttribute('aria-pressed', String(autoOn));
  document.querySelectorAll<HTMLElement>('[data-speed]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.speed === speed)));
  renderVision();
  renderAndons();
}

// ---- Vision inspection panel (results come from vision.ts) ----
let visionShown = '';
function buildVisionPanel() {
  const style = document.createElement('style');
  style.textContent = `
    .vision-panel{border:1px solid rgba(128,128,128,.35);border-radius:10px;padding:12px 14px;margin:0 0 14px}
    .vision-panel h2{font-size:1.05rem;margin:0}
    .vi-hold-h{font-size:.95rem;margin:12px 0 4px}
    .an-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
    .an-list li{display:flex;gap:8px;align-items:center;flex-wrap:wrap;border-left:4px solid var(--warn);padding:4px 0 4px 8px}
    .an-list li span{flex:1;min-width:160px}
    .st.andon{box-shadow:0 0 0 3px var(--warn) inset}
    .vi-holds{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
    .vi-holds li{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .vi-holds li span{flex:1}
    .vi-sub{margin:2px 0 10px;opacity:.7;font-size:.8rem}
    .vi-imgs{display:grid;grid-template-columns:1fr 1fr;gap:8px}
    .vi-imgs figure{margin:0}
    .vi-imgs img{width:100%;border-radius:6px;display:block}
    .vi-imgs figcaption{font-size:.75rem;opacity:.7;margin-top:2px}
    .vi-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px;font-size:.85rem}
    .vi-badge{font-weight:700;padding:2px 8px;border-radius:999px;color:#fff;font-size:.8rem}
    .vi-badge.pass{background:#2e7d32}.vi-badge.review{background:#b26a00}.vi-badge.reject{background:#c62828}
    .vi-counts{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-top:10px;text-align:center}
    .vi-counts b{display:block;font-size:1.05rem}
    .vi-counts span{font-size:.72rem;opacity:.7}
    .vi-off{font-size:.85rem;opacity:.8}`;
  document.head.appendChild(style);
  const box = document.createElement('section');
  box.className = 'vision-panel';
  box.innerHTML = '<h2>Vision inspection</h2><p class="vi-sub">AI camera at the L1 Vision inspection station (PatchCore anomaly detection)</p><div id="viBody"></div>';
  const logCard = $('#log').parentElement;
  logCard.parentElement.insertBefore(box, logCard);
  // Andon calls from the station screens, with buttons for the supervisor.
  const an = document.createElement('section');
  an.className = 'vision-panel andon-panel';
  an.innerHTML = '<h2>Andon calls</h2><p class="vi-sub">From the station screens at <a href="http://localhost:8090/operator" target="_blank" rel="noopener">localhost:8090/operator</a></p><div id="anBody"></div>';
  box.parentElement.insertBefore(an, box);
}
// Release or rework buttons on the quality hold list.
document.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest('[data-hold]') as HTMLElement;
  if (!b) return;
  const h = plant.holds[+b.dataset.hold];
  if (h && !plant.decideHold(h, b.dataset.act === 'release', 'Supervisor')) plant.log('No room downstream yet. Try again in a moment.', 'warn');
  visionShown = ''; refresh();
});

let andonShown = '';
function renderAndons() {
  const key = plant.andons.map(a => `${a.id}:${a.ackAt}`).join(',') + '|' + Math.floor(plant.t / 10);
  if (key === andonShown) return;
  andonShown = key;
  $('#anBody').innerHTML = plant.andons.length
    ? `<ul class="an-list">${plant.andons.map(a => `<li><span><b>${esc(ANDON_LABEL[a.kind])}</b> at ${esc(a.line.def.short)} ${esc(a.station.name)}<br>
        <small>Called by ${esc(a.by)}, open ${fmtDur(plant.t - a.since)}${a.ackAt != null ? ` · ${esc(a.ackBy)} on the way` : ''}</small></span>
        ${a.ackAt == null ? `<button data-andon="${a.id}" data-act="ack">Acknowledge</button>` : ''}<button data-andon="${a.id}" data-act="close">Resolve</button></li>`).join('')}</ul>`
    : '<p class="vi-off">No open calls.</p>';
}
document.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest('[data-andon]') as HTMLElement;
  if (!b) return;
  const a = plant.andons.find(x => x.id === +b.dataset.andon);
  if (!a) return;
  if (b.dataset.act === 'ack') plant.ackAndon(a, 'Supervisor'); else plant.closeAndon(a, 'Supervisor');
  andonShown = ''; refresh();
});

function renderVision() {
  const offline = Date.now() < visionPausedUntil;
  const c = visionCounts, key = `${c.inspected}|${c.skipped}|${offline}|${plant.holds.map(h => h.part.id).join(',')}`;
  if (key === visionShown) return;
  visionShown = key;
  const r = visionLog[0];
  let html = '';
  if (offline) html += '<p class="vi-off">Inspector offline. Start it from the vision-inspector folder with <code>.venv\\Scripts\\python.exe service.py</code></p>';
  if (!r && !offline) html += '<p class="vi-off">Waiting for the first module at the camera…</p>';
  if (r) {
    const v = ['PASS', 'REVIEW', 'REJECT'].indexOf(r.verdict) >= 0 ? r.verdict : 'REVIEW';
    const bad = r.truth !== 'good';
    const agreeTxt = v === 'REVIEW' ? 'put on quality hold for a person' : (v === 'REJECT') === bad ? 'AI got it right' : bad ? 'AI missed it (escape)' : 'AI rejected a good module (false reject)';
    let agree = 0, review = 0, disagree = 0;
    for (const x of visionLog) {
      if (x.verdict === 'REVIEW') review++;
      else if ((x.verdict === 'REJECT') === (x.truth !== 'good')) agree++;
      else disagree++;
    }
    html += `<div class="vi-imgs">
      <figure><img src="data:image/png;base64,${r.photo}" alt="Module photo"><figcaption>Photo</figcaption></figure>
      <figure><img src="data:image/png;base64,${r.heatmap}" alt="Anomaly heatmap"><figcaption>Heatmap</figcaption></figure></div>
      <div class="vi-row"><span class="vi-badge ${v.toLowerCase()}">${v}</span><span>Score ${r.score.toFixed(2)}</span><span>${esc(r.part || 'module')} at ${fmt(r.simTime)}</span></div>
      <div class="vi-row">Cell top: ${bad ? `${esc(r.truth.replace(/_/g, ' '))} (damaged)` : 'good'}, ${agreeTxt}</div>
      <div class="vi-row">Last ${visionLog.length}: ${agree} agree, ${review} to review, ${disagree} disagree</div>`;
  }
  html += `<div class="vi-counts">
    <div><b>${c.inspected}</b><span>Inspected</span></div><div><b>${c.pass}</b><span>Pass</span></div>
    <div><b>${c.review}</b><span>Review</span></div><div><b>${c.reject}</b><span>Reject</span></div>
    <div><b>${c.skipped}</b><span>Skipped</span></div></div>`;
  html += `<h3 class="vi-hold-h">Quality hold (${plant.holds.length})</h3>`;
  html += plant.holds.length
    ? `<ul class="vi-holds">${plant.holds.map((h, i) => `<li><span><b>${esc(h.part.id || 'module')}</b> since ${fmt(h.since)}</span>
        <button data-hold="${i}" data-act="release">Release</button><button data-hold="${i}" data-act="rework">Rework</button></li>`).join('')}</ul>`
    : '<p class="vi-off">No modules on hold.</p>';
  $('#viBody').innerHTML = html;
}

// Plant control buttons and the warning banner (E-stop, controlled stop).
function renderPlantControl() {
  const m = plant.mode, b = $('#plantBanner');
  ($('#startAllBtn') as HTMLButtonElement).disabled = m === 'running' || m === 'estop';
  ($('#ctlStopBtn') as HTMLButtonElement).disabled = m !== 'running';
  ($('#estopBtn') as HTMLButtonElement).disabled = m === 'estop';
  const key = m + (m === 'estop' ? (plant.estopLatched ? ':latched' : ':released') : '');
  if (b.dataset.m === key) return;
  b.dataset.m = key; b.className = 'banner ' + m; b.hidden = m === 'running';
  // E-stop: 1. release the latched button at that station, 2. press the blue Reset there, 3. Start all.
  const step = plant.estopLatched ? `step 1 of 3: release the button at ${plant.estopWhere}` : `step 2 of 3: press Reset at ${plant.estopWhere}`;
  const text = m === 'estop' ? `E-STOP ACTIVE · button at ${plant.estopWhere} · ${fmt(plant.estopAt)} · ${step}`
    : m === 'stopping' ? 'Controlled stop in progress · finishing work in process'
    : m === 'stopped' ? 'All lines stopped · press Start all to resume' : '';
  b.setAttribute('role', m === 'estop' ? 'alert' : 'status');
  b.innerHTML = `<span>${text}</span>` + (m !== 'estop' ? '' : plant.estopLatched
    ? '<button id="releaseEstopBtn">Release E-stop button</button>'
    : '<button id="resetEstopBtn" class="resetblue">Reset</button>');
  const rel = document.getElementById('releaseEstopBtn');
  if (rel) rel.onclick = () => { plant.releaseEStop(plant.estopStation ? plant.estopStation.operator : SUPERVISOR); refresh(); };
  const r = document.getElementById('resetEstopBtn');
  if (r) r.onclick = () => { plant.resetEStop(plant.estopStation ? plant.estopStation.operator : SUPERVISOR); refresh(); };
}

function select(li: number, si: number) { sel = { li, si }; renderUI(); updateLine(); }
function refresh() { renderUI(); updateLine(); }

$('#tbody').addEventListener('click', e => { const tr = (e.target as HTMLElement).closest('tr'); if (tr && tr.dataset.i) select(+tr.dataset.li, +tr.dataset.i); });
$('#tbody').addEventListener('keydown', e => { const t = e.target as HTMLElement; if ((e.key === 'Enter' || e.key === ' ') && t.dataset.i) { e.preventDefault(); select(+t.dataset.li, +t.dataset.i); } });
$('#runBtn').onclick = () => { running = !running; renderUI(); };
$('#startAllBtn').onclick = () => { plant.startAll(); refresh(); };
$('#ctlStopBtn').onclick = () => { plant.controlledStop(); refresh(); };
$('#estopBtn').onclick = () => { plant.eStop(); refresh(); };
$('#stEstopBtn').onclick = () => { const s = selStation(); plant.eStop(`${s.line.def.short} ${s.name}`, s.operator, '', s); refresh(); };
$('#autoBtn').onclick = () => {
  autoOn = !autoOn;
  plant.log(autoOn ? 'Auto crew on: faults, maintenance and cycle times handled automatically' : 'Auto crew off');
  renderUI();
};
$('#driftBtn').onclick = () => {
  const cur = selStation();
  const pool = plant.lines.flatMap(l => l.st).filter(s => s.def.measure && s.driftRate === 0);
  const s = cur.def.measure && cur.driftRate === 0 ? cur : pool[Math.floor(Math.random() * pool.length)];
  if (s) { s.line.injectDrift(s); refresh(); }
};
document.querySelectorAll<HTMLElement>('[data-speed]').forEach(b => b.onclick = () => { speed = +b.dataset.speed; renderUI(); });
($('#randFaults') as HTMLInputElement).onchange = e => { plant.randomFaults = plant.randomEStops = (e.target as HTMLInputElement).checked; plant.log(plant.randomFaults ? 'Random faults and E-stops on' : 'Random faults and E-stops off'); };
$('#target').oninput = e => { plant.targetJPH = +(e.target as HTMLInputElement).value; $('#targetOut').textContent = String(plant.targetJPH); $('#taktOut').textContent = `takt ${plant.takt().toFixed(1)} s`; refresh(); };
$('#target').onchange = () => plant.log(`Target changed to ${plant.targetJPH}/hr`);
$('#ct').oninput = e => { selStation().ct = +(e.target as HTMLInputElement).value; refresh(); };
$('#ct').onchange = () => { const s = selStation(); plant.log(`${s.name} cycle time set to ${s.ct} s`, '', s.line); };
$('#faultBtn').onclick = () => { const s = selStation(); s.line.ioFault(s, 180); refresh(); };
$('#guardBtn').onclick = () => { const s = selStation(); if (s.guard) plant.resetGuard(s, SUPERVISOR); else plant.tripGuard(s); refresh(); };
$('#clearBtn').onclick = () => { const s = selStation(); s.line.clearFault(s); refresh(); };
$('#serviceBtn').onclick = () => { const s = selStation(); s.line.service(s); refresh(); };
$('#consumeBtn').onclick = () => { const s = selStation(); s.line.changeConsumable(s); refresh(); };
$('#resetBtn').onclick = () => {
  const rf = plant.randomFaults, tj = plant.targetJPH;
  plant = new Plant(PLANT_LINES, PLANT_CONNECTIONS); plant.randomFaults = plant.randomEStops = rf; plant.targetJPH = tj; spcClearSeries(plant); connectSpc(plant); visionReset(); connectVision(plant);
  plant.log(`Shift started. Target ${tj}/hr.`); build(); logShown = -1; selShown = ''; refresh();
};

// The plant runs on its own clock, separate from drawing. Browsers stop animation frames in a
// background tab, so stepping there would freeze the plant whenever the SPC monitor tab is in front.
// A worker's timer isn't throttled in the background; setInterval is the fallback if a worker can't start.
let lastStep = performance.now();
function stepPlant() {
  const now = performance.now();
  const real = Math.min((now - lastStep) / 1000, 5); lastStep = now;
  if (running) { let sim = real * speed; while (sim > 0) { const d = Math.min(0.5, sim); plant.step(d); if (autoOn && (plant.mode === 'running' || plant.mode === 'stopping')) autoCrew(plant, d); if (autoOn) { autoEStop(plant); if (plant.mode === 'running' || plant.mode === 'stopping') { autoHolds(plant); autoAndons(plant); } } sim -= d; } }
  spcTick(); // reports to the SPC monitor ride the same clock, so they keep going in a background tab
  stationTick(plant); // and so do the live station screens
}
function startPlantClock() {
  try {
    const src = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 100);'], { type: 'text/javascript' }));
    new Worker(src).onmessage = stepPlant;
  } catch {
    setInterval(stepPlant, 100);
  }
}

let last = performance.now(), uiT = 0, lineT = 0;
function frame(now: number) {
  const real = Math.min((now - last) / 1000, 0.25); last = now;
  lineT += real; if (lineT > 0.1) { lineT = 0; updateLine(); }
  uiT += real; if (uiT > 0.3) { uiT = 0; renderUI(); }
  requestAnimationFrame(frame);
}
// Match the target slider to the plant (a browser can restore an old slider value on reload).
($('#target') as HTMLInputElement).value = String(plant.targetJPH);
$('#targetOut').textContent = String(plant.targetJPH);
$('#taktOut').textContent = `takt ${plant.takt().toFixed(1)} s`;
plant.log(`Shift started. Target ${plant.targetJPH}/hr.`);
buildVisionPanel(); build(); refresh();
startPlantClock();
requestAnimationFrame(frame);
