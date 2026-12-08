/**
 * Good Measure venue surveys: Google Sheets back end.
 *
 * Paste this into Extensions > Apps Script on the responses spreadsheet, run `setup` once,
 * then deploy as a web app (Execute as: Me, Who has access: Anyone). See README.md.
 */

const SHEETS = {
  settings: 'Settings',
  venues: 'Venues',
  links: 'Links',
  staff: 'Staff responses',
  customer: 'Customer responses',
  owner: 'Owner responses',
  contacts: 'Contacts',
  progress: 'Progress'
};

// max_uses: blank means the link can be used any number of times; a number closes it after that
// many finished responses. uses: finished responses so far (counted from this version on).
const LINK_COLUMNS = ['token', 'venue_code', 'survey', 'channel', 'active', 'url', 'created_at', 'max_uses', 'uses'];

const CHANNELS = {
  staff: ['staff'],
  customer: ['qr', 'entry', 'exit'],
  owner: ['owner']
};

// Questions only saved when the respondent ticked the consent box on their page (answers.consent = 'Yes').
// Keep in step with the sections that have a "consent" block in surveys/*.json.
const CONSENT_FIELDS = { staff: ['A5', 'A6', 'A7', 'A8'] };

const CONTACT_KINDS = { 'guest-followup': 'customer', 'owner-named': 'owner' };
// status is 'partial' while someone is still going (saved at each page change) and 'complete' once they press Send.
// rid is a random ID made on the respondent's device so each person keeps one row.
const FIXED_COLUMNS = ['response_id', 'received_at', 'venue_code', 'channel', 'version', 'status', 'rid'];
const CONTACT_COLUMNS = ['contact_id', 'received_at', 'venue_code', 'kind', 'role', 'name', 'contact', 'participant_id'];
// One row each time a visit reaches a page: 0 = intro, 1..n = parts, n+1 = sent. No answers.
const PROGRESS_COLUMNS = ['received_at', 'venue_code', 'survey', 'channel', 'version', 'visit_id', 'step', 'step_name', 'active_secs'];
const VISIT_PATTERN = /^[a-f0-9-]{16,40}$/i;
const MAX_BODY = 100000;
const MAX_KEYS = 400;
const MAX_VALUE = 5000;
const KEY_PATTERN = /^[A-Za-z0-9]{1,8}(_[A-Za-z0-9]{1,24})?$/;
const TOKEN_PATTERN = /^[a-f0-9]{16,64}$/i;

// ---------- spreadsheet menu and setup ----------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Good Measure')
    .addItem('Set up sheets', 'setup')
    .addItem('Create links for selected venue', 'createLinksForSelectedVenue')
    .addItem('Create single-use staff links for selected venue…', 'createStaffLinksForSelectedVenue')
    .addToUi();
}

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet(ss, SHEETS.settings, ['key', 'value', 'notes'], [
    ['base_url', 'https://YOUR-ACCOUNT.github.io/venue-surveys/', 'Where the survey pages are published, ending in /'],
    ['contacts_spreadsheet_id', '', 'Optional: ID of a separate, more restricted spreadsheet for contact details'],
    ['max_per_10_min', '300', 'Most submissions accepted per link in any 10 minutes'],
    ['max_progress_per_10_min', '3000', 'Most progress records accepted per link in any 10 minutes'],
    ['surveys_live', true, 'Master switch. Untick to close every link at once; tick to reopen. Venue open and link active still apply.']
  ]);
  ensureSetting_(ss, 'surveys_live', true, 'Master switch. Untick to close every link at once; tick to reopen. Venue open and link active still apply.');
  ensureSheet(ss, SHEETS.venues, ['code', 'name', 'open', 'notes'], [
    ['DEMO', 'Demo Venue', true, 'Example row: replace with real venues']
  ]);
  ensureColumns_(ensureSheet(ss, SHEETS.links, LINK_COLUMNS), LINK_COLUMNS);
  ensureSheet(ss, SHEETS.staff, FIXED_COLUMNS);
  ensureSheet(ss, SHEETS.customer, FIXED_COLUMNS);
  ensureSheet(ss, SHEETS.owner, FIXED_COLUMNS);
  ensureSheet(ss, SHEETS.progress, PROGRESS_COLUMNS);
  if (!setting_('contacts_spreadsheet_id')) ensureSheet(ss, SHEETS.contacts, CONTACT_COLUMNS);
  ss.toast('Sheets are ready. Add venues, then use Good Measure > Create links.', 'Good Measure', 8);
}

function ensureSheet(ss, name, headers, rows) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    if (rows && rows.length) sheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  }
  return sheet;
}

