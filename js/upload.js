import { CONFIG } from './config.js';

// Sends files to the uploads Apps Script. This page can only send: it has no way to list or open files.

const app = document.getElementById('app');
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const DEMO = LOCAL && !CONFIG.uploadEndpoint;
const MAX_AT_ONCE = 10;
const MAX_TITLE = 60;
// The code sits after "#", so the browser never sends it to the web host.
const token = new URLSearchParams(location.hash.slice(1)).get('t') || '';

const DEMO_INFO = {
  ok: true, venueName: 'Demo Venue', closes: '5 January 2027', deleteBy: '31 March 2027', maxMb: 10,
  types: ['pdf', 'docx', 'xlsx', 'csv', 'jpg', 'jpeg', 'png', 'heic'],
  records: [
    { key: 'bookings', label: 'Booking data', help: 'Last three months. Totals are enough' },
    { key: 'menus', label: 'Old menus', help: 'Menus, drinks lists or price lists from the last year or two' },
    { key: 'other', label: 'Other', help: 'For example a tips policy, training checklist or events list', askTitle: true }
  ]
};

function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...kids.flat().filter(kid => kid !== null && kid !== undefined && kid !== false));
  return node;
}

function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

function showMessage(title, text, retry) {
  app.replaceChildren(h('h1', { text: title }), h('p', { text }),
    retry ? h('button', { type: 'button', class: 'primary', onclick: () => location.reload() }, 'Try again') : '');
}

async function post(payload, ms) {
  if (DEMO) {
    await new Promise(done => setTimeout(done, 300));
    return payload.type === 'link' ? DEMO_INFO : { ok: true };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(CONFIG.uploadEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...payload, token }),
      signal: controller.signal
    });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function start() {
  if (!DEMO && !CONFIG.uploadEndpoint) return showMessage('Uploads aren’t open yet', 'Please ask your Good Measure contact how to send files.');
  if (!DEMO && !token) return showMessage('This link isn’t complete', 'Please use the full link you were given.');
  try {
    const info = await post({ type: 'link' }, 25000);
    if (!info.ok) return showMessage('This link isn’t working', info.message || 'Please ask Good Measure for a new link.');
    render(info);
  } catch (err) {
    console.error(err);
    showMessage('Something went wrong', 'We couldn’t open the upload page. Check your connection and try again.', true);
  }
}

