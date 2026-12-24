const $ = (id) => document.getElementById(id);
const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const settings = { tail: 200, timestamps: false, wrap: true, follow: true, followList: true, ...JSON.parse(localStorage.getItem('settings')) };
const toggles = ['timestamps', 'wrap', 'follow', 'followList'];
const busy = new Map(); // container name to the action under way
const current = () => decodeURIComponent(location.hash.slice(1));

let run = 0;
let timer;
let retries = 0;
let listText = '';
let held = null; // row being held, or still showing its hint
let hintTimer;
let lines = [];
let pinned = true; // near the newest line, so keep following it
let down = false; // last scrolled towards the newest line
let mark = null; // a line and where it was, to tell scrolling from old lines being dropped
let markTop = 0;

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
    retries = 0;
    if (name) renderLogs(text);
    else renderList(text);
  } catch (e) {
    if (id !== run) return;
    if (e instanceof TypeError && retries < 3) { // no network yet, as when a phone wakes up
      retries++;
      timer = setTimeout(refresh, 1000);
      return;
    }
    failure = e instanceof TypeError ? `Can't reach the server: ${e.message}` : e.message;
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
  $('lines').replaceChildren();
  lines = [];
  pinned = true;
  listText = '';
  held = null;
  refresh();
}

function press(tr, action) {
  drop();
  held = tr;
  tr.dataset.hold = action;
  tr.querySelector('.image').dataset.hint = `Hold to ${action}`;
}

function release() {
  if (!held?.dataset.hold) return;
  delete held.dataset.hold;
  hintTimer = setTimeout(drop, 1200);
}

function drop() {
  clearTimeout(hintTimer);
  if (!held) return;
  delete held.dataset.hold;
  delete held.querySelector('.image').dataset.hint;
  held = null;
  refresh();
}

async function act(name, action) {
  const update = () => {
    listText = '';
    refresh();
  };
  busy.set(name, action);
  update();
  try {
    await api(`/${encodeURIComponent(name)}/${action}`, { method: 'POST' });
  } catch (e) {
    alert(`Could not confirm "${action} ${name}": ${e.message}`);
  }
  busy.delete(name);
  update();
}

const isUp = (c) => c.state === 'running' || c.state === 'paused';
const isProblem = (c) => c.health === 'unhealthy' || !(isUp(c) || c.state === 'created' || c.status.startsWith('Exited (0)'));

function renderList(text) {
  if (text === listText || held) return;
  listText = text;
  const containers = JSON.parse(text).sort((a, b) => isProblem(b) - isProblem(a) || a.name.localeCompare(b.name));
  const up = containers.filter(isUp).length;
  const problems = containers.filter(isProblem).length;
  $('summary').textContent = `${up} of ${containers.length} up` + (problems ? `, ${problems} with problems` : '');
  document.title = problems ? `(${problems}) Containers` : 'Containers';
  $('containers').replaceChildren(...containers.map(row));
}

function row(c) {
  const tr = el('tr');
  const up = isUp(c);
  const stateClass = c.state === 'running' ? 'good' : isProblem(c) && !up ? 'bad' : 'warn';
  const healthClass = { healthy: 'good', unhealthy: 'bad', starting: 'warn' }[c.health] ?? 'none';
  const actions = $('actions').content.cloneNode(true);
  const logsLink = actions.firstElementChild;
  const stopped = c.state === 'exited' || c.state === 'created';
  actions.querySelector(`[data-action=${stopped ? 'stop' : 'start'}]`).remove();
  logsLink.href = `#${encodeURIComponent(c.name)}`;
  logsLink.ariaLabel = `Logs for ${c.name}`;
  for (const button of actions.querySelectorAll('button')) {
    const { action } = button.dataset;
    button.ariaLabel = `${button.title} ${c.name}`;
    button.ariaBusy = busy.get(c.name) === action;
    button.disabled = busy.has(c.name);
    button.addEventListener('pointerdown', (e) => { if (e.button === 0) press(tr, action); });
    button.addEventListener('keydown', (e) => { if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) press(tr, action); });
    for (const type of ['pointerup', 'pointerleave', 'keyup']) button.addEventListener(type, release);
    button.addEventListener('pointercancel', drop);
    button.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  tr.append(
    el('td', {}, el('div', { className: 'name' }, c.name), el('div', { className: 'image' }, c.image)),
    el('td', { className: stateClass }, up ? c.state : c.status),
    el('td', { className: up ? '' : 'none' }, up ? c.status.replace(/^Up | \(Paused\)$/g, '') : '—'),
    el('td', { className: healthClass }, c.health || '—'),
    el('td', {}, ...actions.children));
  tr.addEventListener('animationend', () => {
    const { hold } = tr.dataset;
    drop();
    act(c.name, hold);
  });
  return tr;
}

function renderLogs(text) {
  const next = text.split('\n');
  if (next.at(-1) === '') next.pop();

  const from = lines.indexOf(next[0]);
  let keep = from < 0 ? 0 : lines.length - from;
  if (!lines.slice(lines.length - keep).every((line, i) => line === next[i])) keep = 0;
  for (let i = lines.length - keep; i > 0; i--) $('lines').firstChild.remove();
  $('lines').append(...next.slice(keep).map(logLine));
  lines = next;

  if (pinned) toEnd();
  showJump();
}

function toEnd() {
  pinned = true;
  mark = null;
  $('output').scrollTop = $('output').scrollHeight;
}

const fromEnd = () => $('output').scrollHeight - $('output').scrollTop - $('output').clientHeight;
const showJump = () => $('jump').classList.toggle('off', !down || fromEnd() < $('output').clientHeight);

function scrolled() {
  const top = mark?.isConnected ? mark.getBoundingClientRect().top : markTop;
  pinned = fromEnd() < 50;
  if (pinned) down = false;
  else if (Math.abs(top - markTop) > 1) down = top < markTop;
  mark = $('lines').lastChild;
  markTop = mark?.getBoundingClientRect().top;
  showJump();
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
  $('output').classList.toggle('nowrap', !settings.wrap);
  mark = null;
  if (pinned) toEnd();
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
$('output').addEventListener('scroll', scrolled);
for (const type of ['click', 'pointerup']) $('jump').addEventListener(type, toEnd); // a tap that stops a gliding list isn't a click
addEventListener('hashchange', show);
addEventListener('resize', apply);
show();