// Adds a setting row to an existing Settings sheet if it's missing, as a tick box when the value is true/false.
function ensureSetting_(ss, key, value, note) {
  const sheet = ss.getSheetByName(SHEETS.settings);
  const values = sheet.getDataRange().getValues();
  let row = -1;
  for (let i = 1; i < values.length; i++) if (String(values[i][0]).trim() === key) row = i + 1;
  if (row < 0) {
    row = sheet.getLastRow() + 1;
    sheet.getRange(row, 1, 1, 3).setValues([[key, value, note]]);
  }
  if (typeof value === 'boolean') {
    const cell = sheet.getRange(row, 2);
    const current = cell.getValue();
    cell.insertCheckboxes();
    cell.setValue(current === '' ? value : truthy_(current));
  }
}

// The master switch. A missing row counts as live, so older Settings sheets keep working.
function surveysLive_() {
  const value = setting_('surveys_live');
  return value === '' || truthy_(value);
}

function createLinksForSelectedVenue() {
  const ui = SpreadsheetApp.getUi();
  const target = selectedVenue_(ui);
  if (!target) return;
  const plan = [['staff', 'staff'], ['owner', 'owner'], ['customer', 'qr'], ['customer', 'entry'], ['customer', 'exit']];
  addLinks_(target, plan.map(function (p) { return { survey: p[0], channel: p[1], maxUses: '' }; }));
  ui.alert('Created ' + plan.length + ' links for ' + target.code + ' on the Links sheet. Treat the owner link like a password.\n\n' +
    'The staff link can be shared with everyone and used any number of times. To cap it, put a number in its max_uses cell.');
}

// One link per person: each closes after one finished response.
function createStaffLinksForSelectedVenue() {
  const ui = SpreadsheetApp.getUi();
  const target = selectedVenue_(ui);
  if (!target) return;
  const answer = ui.prompt('Staff links for ' + target.code,
    'How many staff links? Make one per person: each link closes once it has been used to finish the survey.',
    ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  const count = Number(String(answer.getResponseText()).trim());
  if (!(count >= 1 && count <= 200 && Math.floor(count) === count)) return ui.alert('Enter a whole number from 1 to 200.');
  const wanted = [];
  for (let i = 0; i < count; i++) wanted.push({ survey: 'staff', channel: 'staff', maxUses: 1 });
  addLinks_(target, wanted);
  ui.alert('Created ' + count + ' single-use staff links for ' + target.code + ' at the bottom of the Links sheet.\n\n' +
    'Give one to each person. Don’t record who got which link, so answers stay anonymous.');
}

function selectedVenue_(ui) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  if (sheet.getName() !== SHEETS.venues) { ui.alert('Select a venue row on the Venues sheet first.'); return null; }
  const row = sheet.getActiveRange().getRow();
  if (row < 2) { ui.alert('Select a venue row (not the header) on the Venues sheet first.'); return null; }
  const code = String(sheet.getRange(row, 1).getValue()).trim();
  if (!code) { ui.alert('That row has no venue code.'); return null; }
  let base = String(setting_('base_url') || '').trim();
  if (!base || base.indexOf('YOUR-ACCOUNT') >= 0) { ui.alert('Set base_url on the Settings sheet first.'); return null; }
  if (base.slice(-1) !== '/') base += '/';
  return { code: code, base: base };
}

function addLinks_(target, wanted) {
  const links = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.links);
  const header = ensureColumns_(links, LINK_COLUMNS);
  const now = new Date();
  const rows = wanted.map(function (w) {
    const token = Utilities.getUuid().replace(/-/g, '');
    const record = { token: token, venue_code: target.code, survey: w.survey, channel: w.channel, active: true,
      url: target.base + '?t=' + token, created_at: now, max_uses: w.maxUses, uses: 0 };
    return header.map(function (col) { return Object.prototype.hasOwnProperty.call(record, col) ? record[col] : ''; });
  });
  links.getRange(links.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
}

// ---------- web app ----------

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action === 'link') return json_(lookupLink_(p.t));
  return json_({ ok: true, service: 'Good Measure surveys' });
}

