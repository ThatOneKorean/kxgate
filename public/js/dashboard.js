import { api, el, icon } from './api.js';

const $ = (s) => document.querySelector(s);

let me = null; // { username, admin }
let about = null; // { version, revision }
let kvmList = [];
const statusCache = new Map(); // kvm id -> last status reply
let current = null; // { kind: 'kvm', id } | { kind: 'settings' }
let pollTimer = null;
let bgTimer = null;
let filter = localStorage.getItem('kx.filter') ?? 'all';
let query = '';

// ------------------------------------------------------------- startup

async function boot() {
  const info = await api('/api/info').catch(() => ({}));
  if (info.setup) return showView('setup');
  if (!info.user) return showLogin();
  startApp(info.user);
}

function showView(name) {
  for (const v of ['setup', 'login', 'app']) $(`#view-${v}`).hidden = v !== name;
  if (name !== 'app') {
    clearInterval(pollTimer);
    clearInterval(bgTimer);
  }
  if (name === 'setup') {
    document.title = 'Set up · KXGate';
    setTimeout(() => $('#setup-password').focus(), 0);
  }
}

function showLogin(msg = '') {
  showView('login');
  $('#login-error').textContent = msg;
  document.title = 'Sign in · KXGate';
  setTimeout(() => ($('#username').value ? $('#password') : $('#username')).focus(), 0);
}

$('#setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#setup-error');
  err.textContent = '';
  if ($('#setup-password').value !== $('#setup-password2').value) {
    err.textContent = 'The passwords do not match';
    return;
  }
  try {
    const { user } = await api('/api/setup', {
      method: 'POST',
      body: { username: $('#setup-username').value.trim(), password: $('#setup-password').value },
    });
    location.hash = '#/settings';
    startApp(user);
  } catch (ex) {
    err.textContent = ex.message;
  }
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#login-btn');
  btn.disabled = true;
  $('#login-error').textContent = '';
  try {
    const { user } = await api('/api/login', {
      method: 'POST',
      body: { username: $('#username').value.trim(), password: $('#password').value },
    });
    $('#password').value = '';
    startApp(user);
  } catch (err) {
    $('#login-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  me = null;
  showLogin();
});

async function startApp(user) {
  me = user;
  about = (await api('/api/info').catch(() => ({}))).version ?? null;
  $('#me').textContent = user.username;
  showView('app');
  await loadKvms();
  window.onhashchange = route;
  route();
  clearInterval(bgTimer);
  bgTimer = setInterval(refreshBackground, 30_000);
  refreshBackground();
}

function onApiError(err) {
  if (err.status === 401) {
    showLogin('Your session ended. Sign in again.');
    return true;
  }
  return false;
}

async function loadKvms() {
  try {
    kvmList = (await api('/api/kvms')).kvms;
  } catch (err) {
    if (!onApiError(err)) flash(err.message, 'err');
  }
  renderTabs();
}

// ------------------------------------------------------------- tabs

function tabState(id) {
  const st = statusCache.get(id);
  if (!st) return 'unknown';
  return st.ok ? 'ok' : 'err';
}

function renderTabs() {
  $('#tabs').replaceChildren(
    ...kvmList.map((k) =>
      el(
        'a',
        {
          class: 'tab',
          href: `#/kvm/${k.id}`,
          role: 'tab',
          title: `${k.name} — ${k.host}`,
          'aria-selected': String(current?.kind === 'kvm' && current.id === k.id),
          dataset: { kvm: k.id },
        },
        el('span', { class: `dot ${tabState(k.id)}` }),
        el('span', { class: 'label' }, k.name),
      ),
    ),
  );
  $('#settings-tab').setAttribute('aria-selected', String(current?.kind === 'settings'));
}

function updateTabDot(id) {
  const d = document.querySelector(`.tab[data-kvm="${CSS.escape(id)}"] .dot`);
  if (d) d.className = `dot ${tabState(id)}`;
}

