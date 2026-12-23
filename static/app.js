const $ = (id) => document.getElementById(id);
const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const settings = { tail: 200, timestamps: false, follow: true, followList: true, ...JSON.parse(localStorage.getItem('settings')) };
const toggles = ['timestamps', 'follow', 'followList'];
const restarting = new Set();
const current = () => decodeURIComponent(location.hash.slice(1));

let run = 0;
let timer;
let listText = '';
let lines = [];
let anchor = null; // topmost visible log line and its position, or null to follow the newest line
let settled = 0; // log scroll position after the last render

async function api(path, options) {
  const response = await fetch(`api/containers${path}`, { redirect: 'manual', ...options });
  if (response.type === 'opaqueredirect' || response.status === 401) throw new Error('Signed out. Reload the page to sign in.');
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
  if (name ? settings.follow : settings.followList) timer = setTimeout(refresh, name ? 1000 : 5000);
}

function show() {
  const name = current();
  $('list').hidden = name !== '';
  $('logs').hidden = name === '';
  $('name').textContent = name;
  document.title = name || 'Containers';
  $('output').replaceChildren();
  lines = [];
  anchor = null;
  settled = 0;
  listText = '';
  refresh();
}

async function restart(name) {
  if (!confirm(`Restart ${name}?`)) return;
  const update = () => {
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
  document.title = problems ? `(${problems}) Containers` : 'Containers';
  keepRowsStill(() => {
    $('summary').textContent = `${up} of ${containers.length} up` + (problems ? `, ${problems} with problems` : '');
    $('containers').replaceChildren(...containers.map(row));
  });
}

function keepRowsStill(update) {
  const list = $('list');
  const view = list.getBoundingClientRect();
  const visible = [...$('containers').children]
    .map((tr) => ({ id: tr.id, box: tr.getBoundingClientRect() }))
    .filter(({ box }) => box.bottom > view.top && box.top < view.bottom);
  update();
  if (list.scrollTop === 0) return;
  const shifts = visible.filter(({ id }) => $(id)).map(({ id, box }) => $(id).getBoundingClientRect().top - box.top);
  const shift = shifts.sort((a, b) => a - b)[shifts.length >> 1] ?? 0;
  if (Math.abs(shift) >= 1) list.scrollTop += shift;
}

function row(c) {
  const up = isUp(c);
  const stateClass = c.state === 'running' ? 'good' : isProblem(c) && !up ? 'bad' : 'warn';
  const healthClass = { healthy: 'good', unhealthy: 'bad', starting: 'warn' }[c.health] ?? 'none';
  const actions = $('actions').content.cloneNode(true);
  const [logsLink, restartButton] = actions.children;
  logsLink.href = `#${encodeURIComponent(c.name)}`;
  logsLink.ariaLabel = `Logs for ${c.name}`;
  restartButton.ariaLabel = `Restart ${c.name}`;
  restartButton.disabled = restarting.has(c.name);
  restartButton.addEventListener('click', () => restart(c.name));
  return el('tr', { id: `row-${c.name}` },
    el('td', {}, el('div', { className: 'name' }, c.name), el('div', { className: 'image' }, c.image)),
    el('td', { className: stateClass }, up ? c.state : c.status),
    el('td', { className: up ? '' : 'none' }, up ? c.status.replace(/^Up | \(Paused\)$/g, '') : '—'),
    el('td', { className: healthClass }, c.health || '—'),
    el('td', {}, labels(c)),
    el('td', {}, actions));
}

function labels(c) {
  const id = `labels-${c.name}`;
  const entries = Object.entries(c.labels ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return el('details', { id, open: $(id)?.open },
    el('summary', {}, `${entries.length} labels`),
    ...entries.map(([key, value]) => el('div', { className: 'label' }, `${key}=${value}`)));
}

function renderLogs(text) {
  savePlace();
  const output = $('output');
  const next = text.split('\n');
  if (next.at(-1) === '') next.pop();

  const from = lines.indexOf(next[0]);
  let keep = from < 0 ? 0 : lines.length - from;
  if (!lines.slice(lines.length - keep).every((line, i) => line === next[i])) keep = 0;
  for (let i = lines.length - keep; i > 0; i--) output.firstChild.remove();
  output.append(...next.slice(keep).map(logLine));
  lines = next;
  restorePlace();
}

const lineTop = (index) => $('output').children[index].getBoundingClientRect().top - $('output').getBoundingClientRect().top;

function savePlace() {
  const output = $('output');
  if (output.scrollTop === settled) return;
  settled = output.scrollTop;
  anchor = output.scrollHeight - output.clientHeight - settled < 2 ? null : topLine();
}

function topLine() {
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lineTop(middle + 1) > 0) high = middle;
    else low = middle + 1;
  }
  return { line: lines[low], top: lineTop(low) };
}

function restorePlace() {
  const output = $('output');
  const index = anchor ? lines.indexOf(anchor.line) : -1;
  if (!anchor) {
    output.scrollTop = output.scrollHeight;
  } else if (index >= 0) {
    const shift = lineTop(index) - anchor.top;
    if (Math.abs(shift) >= 1) output.scrollTop += shift;
  } else {
    output.scrollTop = 0;
    anchor = lines.length ? topLine() : null;
  }
  settled = output.scrollTop;
}

function parseLine(line) {
  const [, time, message] = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})\d*Z ?(.*)$/s.exec(line) ?? [, '', line];
  const text = message.replace(/\r$/, '').replace(/\x1b\[[\d;?]*[A-Za-z]/g, '');
  const local = time && `${new Date(`${time}Z`).toLocaleString('sv-SE')}${time.slice(19)}  `;
  return { local, text };
}

function logLine(line) {
  const { local, text } = parseLine(line);
  return el('div', {}, el('time', {}, local), text);
}

function download() {
  const content = lines.map(parseLine).map(({ local, text }) => `${settings.timestamps ? local : ''}${text}\n`);
  const url = URL.createObjectURL(new Blob(content, { type: 'text/plain' }));
  const stamp = new Date().toLocaleString('sv-SE').replace(' ', '_').replaceAll(':', '-');
  el('a', { href: url, download: `${current()}_${stamp}.log` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function apply() {
  localStorage.setItem('settings', JSON.stringify(settings));
  $('tail').value = settings.tail;
  for (const key of toggles) $(key).ariaPressed = settings[key];
  $('output').classList.toggle('timestamps', settings.timestamps);
}

function change(key, value) {
  settings[key] = value;
  apply();
  refresh();
}

if (![...$('tail').options].some((option) => Number(option.value) === settings.tail)) settings.tail = 200;
apply();
$('tail').addEventListener('change', () => change('tail', Number($('tail').value)));
for (const key of toggles) $(key).addEventListener('click', () => change(key, !settings[key]));
$('download').addEventListener('click', download);
$('output').addEventListener('scroll', savePlace);
new ResizeObserver(restorePlace).observe($('output'));
addEventListener('hashchange', show);
show();