function doPost(e) {
  try {
    const body = e && e.postData && e.postData.contents;
    if (!body || body.length > MAX_BODY) return json_({ ok: false, message: 'Request too large or empty.' });
    const data = JSON.parse(body);

    if (!surveysLive_()) return json_({ ok: false, message: 'This survey is closed.' });
    const link = findLink_(data.token);
    if (!link || !link.active) return json_({ ok: false, message: 'This link isn’t recognised or has been closed.' });
    if (usedUp_(link)) return json_({ ok: false, message: USED_MESSAGE });
    const venue = findVenue_(link.venue_code);
    if (!venue || !venue.open) return json_({ ok: false, message: 'This survey is closed.' });
    if (!CHANNELS[link.survey] || CHANNELS[link.survey].indexOf(link.channel) < 0) return json_({ ok: false, message: 'This link is set up incorrectly.' });
    // Progress records have their own limit and skip the lock, so they never hold up real answers.
    if (data.type === 'progress') {
      if (!withinRateLimit_(link.token, 'rlp_', 'max_progress_per_10_min', 3000)) return json_({ ok: false });
      return json_(saveProgress_(link, data));
    }

    // Saves made as people go have their own (higher) limit, like progress records.
    const partial = data.type === 'partial';
    const ok = partial
      ? withinRateLimit_(link.token, 'rlp_', 'max_progress_per_10_min', 3000)
      : withinRateLimit_(link.token, 'rl_', 'max_per_10_min', 300);
    if (!ok) return json_({ ok: false, message: 'Too many submissions. Please try again later.' });

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      if (partial) return json_(saveResponse_(link, data, 'partial'));
      if (data.type === 'response') {
        if (usedUp_(findLink_(link.token))) return json_({ ok: false, message: USED_MESSAGE });
        const result = saveResponse_(link, data, 'complete');
        if (result.ok && result.newlyComplete) countUse_(link);
        return json_({ ok: result.ok, id: result.id, message: result.message });
      }
      if (data.type === 'contact') return json_(saveContacts_(link, data));
      return json_({ ok: false, message: 'Unknown request.' });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error(err);
    return json_({ ok: false, message: 'Could not save. Please try again.' });
  }
}

function lookupLink_(token) {
  const link = findLink_(token);
  if (!link) return { ok: false, message: 'This link isn’t recognised. Please ask Good Measure for a new one.' };
  if (usedUp_(link)) return { ok: true, open: false, title: 'This link has been used', message: USED_MESSAGE };
  const venue = findVenue_(link.venue_code);
  if (!venue) return { ok: false, message: 'This link isn’t set up yet. Please ask Good Measure for help.' };
  return { ok: true, open: surveysLive_() && link.active && venue.open, survey: link.survey, channel: link.channel, venueName: venue.name };
}

function saveResponse_(link, data, status) {
  const answers = data.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return { ok: false, message: 'No answers received.' };
  let keys = Object.keys(answers);
  if (keys.length > MAX_KEYS) return { ok: false, message: 'Too many answers.' };
  for (let i = 0; i < keys.length; i++) {
    if (!KEY_PATTERN.test(keys[i])) return { ok: false, message: 'Unexpected answer field.' };
  }
  const gated = CONSENT_FIELDS[link.survey];
  if (gated && answers.consent !== 'Yes') {
    keys = keys.filter(function (k) { return gated.indexOf(k.split('_')[0]) < 0; });
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS[link.survey]);
  const header = ensureColumns_(sheet, FIXED_COLUMNS.concat(keys));
  const rid = VISIT_PATTERN.test(String(data.rid || '')) ? String(data.rid) : '';
  const existing = rid ? findResponseRow_(sheet, header, rid) : null;
  // Never let a late partial save overwrite a finished response.
  if (existing && existing.status === 'complete' && status === 'partial') return { ok: true, id: existing.id };
  const newlyComplete = status === 'complete' && !(existing && existing.status === 'complete');
  const id = existing ? existing.id : Utilities.getUuid();
  const record = {
    response_id: id,
    received_at: new Date(),
    venue_code: link.venue_code,
    channel: link.channel,
    version: clean_(String(data.version || '').slice(0, 20)),
    status: status,
    rid: rid
  };
  keys.forEach(function (k) { record[k] = clean_(answers[k]); });
  // The whole row is rewritten, so an answer someone removed (or a withdrawn consent) is cleared too.
  const row = header.map(function (col) { return Object.prototype.hasOwnProperty.call(record, col) ? record[col] : ''; });
  if (existing) sheet.getRange(existing.row, 1, 1, row.length).setValues([row]);
  else sheet.appendRow(row);
  return { ok: true, id: id, newlyComplete: newlyComplete };
}

function findResponseRow_(sheet, header, rid) {
  const last = sheet.getLastRow();
  const col = header.indexOf('rid') + 1;
  if (last < 2 || col < 1) return null;
  const cell = sheet.getRange(2, col, last - 1, 1).createTextFinder(rid).matchEntireCell(true).findNext();
  if (!cell) return null;
  const r = cell.getRow();
  return {
    row: r,
    id: String(sheet.getRange(r, header.indexOf('response_id') + 1).getValue()),
    status: String(sheet.getRange(r, header.indexOf('status') + 1).getValue())
  };
}