function render(info) {
  document.title = `Send files for ${info.venueName} · Good Measure`;
  document.getElementById('bar-title').textContent = info.venueName;

  // Each chosen file keeps its ID until it arrives, so trying again never saves it twice.
  let queue = [];
  let sending = false;

  const help = h('p', { class: 'help', id: 'record-help' });
  const select = h('select', { id: 'record', 'aria-describedby': 'record-help', onchange: () => {
    const record = info.records.find(r => r.key === select.value);
    help.textContent = record?.help || '';
    titleField.hidden = !record?.askTitle;
    clearError();
  } }, h('option', { value: '' }, 'Choose one'), info.records.map(r => h('option', { value: r.key }, r.label)));

  // Shown only for "Other", so we know what the file is.
  const title = h('input', { type: 'text', id: 'title', maxlength: MAX_TITLE, autocomplete: 'off', 'aria-describedby': 'title-help', oninput: () => clearError() });
  const titleField = h('div', { class: 'upload-field', hidden: true }, h('label', { for: 'title' }, 'Give it a title'), title,
    h('p', { class: 'help', id: 'title-help', text: 'A few words saying what it is. Send different things separately, so each gets its own title.' }));

  const input = h('input', { type: 'file', id: 'files', multiple: true, 'aria-describedby': 'files-help', accept: info.types.map(t => `.${t}`).join(','), onchange: () => {
    clearError();
    queue = Array.from(input.files).map(file => ({ file, id: randomId(), status: '' }));
    drawQueue();
  } });
  const list = h('ul', { class: 'files' });
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const status = h('p', { class: 'muted', role: 'status' });
  const button = h('button', { type: 'submit', class: 'primary' }, 'Send files');
  const sentList = h('ul', { class: 'files' });
  const sentPanel = h('section', { class: 'panel', hidden: true }, h('h2', { text: 'Sent so far' }), sentList,
    h('p', { class: 'muted', text: 'You can send more above, or close this page. This list disappears when you close it.' }));

  function clearError() { error.hidden = true; }
  function showError(text) { error.textContent = text; error.hidden = false; }

  function drawQueue() {
    list.replaceChildren(...queue.map(item => h('li', {}, h('span', { text: item.file.name }),
      h('span', { class: item.failed ? 'error small' : 'muted', text: item.status || size(item.file.size) }))));
  }

  function problemWith(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!info.types.includes(ext)) return `“${file.name}” isn’t a type we accept. Please send a PDF, Word (.docx), Excel (.xlsx), CSV or photo.`;
    if (!file.size) return `“${file.name}” is empty.`;
    if (file.size > info.maxMb * 1024 * 1024) return `“${file.name}” is larger than ${info.maxMb} MB.`;
    return '';
  }

  async function send(event) {
    event.preventDefault();
    if (sending) return;
    clearError();
    if (!select.value) { select.focus(); return showError('Choose what you’re sending.'); }
    const record = info.records.find(r => r.key === select.value);
    const titleText = record.askTitle ? title.value.trim() : '';
    if (record.askTitle && !titleText) { title.focus(); return showError('Give it a title, so we know what it is.'); }
    if (!queue.length) { input.focus(); return showError('Choose at least one file.'); }
    if (queue.length > MAX_AT_ONCE) return showError(`Please send up to ${MAX_AT_ONCE} files at a time.`);
    const problem = queue.map(item => problemWith(item.file)).find(Boolean);
    if (problem) return showError(problem);

    sending = true;
    [button, select, title, input].forEach(el => { el.disabled = true; });
    const total = queue.length;
    let done = 0;
    let lastProblem = '';
    for (const item of [...queue]) {
      status.textContent = `Sending ${done + 1} of ${total}. Please keep this page open.`;
      item.status = 'Sending…';
      item.failed = false;
      drawQueue();
      try {
        const content = await readFile(item.file);
        const result = await post({ type: 'upload', uploadId: item.id, record: record.key, title: titleText, name: item.file.name, content,
          confirmed: true /* only read by the first version of the script; safe to remove once it's replaced */ }, 300000);
        if (!result.ok) throw Object.assign(new Error('Refused'), { shown: result.message });
        queue = queue.filter(other => other !== item);
        sentPanel.hidden = false;
        sentList.append(h('li', {}, h('span', { text: item.file.name }), h('span', { class: 'muted', text: titleText || record.label })));
      } catch (err) {
        console.error(err);
        item.failed = true;
        item.status = 'Not sent';
        lastProblem = err.shown || 'Check your connection and try again.';
      }
      done += 1;
      drawQueue();
    }
    sending = false;
    [button, select, title, input].forEach(el => { el.disabled = false; });
    const sent = total - queue.length;
    status.textContent = sent ? `${sent} ${sent === 1 ? 'file' : 'files'} sent. Thank you.` : '';
    if (queue.length) {
      showError(`${queue.length} ${queue.length === 1 ? 'file wasn’t' : 'files weren’t'} sent. ${lastProblem}`);
      button.textContent = 'Try again';
      return;
    }
    button.textContent = 'Send files';
    input.value = '';
    select.value = '';
    help.textContent = '';
    title.value = '';
    titleField.hidden = true;
  }

  window.addEventListener('beforeunload', event => { if (sending) event.preventDefault(); });

  app.replaceChildren(
    DEMO ? h('p', { class: 'note', text: 'Demo: nothing is sent.' }) : '',
    h('h1', { text: `Send files for ${info.venueName}` }),
    h('p', { text: 'Files go straight to Good Measure’s private folder. Anyone with this link can send files, but nobody can use it to see them. You don’t need an account.' }),
    h('p', { class: 'muted', text: `This link closes on ${info.closes}.${info.deleteBy ? ` We delete your files by ${info.deleteBy}.` : ''}` }),
    h('p', { class: 'note', text: 'Please send only what we’ve asked you for. If a file includes names or contact details, we’ll remove them on our side.' }),
    h('form', { novalidate: true, onsubmit: send },
      h('div', { class: 'upload-field' }, h('label', { for: 'record' }, 'What are you sending?'), select, help),
      titleField,
      h('div', { class: 'upload-field' }, h('label', { for: 'files' }, 'Choose files'), input,
        h('p', { class: 'help', id: 'files-help', text: `PDF, Word (.docx), Excel (.xlsx), CSV or photos. Up to ${info.maxMb} MB each, ${MAX_AT_ONCE} at a time.` }), list),
      error,
      h('div', { class: 'actions' }, status, button)),
    sentPanel
  );
}

function size(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

start();
