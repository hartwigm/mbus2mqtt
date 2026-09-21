const esc = (s: string) => s.replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c] as string));

// `ident` = "Gerätename · Standort" — shown before login so a box can be
// identified on-site without the password.
export function loginHtml(error?: string, ident?: string): string {
  const msg = error ? `<div class="err">${esc(error)}</div>` : '';
  const identHtml = ident ? `<div class="ident">${esc(ident)}</div>` : '';
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>mbus2mqtt — Login${ident ? ` — ${esc(ident)}` : ''}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
  .card { padding: 2rem; border: 1px solid #ccc; border-radius: 8px; min-width: 280px; }
  @media (prefers-color-scheme: dark) { .card { border-color: #444; } }
  h1 { font-size: 1.1rem; margin: 0 0 1rem; }
  .ident { margin: -.6rem 0 1rem; color: #888; font-size: .9rem; }
  label { display: block; font-size: .85rem; margin-bottom: .3rem; color: #666; }
  input { width: 100%; padding: .5rem; font-size: 1rem; box-sizing: border-box; border: 1px solid #aaa; border-radius: 4px; background: transparent; color: inherit; }
  button { margin-top: 1rem; width: 100%; padding: .6rem; font-size: 1rem; border: 1px solid #666; background: #f5f5f5; cursor: pointer; border-radius: 4px; }
  @media (prefers-color-scheme: dark) { button { background: #333; color: #eee; border-color: #555; } }
  .err { padding: .5rem; margin-bottom: 1rem; background: #f8d7da; color: #721c24; border-radius: 4px; font-size: .9rem; }
  @media (prefers-color-scheme: dark) { .err { background: #3a1e22; color: #e09aa0; } }
</style>
</head>
<body>
  <form class="card" method="POST" action="/login" autocomplete="off">
    <h1>mbus2mqtt</h1>
    ${identHtml}
    ${msg}
    <label for="pw">Passwort</label>
    <input id="pw" name="password" type="password" autofocus required>
    <button type="submit">Anmelden</button>
  </form>
</body>
</html>
`;
}

export const INDEX_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>mbus2mqtt</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 1rem; max-width: 900px; margin: 0 auto; }
  h1 { margin: 0 0 .25rem; font-size: 1.4rem; }
  .sub { color: #888; font-size: .9rem; margin-bottom: 1rem; }
  .bar { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; margin-bottom: 1rem; }
  button { padding: .5rem 1rem; border: 1px solid #666; background: #f5f5f5; cursor: pointer; border-radius: 4px; font-size: .95rem; }
  button:hover { background: #e8e8e8; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  @media (prefers-color-scheme: dark) { button { background: #333; color: #eee; border-color: #555; } button:hover { background: #444; } }
  table { width: 100%; border-collapse: collapse; font-size: .9rem; }
  th, td { text-align: left; padding: .4rem .5rem; border-bottom: 1px solid #ddd; }
  @media (prefers-color-scheme: dark) { th, td { border-color: #333; } }
  th { font-weight: 600; background: rgba(0,0,0,.03); }
  @media (prefers-color-scheme: dark) { th { background: rgba(255,255,255,.05); } }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .muted { color: #888; }
  .ok   { color: #2a8a2a; }
  .warn { color: #c07000; }
  .err  { color: #c02020; }
  .badge { display: inline-block; padding: .1rem .4rem; border-radius: 3px; font-size: .75rem; font-weight: 600; }
  .b-found   { background: #d4edda; color: #155724; }
  .b-missing { background: #f8d7da; color: #721c24; }
  .b-new     { background: #cce5ff; color: #004085; }
  button.add-dev { border: 1px solid currentColor; padding: .1rem .5rem; font-size: .75rem; }
  @media (prefers-color-scheme: dark) {
    .b-found   { background: #1e3a24; color: #8fd39a; }
    .b-missing { background: #3a1e22; color: #e09aa0; }
    .b-new     { background: #1e2f4a; color: #9ab8d9; }
  }
  .section { margin-top: 1.5rem; }
  .section h2 { font-size: 1.05rem; margin: 0 0 .5rem; }
  .status { padding: .4rem .6rem; border-radius: 4px; font-size: .9rem; background: #fff3cd; color: #856404; margin-left: .5rem; }
  @media (prefers-color-scheme: dark) { .status { background: #3a3620; color: #e0d28a; } }
  .spinner { display: inline-block; width: .8rem; height: .8rem; border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%; animation: spin .7s linear infinite; vertical-align: -1px; margin-right: .3rem; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .dot { display: inline-block; width: .6rem; height: .6rem; border-radius: 50%; margin-right: .4rem; vertical-align: 0; }
  .dot-ok      { background: #2a8a2a; }
  .dot-warn    { background: #c07000; }
  .dot-off     { background: #c02020; }
  .dot-unknown { background: #999; }
  .foot { margin-top: 2rem; padding-top: .75rem; border-top: 1px solid #ddd; color: #999; font-size: .78rem; text-align: center; }
  @media (prefers-color-scheme: dark) { .foot { border-color: #333; } }
</style>
</head>
<body>
  <h1>mbus2mqtt — <span id="prop">…</span></h1>
  <div class="sub" id="ident" hidden></div>
  <div class="sub" id="sub">Lade…</div>
  <div class="sub" id="mqtt-status"><span class="dot dot-unknown"></span>MQTT: <span id="mqtt-text">…</span></div>

  <div class="bar">
    <button id="refresh">Aktualisieren</button>
    <button id="readout">Sofort-Lesung &amp; Senden</button>
    <button id="scan">Rescan</button>
    <button id="restart">Neustart</button>
    <button id="update">Update</button>
    <span id="scan-status"></span>
    <span style="margin-left:auto"><button id="logout">Abmelden</button></span>
  </div>

  <div class="section">
    <h2>USB-Ports</h2>
    <table id="porttable">
      <thead><tr>
        <th>Port</th><th>Pfad</th><th class="num">Baud</th><th class="num">Geräte</th><th>Letzte Lesung</th><th>Status</th>
      </tr></thead>
      <tbody></tbody>
    </table>
  </div>

  <div class="section">
    <h2>Konfigurierte Geräte</h2>
    <table id="devtable">
      <thead><tr>
        <th>Name</th><th>Medium</th><th>Port</th><th class="num">Wert</th><th>Letzte Lesung</th><th>Status</th>
      </tr></thead>
      <tbody></tbody>
    </table>
  </div>

  <div class="section" id="readout-section" style="display:none">
    <h2>Sofort-Lesung</h2>
    <div id="readout-summary" class="sub"></div>
    <table id="readouttable">
      <thead><tr>
        <th>Name</th><th>Medium</th><th class="num">Wert</th><th>Status</th>
      </tr></thead>
      <tbody></tbody>
    </table>
  </div>

  <div class="section" id="scan-section" style="display:none">
    <h2>Scan-Ergebnis</h2>
    <div id="scan-summary" class="sub"></div>
    <table id="scantable">
      <thead><tr>
        <th>Secondary Address</th><th>Port</th><th>Name</th><th>Status</th>
      </tr></thead>
      <tbody></tbody>
    </table>
  </div>

  <div class="foot" id="version">…</div>

<script>
const $ = (sel) => document.querySelector(sel);
const fmtTime = (iso) => iso ? new Date(iso).toLocaleString('de-DE') : '—';
const fmtValue = (v, u) => v == null ? '—' : (Number(v).toLocaleString('de-DE', { maximumFractionDigits: 4 }) + (u ? ' ' + u : ''));

async function loadDevices() {
  const r = await fetch('/api/devices');
  const data = await r.json();
  $('#prop').textContent = data.property;
  const identParts = [];
  if (data.gateway_name) identParts.push('Gerät: ' + data.gateway_name);
  if (data.location) identParts.push('Standort: ' + data.location);
  $('#ident').textContent = identParts.join(' · ');
  $('#ident').hidden = identParts.length === 0;
  document.title = ['mbus2mqtt', data.property, data.gateway_name, data.location].filter(Boolean).join(' — ');
  const count = data.devices.filter(d => !d.virtual).length;
  const virtualCount = data.devices.length - count;
  $('#sub').textContent = count + ' Gerät(e) konfiguriert' + (virtualCount ? ' + ' + virtualCount + ' virtuell' : '');
  renderMqttStatus(data.mqtt);
  renderPorts(data.ports);
  if (data.version) $('#version').textContent = 'mbus2mqtt ' + data.version;
  const tbody = $('#devtable tbody');
  tbody.innerHTML = '';
  for (const d of data.devices) {
    const tr = document.createElement('tr');
    const statusCell = d.errors > 0
      ? '<span class="err">' + d.errors + ' Fehler</span>'
      : (d.last_read ? '<span class="ok">OK</span>' : '<span class="muted">—</span>');
    const mediumCell = d.virtual
      ? d.medium + ' <span class="badge b-new">virtuell</span>'
      : d.medium;
    tr.innerHTML =
      '<td>' + escapeHtml(d.name) + '<br><span class="muted">' + d.secondary_address + '</span></td>' +
      '<td>' + mediumCell + '</td>' +
      '<td>' + d.port + '</td>' +
      '<td class="num">' + fmtValue(d.last_value, d.last_unit) + '</td>' +
      '<td>' + fmtTime(d.last_read) + '</td>' +
      '<td>' + statusCell + '</td>';
    tbody.appendChild(tr);
  }
}

const PORT_HEALTH = {
  ok:       { dot: 'dot-ok',      cls: 'ok',   text: 'verbunden' },
  degraded: { dot: 'dot-warn',    cls: 'warn', text: 'Lesefehler' },
  idle:     { dot: 'dot-unknown', cls: 'muted', text: 'verbunden, noch keine Lesung' },
  offline:  { dot: 'dot-off',     cls: 'err',  text: 'getrennt' },
  missing:  { dot: 'dot-off',     cls: 'err',  text: 'USB nicht gefunden' },
};

function renderPorts(ports) {
  const tbody = $('#porttable tbody');
  tbody.innerHTML = '';
  if (!ports || !ports.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">Keine Ports konfiguriert</td></tr>';
    return;
  }
  for (const p of ports) {
    const h = PORT_HEALTH[p.health] || PORT_HEALTH.idle;
    let label = h.text;
    if (p.health === 'degraded') label += ' (' + p.error_devices + '/' + p.device_count + ')';
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td>' + escapeHtml(p.alias) + '</td>' +
      '<td class="muted">' + escapeHtml(p.path) + '</td>' +
      '<td class="num">' + p.baud_rate + '</td>' +
      '<td class="num">' + p.device_count + '</td>' +
      '<td>' + fmtTime(p.last_read) + '</td>' +
      '<td><span class="dot ' + h.dot + '"></span><span class="' + h.cls + '">' + label + '</span></td>';
    tbody.appendChild(tr);
  }
}

function renderMqttStatus(m) {
  const dot = $('#mqtt-status .dot');
  const text = $('#mqtt-text');
  if (!m) {
    dot.className = 'dot dot-unknown';
    text.textContent = 'unbekannt';
    return;
  }
  if (m.connected) {
    dot.className = 'dot dot-ok';
    text.innerHTML = '<span class="ok">verbunden</span> (' + escapeHtml(m.broker) + ')';
  } else {
    dot.className = 'dot dot-off';
    text.innerHTML = '<span class="err">getrennt</span> (' + escapeHtml(m.broker) + ')';
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function startScan() {
  $('#scan').disabled = true;
  $('#refresh').disabled = true;
  $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>Scan läuft — kann mehrere Minuten dauern</span>';
  try {
    const r = await fetch('/api/scan', { method: 'POST' });
    if (!r.ok) {
      const err = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
      throw new Error(err.error || 'Scan fehlgeschlagen');
    }
    // Poll until done
    while (true) {
      await new Promise(res => setTimeout(res, 2000));
      const s = await fetch('/api/scan').then(x => x.json());
      if (s.status === 'done') {
        renderScan(s);
        break;
      }
      if (s.status === 'error') {
        $('#scan-status').innerHTML = '<span class="status err">Fehler: ' + escapeHtml(s.error || 'unbekannt') + '</span>';
        break;
      }
      const elapsed = Math.round((Date.now() - new Date(s.started_at).getTime()) / 1000);
      $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>Scan läuft… ' + elapsed + 's</span>';
    }
  } catch (e) {
    $('#scan-status').innerHTML = '<span class="status err">' + escapeHtml(e.message) + '</span>';
  } finally {
    $('#scan').disabled = false;
    $('#refresh').disabled = false;
    await loadDevices();
  }
}

async function startReadout() {
  $('#readout').disabled = true;
  $('#refresh').disabled = true;
  $('#scan').disabled = true;
  $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>Lesung läuft — alle Zähler werden gelesen und gesendet…</span>';
  try {
    const r = await fetch('/api/readout', { method: 'POST' });
    if (!r.ok) {
      const err = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
      throw new Error(err.error || 'Lesung fehlgeschlagen');
    }
    while (true) {
      await new Promise(res => setTimeout(res, 1500));
      const s = await fetch('/api/readout').then(x => x.json());
      if (s.status === 'done') { renderReadout(s); break; }
      if (s.status === 'error') {
        $('#scan-status').innerHTML = '<span class="status err">Fehler: ' + escapeHtml(s.error || 'unbekannt') + '</span>';
        break;
      }
      const elapsed = Math.round((Date.now() - new Date(s.started_at).getTime()) / 1000);
      $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>Lesung läuft… ' + elapsed + 's</span>';
    }
  } catch (e) {
    $('#scan-status').innerHTML = '<span class="status err">' + escapeHtml(e.message) + '</span>';
  } finally {
    $('#readout').disabled = false;
    $('#refresh').disabled = false;
    $('#scan').disabled = false;
    await loadDevices();
  }
}

function renderReadout(job) {
  $('#readout-section').style.display = '';
  const rows = [];
  let okCount = 0, failCount = 0;
  for (const e of job.results) {
    const ok = e.ok;
    ok ? okCount++ : failCount++;
    const status = ok
      ? '<span class="ok">✓ gesendet</span>'
      : '<span class="err">✗ keine Antwort</span>';
    rows.push(
      '<tr>' +
      '<td>' + escapeHtml(e.name) + '<br><span class="muted">' + e.secondary_address + '</span></td>' +
      '<td>' + e.medium + '</td>' +
      '<td class="num">' + fmtValue(e.value, e.unit) + '</td>' +
      '<td>' + status + '</td>' +
      '</tr>'
    );
  }
  $('#readouttable tbody').innerHTML = rows.join('');
  const elapsed = job.finished_at
    ? Math.round((new Date(job.finished_at).getTime() - new Date(job.started_at).getTime()) / 1000)
    : null;
  const via = job.trigger === 'http' ? ' (per HTTP-Trigger)' : '';
  $('#readout-summary').textContent =
    okCount + ' gesendet, ' + failCount + ' ohne Antwort' +
    (elapsed !== null ? ' (Dauer ' + elapsed + 's)' : '') + via;
  $('#scan-status').innerHTML = '<span class="status ok">Lesung abgeschlossen — ' + okCount + ' Zähler gesendet</span>';
}

let lastScan = null;

function renderScan(job) {
  lastScan = job;
  $('#scan-section').style.display = '';
  const rows = [];
  let foundCount = 0, missingCount = 0, newCount = 0;
  for (const entry of job.entries) {
    let badge = '';
    if (entry.state === 'found')   { badge = '<span class="badge b-found">✓ gefunden</span>';   foundCount++; }
    if (entry.state === 'missing') { badge = '<span class="badge b-missing">✗ nicht gefunden</span>'; missingCount++; }
    if (entry.state === 'new') {
      badge = '<button class="badge b-new add-dev" title="Zähler in die Config aufnehmen" data-addr="' +
        escapeHtml(entry.secondary_address) + '">+ neu</button>';
      newCount++;
    }
    const nameCell = entry.state === 'new'
      ? '<span class="muted">' + escapeHtml(entry.name || '') + (entry.medium ? ' (' + escapeHtml(entry.medium) + ')' : '') + '</span>'
      : escapeHtml(entry.name || '');
    rows.push(
      '<tr>' +
      '<td>' + entry.secondary_address + '</td>' +
      '<td>' + (entry.port || '—') + '</td>' +
      '<td>' + nameCell + '</td>' +
      '<td>' + badge + '</td>' +
      '</tr>'
    );
  }
  $('#scantable tbody').innerHTML = rows.join('');
  const elapsed = job.finished_at
    ? Math.round((new Date(job.finished_at).getTime() - new Date(job.started_at).getTime()) / 1000)
    : null;
  $('#scan-summary').textContent =
    foundCount + ' gefunden, ' + missingCount + ' fehlend, ' + newCount + ' neu' +
    (elapsed !== null ? ' (Dauer ' + elapsed + 's)' : '');
  $('#scan-status').innerHTML = '<span class="status ok">Scan abgeschlossen</span>';
}

$('#refresh').addEventListener('click', loadDevices);
$('#readout').addEventListener('click', startReadout);
$('#scan').addEventListener('click', startScan);

// "+ neu" in the scan result: read the meter once (medium/unit factor), add it
// to the config and restart the service.
$('#scantable').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('.add-dev');
  if (!btn || !lastScan) return;
  const entry = lastScan.entries.find(e => e.secondary_address === btn.dataset.addr);
  if (!entry) return;
  const name = prompt('Zähler ' + entry.secondary_address + ' (Port ' + entry.port + ') aufnehmen.\\nName:', entry.name || '');
  if (name === null) return;
  document.querySelectorAll('.add-dev').forEach(b => b.disabled = true);
  $('#scan').disabled = true;
  $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>Zähler wird gelesen und aufgenommen…</span>';
  try {
    const r = await fetch('/api/devices/add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secondary_address: entry.secondary_address, port: entry.port, name: name.trim() }),
    });
    const res = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(res.error || ('HTTP ' + r.status));
    const d = res.device;
    entry.state = 'found';
    entry.name = d.name;
    renderScan(lastScan);
    $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>' + escapeHtml(d.name) +
      ' aufgenommen (' + escapeHtml(d.medium) + ', Faktor ' + d.value_factor + ') — Dienst startet neu…</span>';
    const ok = await waitForServer(60000);
    if (ok) {
      $('#scan-status').innerHTML = '<span class="status ok">' + escapeHtml(d.name) + ' aufgenommen — Dienst läuft</span>';
      await loadDevices();
    } else {
      $('#scan-status').innerHTML = '<span class="status err">Dienst antwortet nicht — bitte manuell prüfen</span>';
    }
  } catch (e) {
    renderScan(lastScan);
    $('#scan-status').innerHTML = '<span class="status err">Aufnahme fehlgeschlagen: ' + escapeHtml(e.message) + '</span>';
  } finally {
    $('#scan').disabled = false;
  }
});
$('#logout').addEventListener('click', async () => {
  await fetch('/logout', { method: 'POST' });
  location.href = '/login';
});

async function waitForServer(maxWaitMs) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch('/api/devices', { cache: 'no-store' });
      if (r.ok) return true;
      if (r.status === 401) { location.href = '/login'; return true; }
    } catch (_) { /* server down, keep polling */ }
    await new Promise(res => setTimeout(res, 1500));
  }
  return false;
}

$('#restart').addEventListener('click', async () => {
  if (!confirm('Dienst neu starten?')) return;
  $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>Neustart läuft…</span>';
  await fetch('/api/restart', { method: 'POST' }).catch(() => {});
  const ok = await waitForServer(60000);
  if (ok) {
    $('#scan-status').innerHTML = '<span class="status ok">Dienst läuft wieder</span>';
    await loadDevices();
  } else {
    $('#scan-status').innerHTML = '<span class="status err">Dienst antwortet nicht — bitte manuell prüfen</span>';
  }
});

$('#update').addEventListener('click', async () => {
  if (!confirm('mbus2mqtt von GitHub aktualisieren und neu starten?\\n(Kann 1–3 Minuten dauern)')) return;
  $('#scan-status').innerHTML = '<span class="status"><span class="spinner"></span>Update läuft — Dienst wird gestoppt, gebaut und neu gestartet…</span>';
  await fetch('/api/update', { method: 'POST' }).catch(() => {});
  const ok = await waitForServer(5 * 60 * 1000);
  if (ok) {
    $('#scan-status').innerHTML = '<span class="status ok">Update abgeschlossen — Dienst läuft</span>';
    await loadDevices();
  } else {
    $('#scan-status').innerHTML = '<span class="status err">Update-Timeout — per SSH prüfen: <code>journalctl -u mbus2mqtt -f</code></span>';
  }
});

// On load: show devices + any recent scan result
loadDevices().catch(e => $('#sub').textContent = 'Fehler: ' + e.message);
// Auto-refresh devices + MQTT status every 15s (skip while a job is running)
setInterval(() => {
  if ($('#scan').disabled || $('#readout').disabled) return;
  loadDevices().catch(() => {});
}, 15000);
fetch('/api/scan').then(r => r.json()).then(s => {
  if (s.status === 'done' || s.status === 'running') renderScan(s);
});
fetch('/api/readout').then(r => r.json()).then(s => {
  if (s.status === 'done') renderReadout(s);
});
</script>
</body>
</html>
`;