function route() {
  clearInterval(pollTimer);
  const h = location.hash;
  let m;
  if (h === '#/settings') {
    current = { kind: 'settings' };
  } else if ((m = /^#\/kvm\/([a-z0-9-]+)$/.exec(h)) && kvmList.some((k) => k.id === m[1])) {
    current = { kind: 'kvm', id: m[1] };
  } else {
    const last = localStorage.getItem('kx.tab');
    const k = kvmList.find((x) => x.id === last) ?? kvmList[0];
    location.replace(k ? `#/kvm/${k.id}` : '#/settings');
    return;
  }
  renderTabs();
  if (current.kind === 'settings') return renderSettings();
  localStorage.setItem('kx.tab', current.id);
  showKvm(current.id);
}

async function refreshBackground() {
  // Keep the tab dots current for the KVMs that aren't on screen.
  for (const k of kvmList) {
    if (current?.kind === 'kvm' && current.id === k.id) continue;
    if (statusCache.get(k.id)?.authFailed) continue;
    api(`/api/kvms/${encodeURIComponent(k.id)}/status`)
      .then((st) => {
        statusCache.set(k.id, st);
        updateTabDot(k.id);
      })
      .catch(onApiError);
  }
}

// ------------------------------------------------------------- KVM tab

function showKvm(id, retry = false) {
  clearInterval(pollTimer);
  const k = kvmList.find((x) => x.id === id);
  document.title = `${k.name} · KXGate`;
  const search = el('input', {
    class: 'input search',
    type: 'search',
    placeholder: 'Filter targets…',
    'aria-label': 'Filter targets',
    value: query,
    oninput: (e) => {
      query = e.target.value.trim().toLowerCase();
      renderKvmBody(k);
    },
  });
  const seg = el(
    'div',
    { class: 'seg', role: 'group', 'aria-label': 'Filter' },
    [
      ['all', 'All'],
      ['up', 'Online'],
    ].map(([v, label]) =>
      el(
        'button',
        {
          'aria-pressed': String(filter === v),
          onclick: (e) => {
            filter = v;
            localStorage.setItem('kx.filter', v);
            for (const b of seg.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
            renderKvmBody(k);
          },
        },
        label,
      ),
    ),
  );
  $('#page').replaceChildren(
    el(
      'div',
      { class: 'kvm-head' },
      el('h2', {}, k.name),
      el('span', { class: 'host' }, k.host),
      el('span', { class: 'count', id: 'kvm-count' }),
      el('div', { class: 'spacer' }),
      search,
      seg,
      el('button', { class: 'btn ghost sm', title: 'Refresh', onclick: () => refreshKvm(id, true) }, icon('refresh')),
    ),
    el('div', { id: 'kvm-body' }, statusCache.has(id) ? null : el('div', { class: 'empty' }, 'Connecting to the KVM…')),
  );
  if (statusCache.has(id)) renderKvmBody(k);
  refreshKvm(id, retry);
  pollTimer = setInterval(() => refreshKvm(id), 5000);
}

async function refreshKvm(id, retry = false) {
  try {
    const st = await api(`/api/kvms/${encodeURIComponent(id)}/status${retry ? '?retry=1' : ''}`);
    statusCache.set(id, st);
    updateTabDot(id);
    if (current?.kind === 'kvm' && current.id === id) renderKvmBody(kvmList.find((k) => k.id === id));
  } catch (err) {
    onApiError(err);
  }
}

function renderKvmBody(k) {
  const st = statusCache.get(k.id);
  const body = $('#kvm-body');
  if (!st || !body) return;
  const count = $('#kvm-count');

  if (!st.ok) {
    // Don't keep knocking on a KVM that refuses the login: it locks accounts.
    if (st.authFailed) clearInterval(pollTimer);
    count.textContent = '';
    body.replaceChildren(
      el(
        'div',
        { class: 'kvm-problem' },
        el('strong', {}, st.authFailed ? 'The KVM rejected the stored login' : 'Could not reach this KVM'),
        el('span', { class: 'error-text' }, st.error),
        el(
          'div',
          { class: 'row' },
          el('button', { class: 'btn primary sm', onclick: () => showKvm(k.id, true) }, 'Try again'),
          me.admin ? el('button', { class: 'btn sm', onclick: () => openKvmDialog(k) }, icon('gear'), 'KVM settings') : null,
        ),
      ),
    );
    return;
  }

  const d = st.device ?? {};
  count.textContent = `${st.ports.filter((p) => p.connected).length} of ${st.ports.length} online`;
  const facts = [
    ['Device', d['Device Name']],
    ['Model', d['Device Model']],
    ['Firmware', d['Firmware']],
    ['Address', d['IP Address'] || k.host],
    ['Active users', d.users?.length ? String(d.users.length) : '—'],
  ].filter((f) => f[1]);
  const ports = st.ports.filter(
    (p) => (filter === 'all' || p.connected) && (!query || p.name.toLowerCase().includes(query) || String(p.number) === query),
  );
  body.replaceChildren(
    el(
      'dl',
      { class: 'device-strip' },
      facts.map(([a, b]) => el('div', {}, el('dt', {}, a), el('dd', {}, b))),
    ),
    ports.length
      ? el(
          'div',
          { class: 'port-grid' },
          ports.map((p) => portCard(k, p)),
        )
      : el('div', { class: 'empty' }, query || filter !== 'all' ? 'No targets match the filter.' : 'This KVM has no targets.'),
  );
}

function portCard(k, p) {
  const up = p.connected;
  const busy = up && p.available !== 0;
  const state = !up ? ['off', p.type === 'Not Available' ? 'No CIM' : 'Offline'] : busy ? ['busy', 'In use'] : ['ok', 'Available'];
  return el(
    'article',
    { class: `port ${up ? 'up' : 'down'}` },
    el(
      'div',
      { class: 'port-top' },
      el('div', { class: 'port-num' }, String(p.number)),
      el(
        'div',
        { class: 'grow' },
        el('div', { class: 'port-name', title: p.name }, p.name),
        el('div', { class: 'port-meta' }, [p.type, p.serial && p.serial !== 'n/a' ? p.serial : null].filter(Boolean).join(' · ')),
      ),
      el('span', { class: 'status' }, el('span', { class: `dot ${state[0]}` }), state[1]),
    ),
    el(
      'div',
      { class: 'port-actions' },
      el('button', { class: 'btn primary', disabled: !up, onclick: () => openConsole(k, p) }, icon('monitor'), 'Connect'),
      el('button', { class: 'btn', title: 'Open in new window', disabled: !up, onclick: () => openConsole(k, p, true) }, icon('open')),
      p.outlets > 0 ? el('button', { class: 'btn', title: 'Power', onclick: () => power(k, p) }, icon('power')) : null,
      me.admin && p.renamable ? el('button', { class: 'btn', title: 'Rename', onclick: () => openRename(k, p) }, icon('pencil')) : null,
    ),
  );
}

function openConsole(k, p, popup = false) {
  const q = new URLSearchParams({ kvm: k.id, port: p.id, name: p.name, kvmName: k.name });
  const url = `/console.html?${q}`;
  const target = `kx-${k.id}-${p.id}`;
  if (popup) window.open(url, target, 'popup,width=1100,height=860');
  else window.open(url, target);
}

function power(k, p) {
  const dlg = $('#power-dialog');
  $('#power-title').textContent = `Power · ${p.name}`;
  dlg.returnValue = '';
  dlg.onclose = async () => {
    const op = dlg.returnValue;
    if (!['on', 'off', 'cycle'].includes(op)) return;
    if (op !== 'on' && !confirm(`Really power ${op === 'off' ? 'off' : 'cycle'} ${p.name}?`)) return;
    await api(`/api/kvms/${encodeURIComponent(k.id)}/power`, { method: 'POST', body: { portId: p.id, op } }).catch((e) =>
      flash(e.message, 'err'),
    );
  };
  dlg.showModal();
}

let renameTarget = null;

function openRename(k, p) {
  renameTarget = { k, p };
  $('#rename-title').textContent = `Rename port ${p.number}`;
  $('#rename-name').value = p.name;
  $('#rename-error').textContent = '';
  $('#rename-save').disabled = false;
  $('#rename-dialog').showModal();
  $('#rename-name').select();
}

$('#rename-cancel').addEventListener('click', () => $('#rename-dialog').close());

$('#rename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!renameTarget) return;
  const { k, p } = renameTarget;
  const name = $('#rename-name').value.trim();
  if (name === p.name) return $('#rename-dialog').close();
  $('#rename-error').textContent = '';
  $('#rename-save').disabled = true;
  try {
    await api(`/api/kvms/${encodeURIComponent(k.id)}/rename`, { method: 'POST', body: { portId: p.id, name } });
    $('#rename-dialog').close();
    flash(`Renamed to ${name}`);
    refreshKvm(k.id);
  } catch (err) {
    $('#rename-error').textContent = err.message;
  } finally {
    $('#rename-save').disabled = false;
  }
});

// ------------------------------------------------------------- settings

async function renderSettings() {
  document.title = 'Settings · KXGate';
  const sections = [];
  if (me.admin) {
    sections.push(kvmSettings());
    sections.push(await userSettings());
  }
  sections.push(accountSettings());
  sections.push(aboutSection());
  if (current?.kind === 'settings') $('#page').replaceChildren(el('div', { class: 'settings' }, sections));
}

function settingsSection(title, text, action, ...body) {
  return el(
    'section',
    { class: 'settings-section' },
    el('div', { class: 'settings-head' }, el('div', {}, el('h2', {}, title), text ? el('p', {}, text) : null), action),
    ...body,
  );
}

function kvmSettings() {
  const add = el('button', { class: 'btn primary sm', onclick: () => openKvmDialog() }, icon('plus'), 'Add KVM');
  if (!kvmList.length) {
    return settingsSection(
      'KVMs',
      null,
      null,
      el(
        'div',
        { class: 'first-kvm' },
        el('div', { class: 'brand-mark' }, icon('monitor')),
        el('h3', {}, 'Add your first KVM'),
        el('p', {}, 'Enter the address of a KX II or Dominion LX and an account on it. Each KVM you add gets its own tab.'),
        el('button', { class: 'btn primary', onclick: () => openKvmDialog() }, icon('plus'), 'Add KVM'),
      ),
    );
  }
  return settingsSection(
    'KVMs',
    'Each KVM appears as a tab. The gateway signs in to it with the account stored here.',
    add,
    el(
      'div',
      { class: 'list' },
      kvmList.map((k, i) =>
        el(
          'div',
          { class: 'list-row' },
          el(
            'div',
            { class: 'grow' },
            el('div', { class: 'row-title' }, k.name),
            el('div', { class: 'row-meta' }, `${k.host}${k.port !== 443 ? `:${k.port}` : ''} · signs in as ${k.username}`),
          ),
          el('span', { class: 'pin', title: `Pinned certificate SHA-256 ${k.certSha256}` }, icon('shield'), k.certSha256.slice(0, 11)),
          el('button', { class: 'btn ghost sm', title: 'Move up', disabled: i === 0, onclick: () => moveKvm(k, -1) }, icon('up')),
          el(
            'button',
            { class: 'btn ghost sm', title: 'Move down', disabled: i === kvmList.length - 1, onclick: () => moveKvm(k, 1) },
            icon('down'),
          ),
          el('button', { class: 'btn sm', onclick: () => openKvmDialog(k) }, 'Edit'),
        ),
      ),
    ),
  );
}

async function moveKvm(k, dir) {
  kvmList = (await api(`/api/kvms/${encodeURIComponent(k.id)}/move`, { method: 'POST', body: { dir } })).kvms;
  renderTabs();
  renderSettings();
}

async function userSettings() {
  let list = [];
  try {
    list = (await api('/api/users')).users;
  } catch (err) {
    onApiError(err);
  }
  return settingsSection(
    'Users',
    'Accounts for this web UI. Administrators can change settings; other users can use the consoles.',
    el('button', { class: 'btn sm', onclick: () => openUserDialog() }, icon('plus'), 'Add user'),
    el(
      'div',
      { class: 'list' },
      list.map((u) =>
        el(
          'div',
          { class: 'list-row' },
          el(
            'div',
            { class: 'grow' },
            el('div', { class: 'row-title' }, u.username, u.username === me.username ? el('span', { class: 'tag' }, 'you') : null),
            el('div', { class: 'row-meta' }, u.admin ? 'Administrator' : 'User'),
          ),
          el('button', { class: 'btn sm', onclick: () => openUserDialog(u) }, 'Edit'),
          u.username !== me.username ? el('button', { class: 'btn sm danger', onclick: () => deleteUser(u) }, 'Delete') : null,
        ),
      ),
    ),
  );
}

function accountSettings() {
  const err = el('p', { class: 'error-text', role: 'alert' });
  const cur = el('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true, id: 'acct-current' });
  const pw = el('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true, minlength: 8, id: 'acct-new' });
  const pw2 = el('input', {
    class: 'input',
    type: 'password',
    autocomplete: 'new-password',
    required: true,
    minlength: 8,
    id: 'acct-new2',
  });
  const form = el(
    'form',
    {
      class: 'account-form',
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        if (pw.value !== pw2.value) return (err.textContent = 'The new passwords do not match');
        try {
          await api('/api/account/password', { method: 'POST', body: { current: cur.value, password: pw.value } });
          form.reset();
          flash('Password changed');
        } catch (ex) {
          err.textContent = ex.message;
        }
      },
    },
    el('input', { type: 'text', autocomplete: 'username', value: me.username, hidden: true, readonly: true }),
    el('div', { class: 'field' }, el('label', { for: 'acct-current' }, 'Current password'), cur),
    el(
      'div',
      { class: 'grid-2' },
      el('div', { class: 'field' }, el('label', { for: 'acct-new' }, 'New password'), pw),
      el('div', { class: 'field' }, el('label', { for: 'acct-new2' }, 'Confirm new password'), pw2),
    ),
    el('button', { class: 'btn', type: 'submit' }, 'Change password'),
    err,
  );
  return settingsSection('Your account', `Signed in as ${me.username}.`, null, form);
}

function aboutSection() {
  const v = about ? `${about.version}${about.revision && !about.version.includes(about.revision) ? ` (${about.revision})` : ''}` : '…';
  return el(
    'p',
    { class: 'about' },
    `KXGate ${v} · `,
    el('a', { href: 'https://github.com/ThatOneKorean/kxgate/releases', target: '_blank', rel: 'noopener' }, 'Releases'),
    ' · ',
    el('a', { href: 'https://github.com/ThatOneKorean/kxgate', target: '_blank', rel: 'noopener' }, 'Source'),
  );
}

// ------------------------------------------------------------- KVM dialog

let kvmEdit = null; // KVM being edited, or null when adding
let cert = null; // { fingerprint, ...details, host, port, matches? } for the host/port in the form

function certFor() {
  const host = $('#kvm-host').value.trim();
  const port = Number($('#kvm-port').value) || 443;
  return cert && cert.host === host && cert.port === port ? cert : null;
}

function renderCert() {
  const box = $('#kvm-cert');
  const c = certFor();
  const save = $('#kvm-save');
  if (!c) {
    box.hidden = true;
    save.textContent = 'Check certificate';
    return;
  }
  box.hidden = false;
  const changed = c.pinned && c.fingerprint && c.fingerprint !== c.pinned;
  box.className = `cert-box${changed ? ' warn' : ''}`;
  box.replaceChildren(
    el(
      'div',
      { class: 'cert-title' },
      icon('shield'),
      c.probed ? (changed ? 'The certificate is different from the pinned one' : 'KVM certificate') : 'Pinned certificate',
    ),
    el(
      'dl',
      {},
      [
        ['SHA-256', c.fingerprint],
        ['Subject', c.subject],
        ['Valid until', c.validTo],
        ['Connection', [c.protocol, c.cipher].filter(Boolean).join(' · ')],
      ]
        .filter((r) => r[1])
        .map(([a, b]) => el('div', {}, el('dt', {}, a), el('dd', {}, b))),
    ),
    c.probed
      ? el(
          'p',
          {},
          changed
            ? 'If you did not replace the KVM certificate, someone may be intercepting the connection.'
            : 'Check that this matches Device Settings › SSL Certificate on the KVM if you are unsure of the network. It will be pinned.',
        )
      : el('button', { class: 'btn ghost sm', type: 'button', onclick: probe }, 'Check again'),
  );
  save.textContent = c.probed ? (changed ? 'Trust new certificate & save' : 'Trust & save') : 'Save';
}

async function probe() {
  const host = $('#kvm-host').value.trim();
  const port = Number($('#kvm-port').value) || 443;
  const save = $('#kvm-save');
  save.disabled = true;
  save.textContent = 'Connecting…';
  $('#kvm-error').textContent = '';
  try {
    const r = await api('/api/kvms/probe', { method: 'POST', body: { host, port } });
    cert = {
      ...r,
      host,
      port,
      probed: true,
      pinned: kvmEdit && kvmEdit.host === host && kvmEdit.port === port ? kvmEdit.certSha256 : null,
    };
  } catch (err) {
    $('#kvm-error').textContent = err.message;
  } finally {
    save.disabled = false;
    renderCert();
  }
}

function openKvmDialog(k = null) {
  kvmEdit = k;
  $('#kvm-dialog-title').textContent = k ? `Edit ${k.name}` : 'Add KVM';
  $('#kvm-name').value = k?.name ?? '';
  $('#kvm-host').value = k?.host ?? '';
  $('#kvm-port').value = k?.port ?? 443;
  $('#kvm-username').value = k?.username ?? '';
  $('#kvm-password').value = '';
  $('#kvm-password').placeholder = k ? 'Leave blank to keep the current one' : '';
  $('#kvm-password').required = !k;
  $('#kvm-error').textContent = '';
  $('#kvm-delete').hidden = !k;
  cert = k ? { host: k.host, port: k.port, fingerprint: k.certSha256, probed: false } : null;
  renderCert();
  $('#kvm-dialog').showModal();
  (k ? $('#kvm-name') : $('#kvm-host')).focus();
}

$('#kvm-host').addEventListener('input', renderCert);
$('#kvm-port').addEventListener('input', renderCert);
$('#kvm-cancel').addEventListener('click', () => $('#kvm-dialog').close());

$('#kvm-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const c = certFor();
  if (!c) return probe();
  const save = $('#kvm-save');
  const label = save.textContent;
  save.disabled = true;
  save.textContent = 'Signing in to the KVM…';
  $('#kvm-error').textContent = '';
  const body = {
    name: $('#kvm-name').value.trim(),
    host: $('#kvm-host').value.trim(),
    port: Number($('#kvm-port').value) || 443,
    username: $('#kvm-username').value.trim(),
    password: $('#kvm-password').value,
    certSha256: c.fingerprint,
  };
  try {
    const r = kvmEdit
      ? await api(`/api/kvms/${encodeURIComponent(kvmEdit.id)}`, { method: 'PUT', body })
      : await api('/api/kvms', { method: 'POST', body });
    $('#kvm-dialog').close();
    statusCache.delete(r.kvm.id);
    await loadKvms();
    if (!kvmEdit) {
      flash(`Added ${r.kvm.name}${r.ports != null ? ` with ${r.ports} targets` : ''}`);
      location.hash = `#/kvm/${r.kvm.id}`;
    } else {
      flash(`Saved ${r.kvm.name}`);
      route();
    }
  } catch (err) {
    $('#kvm-error').textContent = err.message;
    save.textContent = label;
  } finally {
    save.disabled = false;
  }
});

$('#kvm-delete').addEventListener('click', async () => {
  const k = kvmEdit;
  if (!k || !confirm(`Delete ${k.name}? Open consoles on it will close.`)) return;
  try {
    await api(`/api/kvms/${encodeURIComponent(k.id)}`, { method: 'DELETE' });
    $('#kvm-dialog').close();
    statusCache.delete(k.id);
    await loadKvms();
    flash(`Deleted ${k.name}`);
    route();
  } catch (err) {
    $('#kvm-error').textContent = err.message;
  }
});

// ------------------------------------------------------------- user dialog

let userEdit = null;

function openUserDialog(u = null) {
  userEdit = u;
  $('#user-dialog-title').textContent = u ? `Edit ${u.username}` : 'Add user';
  $('#user-dialog-text').textContent = u ? 'Set a new password or change the role.' : 'An account for this web UI.';
  $('#user-name-field').hidden = !!u;
  $('#user-name').value = '';
  $('#user-name').required = !u;
  $('#user-password').value = '';
  $('#user-password').required = !u;
  $('#user-password-label').textContent = u ? 'New password (leave blank to keep)' : 'Password';
  $('#user-admin').checked = !!u?.admin;
  $('#user-admin').disabled = u?.username === me.username;
  $('#user-error').textContent = '';
  $('#user-dialog').showModal();
  (u ? $('#user-password') : $('#user-name')).focus();
}

$('#user-cancel').addEventListener('click', () => $('#user-dialog').close());

$('#user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#user-error').textContent = '';
  const password = $('#user-password').value;
  const admin = $('#user-admin').checked;
  try {
    if (userEdit) {
      await api(`/api/users/${encodeURIComponent(userEdit.username)}`, { method: 'PUT', body: { password: password || undefined, admin } });
    } else {
      await api('/api/users', { method: 'POST', body: { username: $('#user-name').value.trim(), password, admin } });
    }
    $('#user-dialog').close();
    renderSettings();
  } catch (err) {
    $('#user-error').textContent = err.message;
  }
});

async function deleteUser(u) {
  if (!confirm(`Delete the account ${u.username}?`)) return;
  await api(`/api/users/${encodeURIComponent(u.username)}`, { method: 'DELETE' }).catch((e) => flash(e.message, 'err'));
  renderSettings();
}

// ------------------------------------------------------------- toasts

let flashTimer = null;
function flash(text, kind = '') {
  let n = $('#flash');
  if (!n) {
    n = el('div', { id: 'flash' });
    document.body.append(el('div', { class: 'toast-host' }, n));
  }
  n.className = `toast ${kind}`;
  n.textContent = text;
  n.parentElement.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (n.parentElement.hidden = true), 6000);
}

boot();