function saveProgress_(link, data) {
  const visit = String(data.visit || '');
  const step = Number(data.step);
  const secs = Number(data.secs);
  if (!VISIT_PATTERN.test(visit) || !isFinite(step) || step < 0 || step > 100 || Math.floor(step) !== step) return { ok: false };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEETS.progress) || ensureSheet(ss, SHEETS.progress, PROGRESS_COLUMNS);
  sheet.appendRow([
    new Date(), link.venue_code, link.survey, link.channel,
    clean_(String(data.version || '').slice(0, 20)), visit, step,
    clean_(String(data.name || '').slice(0, 80)),
    isFinite(secs) && secs >= 0 ? Math.min(Math.round(secs), 86400) : ''
  ]);
  return { ok: true };
}

function saveContacts_(link, data) {
  const expectedSurvey = CONTACT_KINDS[data.kind];
  if (!expectedSurvey || expectedSurvey !== link.survey) return { ok: false, message: 'Contact details can’t be sent from this link.' };
  const list = Array.isArray(data.contacts) ? data.contacts.slice(0, 10) : [];
  const now = new Date();
  const rows = list
    .map(function (c) {
      c = c || {};
      return [Utilities.getUuid(), now, link.venue_code, data.kind, clean_(c.role || ''), clean_(c.name || ''), clean_(c.contact || ''), clean_(c.participantId || '')];
    })
    .filter(function (r) { return r[6] !== ''; });
  if (!rows.length) return { ok: false, message: 'No contact details received.' };
  const sheet = contactsSheet_();
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
  return { ok: true };
}

// ---------- lookups ----------

function findLink_(token) {
  if (!token || !TOKEN_PATTERN.test(String(token))) return null;
  const values = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.links).getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const maxCol = header.indexOf('max_uses');
  const usesCol = header.indexOf('uses');
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(token)) {
      return {
        row: i + 1,
        token: String(values[i][0]),
        venue_code: String(values[i][1]).trim(),
        survey: String(values[i][2]).trim(),
        channel: String(values[i][3]).trim(),
        active: truthy_(values[i][4]),
        maxUses: maxCol < 0 ? 0 : Number(values[i][maxCol]) || 0,
        uses: usesCol < 0 ? 0 : Number(values[i][usesCol]) || 0
      };
    }
  }
  return null;
}

const USED_MESSAGE = 'This link has already been used to finish the survey. Thank you for taking part.';

function usedUp_(link) {
  return Boolean(link) && link.maxUses > 0 && link.uses >= link.maxUses;
}

function countUse_(link) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.links);
  const header = ensureColumns_(sheet, LINK_COLUMNS);
  const cell = sheet.getRange(link.row, header.indexOf('uses') + 1);
  cell.setValue((Number(cell.getValue()) || 0) + 1);
}

function findVenue_(code) {
  const values = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.venues).getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]).trim() === code) return { code: code, name: String(values[i][1]).trim() || code, open: truthy_(values[i][2]) };
  }
  return null;
}

function setting_(key) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.settings);
  if (!sheet) return '';
  const values = sheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]).trim() === key) return values[i][1];
  }
  return '';
}

function contactsSheet_() {
  const id = String(setting_('contacts_spreadsheet_id') || '').trim();
  const ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  return ensureSheet(ss, SHEETS.contacts, CONTACT_COLUMNS);
}

// ---------- utilities ----------

function ensureColumns_(sheet, keys) {
  const lastCol = sheet.getLastColumn();
  let header = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  while (header.length && header[header.length - 1] === '') header.pop();
  const missing = keys.filter(function (k, i) { return header.indexOf(k) < 0 && keys.indexOf(k) === i; });
  if (missing.length) {
    sheet.getRange(1, header.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    header = header.concat(missing);
  }
  return header;
}

// Stops answers being read as spreadsheet formulas and caps their length.
function clean_(value) {
  if (typeof value === 'number') return isFinite(value) ? value : '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) value = value.join('; ');
  let text = String(value === null || value === undefined ? '' : value).slice(0, MAX_VALUE).trim();
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return text;
}

function truthy_(value) {
  if (value === true) return true;
  const text = String(value).trim().toLowerCase();
  return text === 'true' || text === 'yes' || text === 'open';
}

function withinRateLimit_(token, prefix, settingKey, fallback) {
  const cache = CacheService.getScriptCache();
  const key = prefix + token;
  const count = Number(cache.get(key) || 0);
  const max = Number(setting_(settingKey) || fallback);
  if (count >= max) return false;
  cache.put(key, String(count + 1), 600);
  return true;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
