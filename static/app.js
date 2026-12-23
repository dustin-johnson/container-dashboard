const $ = (id) => document.getElementById(id);
const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const settings = { tail: 200, timestamps: false, follow: true, labels: false, ...JSON.parse(localStorage.getItem('settings')) };
const restarting = new Set();
const current = () => decodeURIComponent(location.hash.slice(1));

let run = 0;
let timer;
let listText = '';
let lines = [];

async function api(path, options) {
  const response = await fetch(`api/containers${path}`, { redirect: 'manual', ...options });
  if (response.type === 'opaqueredirect' || response.status === 401) {
    location.reload();
    throw new Error('Signed out');
  }
  const text = await response.text();
  if (!response.ok) throw new Error(text.trim() || `HTTP ${response.status}`);
  return text;
}

async function refresh() {
  clearTimeout(timer);
  const id = ++run;
  const name = current();
  let failure = '';
  try {
    const text = await api(name ? `/${encodeURIComponent(name)}/logs?tail=${settings.tail}` : '');
    if (id !== run) return;
    if (name) renderLogs(text);
    else renderList(text);
  } catch (e) {
    if (id !== run) return;
    failure = e.message;
  }
  $('error').textContent = failure;
  if (!name || settings.follow) timer = setTimeout(refresh, name ? 1000 : 5000);
}

function show() {
  const name = current();
  $('list').hidden = name !== '';
  $('logs').hidden = name === '';
  $('name').textContent = name;
  $('restart').disabled = restarting.has(name);
  document.title = name || 'Containers';
  $('output').replaceChildren();
  lines = [];
  listText = '';
  refresh();
}

async function restart(name) {
  if (!confirm(`Restart ${name}?`)) return;
  const update = () => {
    $('restart').disabled = restarting.has(current());
    listText = '';
    refresh();
  };
  restarting.add(name);
  update();
  try {
    await api(`/${encodeURIComponent(name)}/restart`, { method: 'POST' });
  } catch (e) {
    alert(`No confirmation that ${name} restarted: ${e.message}`);
  }
  restarting.delete(name);
  update();
}

const isUp = (c) => c.state === 'running' || c.state === 'paused';
const isProblem = (c) => c.health === 'unhealthy' || !(isUp(c) || c.state === 'created' || c.status.startsWith('Exited (0)'));

function renderList(text) {
  if (text === listText) return;
  listText = text;
  const containers = JSON.parse(text).sort((a, b) => isProblem(b) - isProblem(a) || a.name.localeCompare(b.name));
  const up = containers.filter(isUp).length;
  const problems = containers.filter(isProblem).length;
  $('summary').textContent = `${up} of ${containers.length} up` + (problems ? `, ${problems} with problems` : '');
  document.title = problems ? `(${problems}) Containers` : 'Containers';
  $('containers').replaceChildren(...containers.map(row));
}

function row(c) {
  const up = isUp(c);
  const stateClass = c.state === 'running' ? 'good' : isProblem(c) && !up ? 'bad' : 'warn';
  const healthClass = { healthy: 'good', unhealthy: 'bad', starting: 'warn' }[c.health] ?? 'none';
  const busy = restarting.has(c.name);
  return el('tr', {},
    el('td', {}, el('div', { className: 'name' }, c.name), el('div', { className: 'image' }, c.image)),
    el('td', { className: stateClass }, up ? c.state : c.status),
    el('td', { className: up ? '' : 'none' }, up ? c.status.replace(/^Up | \(Paused\)$/g, '') : '—'),
    el('td', { className: healthClass }, c.health || '—'),
    el('td', {}, labels(c)),
    el('td', {},
      el('a', { className: 'button', href: `#${encodeURIComponent(c.name)}` }, 'Logs'),
      el('button', { disabled: busy, onclick: () => restart(c.name) }, busy ? 'Restarting…' : 'Restart')));
}

function labels(c) {
  const id = `labels-${c.name}`;
  const entries = Object.entries(c.labels ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return el('details', { id, open: $(id)?.open ?? settings.labels },
    el('summary', {}, `${entries.length} labels`),
    ...entries.map(([key, value]) => el('div', { className: 'label' }, `${key}=${value}`)));
}

function renderLogs(text) {
  const output = $('output');
  const next = text.split('\n');
  if (next.at(-1) === '') next.pop();
  const pinned = output.scrollHeight - output.scrollTop - output.clientHeight < 20;

  const from = lines.indexOf(next[0]);
  let keep = from < 0 ? 0 : lines.length - from;
  if (!lines.slice(lines.length - keep).every((line, i) => line === next[i])) keep = 0;
  for (let i = lines.length - keep; i > 0; i--) output.firstChild.remove();
  output.append(...next.slice(keep).map(logLine));
  lines = next;

  if (pinned) output.scrollTop = output.scrollHeight;
}

function logLine(line) {
  const [, time, message] = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})\d*Z ?(.*)$/s.exec(line) ?? [, '', line];
  const text = message.replace(/\r$/, '').replace(/\x1b\[[\d;?]*[A-Za-z]/g, '');
  const local = time && `${new Date(`${time}Z`).toLocaleString('sv-SE')}${time.slice(19)}  `;
  return el('div', {}, el('time', {}, local), text);
}

for (const [id, property] of [['tail', 'valueAsNumber'], ['timestamps', 'checked'], ['follow', 'checked'], ['labels', 'checked']]) {
  const input = $(id);
  input[property] = settings[id];
  input.addEventListener('change', () => {
    if (!input.reportValidity()) return;
    settings[id] = input[property];
    localStorage.setItem('settings', JSON.stringify(settings));
    $('output').classList.toggle('timestamps', settings.timestamps);
    if (id === 'labels') for (const details of document.querySelectorAll('details')) details.open = settings.labels;
    else refresh();
  });
}
$('output').classList.toggle('timestamps', settings.timestamps);
$('refresh').addEventListener('click', refresh);
$('restart').addEventListener('click', () => restart(current()));
addEventListener('hashchange', show);
show();
