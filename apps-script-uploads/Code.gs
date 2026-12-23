/**
 * Good Measure venue uploads: receives files from upload.html and saves them to Google Drive.
 *
 * This is a separate Apps Script from the surveys on purpose. It belongs to its own spreadsheet,
 * and appsscript.json limits its Drive access to files and folders this script made itself.
 * Nothing here lists, reads back or returns a file, so an upload link can only ever send.
 * Setup steps are in README.md.
 */

const SHEETS = { settings: 'Settings', venues: 'Venues', links: 'Links', records: 'Records', uploads: 'Uploads' };

const VENUE_COLUMNS = ['code', 'name', 'open', 'letter_signed', 'contact_email', 'folder_id', 'notes'];
const LINK_COLUMNS = ['token', 'venue_code', 'active', 'expires_at', 'max_files', 'files', 'url', 'created_at'];
const RECORD_COLUMNS = ['key', 'label', 'help', 'active'];
const UPLOAD_COLUMNS = ['upload_id', 'received_at', 'venue_code', 'record', 'original_name', 'saved_name', 'size_kb', 'drive_file_id', 'checked'];

const SETTINGS = [
  ['uploads_live', true, 'Master switch. Untick to close every upload link at once.'],
  ['base_url', '', 'Where the pages are published, ending in /'],
  ['root_folder_id', '', 'Filled in by setup: the Drive folder that holds one folder per venue. Don’t change it.'],
  ['max_file_mb', 10, 'Largest file accepted, in MB (20 at most)'],
  ['max_files_per_link', 60, 'Files each new link accepts before it closes'],
  ['delete_by', '', 'The deletion date promised to venues, shown on the page, for example 31 March 2027']
];

// What venues can pick on the page. Edit on the Records sheet after setup.
const RECORDS = [
  ['bookings', 'Booking data', 'Last three months. Totals are enough: bookings and covers by day and time, party sizes, returning guests', true],
  ['google', 'Google Business Profile figures and reviews', 'Last three months. Screenshots or a PDF are fine', true],
  ['menus', 'Old menus', 'Menus, drinks lists or price lists from the last year or two', true],
  ['other', 'Other', 'For example a tips policy, training checklist, events list, access information or booking terms', true]
];

// Senders who pick this one are asked to say what the file is.
const OTHER_KEY = 'other';
const MAX_TITLE = 60;

// The only file types accepted. Old .doc/.xls and macro files (.docm/.xlsm) are left out because they can carry code.
const TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic'
};

const HARD_MAX_MB = 20;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const UPLOAD_ID_PATTERN = /^[a-f0-9-]{16,40}$/i;
const ATTEMPTS_PER_10_MIN = 80;
const EMAIL_GAP_SECS = 900;
const MAX_CONTACTS = 5;

// ---------- spreadsheet menu and setup ----------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Good Measure')
    .addItem('Set up sheets and folder', 'setup')
    .addItem('Create upload link for selected venue…', 'createUploadLink')
    .addToUi();
}

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(ss, SHEETS.settings, ['key', 'value', 'notes'], SETTINGS, [[2, 2, 1]]);
  ensureSheet_(ss, SHEETS.venues, VENUE_COLUMNS, [], [[2, 3, 100], [2, 4, 100]]);
  ensureSheet_(ss, SHEETS.links, LINK_COLUMNS, []);
  ensureSheet_(ss, SHEETS.records, RECORD_COLUMNS, RECORDS, [[2, 4, RECORDS.length]]);
  ensureSheet_(ss, SHEETS.uploads, UPLOAD_COLUMNS, []);
  if (!setting_('root_folder_id')) setSetting_('root_folder_id', createFolder_('Venue uploads', null));
  ss.toast('Ready. Move the "Venue uploads" folder from My Drive into your shared drive.', 'Good Measure', 10);
}

function ensureSheet_(ss, name, headers, rows, checkboxes) {
  if (ss.getSheetByName(name)) return;
  const sheet = ss.insertSheet(name);
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  if (rows.length) sheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  (checkboxes || []).forEach(function (c) { sheet.getRange(c[0], c[1], c[2], 1).insertCheckboxes(); });
}

function createUploadLink() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  const row = sheet.getName() === SHEETS.venues ? sheet.getActiveRange().getRow() : 0;
  if (row < 2) return ui.alert('Select a venue row on the Venues sheet first.');
  const venue = findVenue_(String(sheet.getRange(row, 1).getValue()).trim());
  if (!venue) return ui.alert('That row has no venue code.');
  if (!venue.open) return ui.alert('Tick "open" for ' + venue.code + ' first.');
  if (!venue.signed) return ui.alert('Tick "letter_signed" once both sides have signed the data letter. Uploads stay closed until then.');
  const emails = splitEmails_(venue.contact);
  if (emails.bad.length) return ui.alert('Check contact_email. This isn’t an email address: ' + emails.bad.join(', ') + '\n\nPut a comma between addresses.');
  if (emails.good.length > MAX_CONTACTS) return ui.alert('contact_email can hold up to ' + MAX_CONTACTS + ' addresses.');
  let base = String(setting_('base_url')).trim();
  if (!/^https:\/\//.test(base)) return ui.alert('Set base_url on the Settings sheet first. It must start with https://');
  if (base.slice(-1) !== '/') base += '/';

  const answer = ui.prompt('Upload link for ' + venue.code,
    'How many days should it stay open? (1 to 60)\n\nAny earlier upload link for this venue will be closed.', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  const days = Number(String(answer.getResponseText()).trim());
  if (!(days >= 1 && days <= 60 && Math.floor(days) === days)) return ui.alert('Enter a whole number from 1 to 60.');

  if (!venue.folderId) writeCell_(SHEETS.venues, venue.row, 'folder_id', createFolder_(venue.code + ' uploads', String(setting_('root_folder_id'))));
  const url = addLink_(venue.code, base, days);
  ui.alert('Upload link for ' + venue.code + ', open for ' + days + ' days:\n\n' + url +
    '\n\nAnyone with it can send files, but nobody can see or download any. It’s also on the Links sheet.');
}

function addLink_(code, base, days) {
  const links = table_(SHEETS.links);
  links.rows.forEach(function (r) {
    if (String(r.venue_code).trim() === code && truthy_(r.active)) writeCell_(SHEETS.links, r._row, 'active', false);
  });
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  const now = new Date();
  // The code sits after "#", which browsers never send to the web host, so it stays out of its logs.
  const url = base + 'upload.html#t=' + token;
  appendRecord_(SHEETS.links, {
    token: token, venue_code: code, active: true, expires_at: new Date(now.getTime() + days * 86400000),
    max_files: Number(setting_('max_files_per_link')) || 60, files: 0, url: url, created_at: now
  });
  return url;
}

// ---------- web app ----------

function doGet() {
  return json_({ ok: true, service: 'Good Measure uploads' });
}

function doPost(e) {
  try {
    const body = e && e.postData && e.postData.contents;
    if (!body || body.length > HARD_MAX_MB * 1024 * 1024 * 1.4) return fail_('That file is too large.');
    const data = JSON.parse(body);
    const access = checkAccess_(data.token);
    if (!access.ok) return json_(access);
    if (data.type === 'link') return json_(describe_(access));
    if (data.type === 'upload') return json_(receive_(access, data));
    return fail_('Unknown request.');
  } catch (err) {
    console.error(err);
    return fail_('That didn’t save. Please try again.');
  }
}

// Every check must pass; anything missing or unclear counts as closed.
function checkAccess_(token) {
  const link = findLink_(token);
  if (!link) return { ok: false, message: 'This link isn’t recognised. Please ask Good Measure for a new one.' };
  const venue = findVenue_(link.code);
  if (!truthy_(setting_('uploads_live')) || !link.active || !venue || !venue.open || !venue.signed || !venue.folderId) {
    return { ok: false, message: 'This upload link is closed. Please ask Good Measure if you still have files to send.' };
  }
  if (!link.expires || link.expires.getTime() <= Date.now()) {
    return { ok: false, message: 'This upload link has expired. Please ask Good Measure for a new one.' };
  }
  return { ok: true, link: link, venue: venue };
}

function describe_(access) {
  return {
    ok: true,
    venueName: access.venue.name,
    closes: Utilities.formatDate(access.link.expires, 'Europe/London', 'd MMMM yyyy'),
    deleteBy: String(setting_('delete_by') || ''),
    maxMb: maxMb_(),
    types: Object.keys(TYPES),
    records: activeRecords_().map(function (r) { return { key: r.key, label: r.label, help: r.help, askTitle: r.key === OTHER_KEY }; })
  };
}

function receive_(access, data) {
  const link = access.link;
  if (!withinRateLimit_(link.token)) return { ok: false, message: 'Too many files at once. Please wait ten minutes and try again.' };
  const uploadId = String(data.uploadId || '');
  if (!UPLOAD_ID_PATTERN.test(uploadId)) return { ok: false, message: 'Something was missing. Please refresh the page and try again.' };
  const record = activeRecords_().filter(function (r) { return r.key === data.record; })[0];
  if (!record) return { ok: false, message: 'Please choose what the file is.' };
  const isOther = record.key === OTHER_KEY;
  const title = isOther ? clean_(String(data.title || '').slice(0, MAX_TITLE)) : '';
  if (isOther && !title) return { ok: false, message: 'Please give the file a title.' };

  const originalName = String(data.name || '').slice(0, 150);
  const ext = (originalName.match(/\.([a-z0-9]{1,5})$/i) || ['', ''])[1].toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(TYPES, ext)) return { ok: false, message: 'That file type isn’t accepted. Please send a PDF, Word (.docx), Excel (.xlsx), CSV or photo.' };

  const content = typeof data.content === 'string' ? data.content : '';
  if (!content) return { ok: false, message: 'That file is empty.' };
  if (content.length > maxMb_() * 1024 * 1024 * 4 / 3 + 4) return { ok: false, message: 'That file is larger than ' + maxMb_() + ' MB.' };
  const bytes = Utilities.base64Decode(content);
  const problem = contentProblem_(ext, bytes);
  if (problem) return { ok: false, message: problem };

  const place = reserve_(link.token, uploadId);
  if (!place.ok || place.already) return place;

  const now = new Date();
  // The saved name is ours, not the sender's file name, which is kept in the log only. A title for "Other" is added with symbols removed.
  const savedName = [access.venue.code, record.label + (title ? ' ' + title : ''), Utilities.formatDate(now, 'Europe/London', 'yyyy-MM-dd HHmm'), uploadId.slice(0, 8)]
    .join(' - ').replace(/[^\w \-]/g, '') + '.' + ext;
  let file;
  try {
    file = Drive.Files.create({ name: savedName, mimeType: TYPES[ext], parents: [access.venue.folderId] },
      Utilities.newBlob(bytes, TYPES[ext], savedName), { supportsAllDrives: true, fields: 'id' });
  } catch (err) {
    release_(link.token);
    throw err;
  }
  withLock_(function () {
    appendRecord_(SHEETS.uploads, {
      upload_id: uploadId, received_at: now, venue_code: access.venue.code, record: record.label + (title ? ': ' + title : ''),
      original_name: clean_(originalName), saved_name: savedName, size_kb: Math.ceil(bytes.length / 1024),
      drive_file_id: file.id, checked: false
    });
  });
  tellVenue_(access, record);
  return { ok: true };
}

// Checks what is inside the file, not just its name.
function contentProblem_(ext, bytes) {
  const mismatch = 'That file’s contents don’t match its type. Please save it again as a PDF and resend.';
  const head = bytes.slice(0, 12).map(function (b) { return (b + 256) % 256; });
  const starts = function (sig, at) { return sig.every(function (b, i) { return head[(at || 0) + i] === b; }); };
  if (ext === 'pdf') return starts([0x25, 0x50, 0x44, 0x46, 0x2D]) ? '' : mismatch;
  if (ext === 'png') return starts([0x89, 0x50, 0x4E, 0x47]) ? '' : mismatch;
  if (ext === 'jpg' || ext === 'jpeg') return starts([0xFF, 0xD8, 0xFF]) ? '' : mismatch;
  if (ext === 'heic') return starts([0x66, 0x74, 0x79, 0x70], 4) ? '' : mismatch;
  const text = Utilities.newBlob(bytes).getDataAsString('ISO-8859-1');
  if (ext === 'csv') return text.indexOf('\u0000') < 0 ? '' : 'That CSV couldn’t be read. Please send it as an Excel (.xlsx) file.';
  if (!starts([0x50, 0x4B, 0x03, 0x04]) || text.indexOf(ext === 'docx' ? 'word/' : 'xl/') < 0) {
    return 'That file couldn’t be read. If it has a password, remove it, or send a PDF.';
  }
  if (/vbaProject/i.test(text)) return 'That file contains macros. Please send it as a PDF.';
  return '';
}

// Takes one of the link's places before saving, so many files sent at once can't pass the limit.
function reserve_(token, uploadId) {
  return withLock_(function () {
    // A repeat of a file that already arrived (for example after a dropped connection) isn't saved twice.
    if (table_(SHEETS.uploads).rows.some(function (r) { return String(r.upload_id) === uploadId; })) return { ok: true, already: true };
    const link = findLink_(token);
    if (!link || !link.active) return { ok: false, message: 'This upload link is closed.' };
    if (!(link.files < link.maxFiles)) return { ok: false, message: 'This link has reached its limit. Please ask Good Measure for a new one.' };
    writeCell_(SHEETS.links, link.row, 'files', link.files + 1);
    return { ok: true };
  });
}

function release_(token) {
  withLock_(function () {
    const link = findLink_(token);
    if (link) writeCell_(SHEETS.links, link.row, 'files', Math.max(0, link.files - 1));
  });
}

// One email per burst of uploads, so the venue's contact notices anything they didn't expect.
function tellVenue_(access, record) {
  const to = splitEmails_(access.venue.contact).good.slice(0, MAX_CONTACTS).join(',');
  if (!to) return;
  // The title is left out: anyone with the link can write it, and this email comes from Good Measure.
  const what = record.key === OTHER_KEY ? 'a file marked “' + record.label + '”' : record.label;
  const cache = CacheService.getScriptCache();
  const key = 'mail_' + access.venue.code;
  if (cache.get(key)) return;
  cache.put(key, '1', EMAIL_GAP_SECS);
  try {
    MailApp.sendEmail({
      to: to,
      name: 'Good Measure',
      subject: 'Files received for ' + access.venue.name,
      body: 'Hello,\n\nSomeone has just used ' + access.venue.name + '’s Good Measure upload link to send: ' + what +
        '.\n\nThis email covers everything sent in the next 15 minutes, so you may not get one for every file. ' +
        'If you weren’t expecting this, or something was sent by mistake, reply to this email and we’ll close the link and delete it.\n\nGood Measure'
    });
  } catch (err) {
    console.error(err); // The file is already safe; a failed email shouldn't tell the sender otherwise.
  }
}

// contact_email can hold several addresses, separated by commas, semicolons or new lines.
function splitEmails_(text) {
  const all = String(text || '').split(/[,;\n]+/).map(function (t) { return t.trim(); }).filter(Boolean);
  const valid = function (t) { return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(t); };
  return { good: all.filter(valid), bad: all.filter(function (t) { return !valid(t); }) };
}

// ---------- lookups ----------

function findLink_(token) {
  if (!TOKEN_PATTERN.test(String(token || ''))) return null;
  const r = table_(SHEETS.links).rows.filter(function (row) { return String(row.token) === token; })[0];
  if (!r) return null;
  const expires = r.expires_at instanceof Date && !isNaN(r.expires_at.getTime()) ? r.expires_at : null;
  return { row: r._row, token: token, code: String(r.venue_code).trim(), active: truthy_(r.active), expires: expires,
    maxFiles: Number(r.max_files) || 0, files: Number(r.files) || 0 };
}

function findVenue_(code) {
  if (!code) return null;
  const r = table_(SHEETS.venues).rows.filter(function (row) { return String(row.code).trim() === code; })[0];
  return r ? { row: r._row, code: code, name: String(r.name).trim() || code, open: truthy_(r.open), signed: truthy_(r.letter_signed),
    contact: String(r.contact_email || '').trim(), folderId: String(r.folder_id || '').trim() } : null;
}

function activeRecords_() {
  return table_(SHEETS.records).rows
    .filter(function (r) { return truthy_(r.active) && String(r.key).trim() && String(r.label).trim(); })
    .map(function (r) { return { key: String(r.key).trim(), label: String(r.label).trim(), help: String(r.help || '').trim() }; });
}

function maxMb_() {
  const mb = Number(setting_('max_file_mb'));
  return mb > 0 ? Math.min(mb, HARD_MAX_MB) : 10;
}

function setting_(key) {
  const r = table_(SHEETS.settings).rows.filter(function (row) { return String(row.key).trim() === key; })[0];
  return r ? r.value : '';
}

function setSetting_(key, value) {
  const r = table_(SHEETS.settings).rows.filter(function (row) { return String(row.key).trim() === key; })[0];
  if (r) writeCell_(SHEETS.settings, r._row, 'value', value);
  else appendRecord_(SHEETS.settings, { key: key, value: value, notes: '' });
}

// ---------- utilities ----------

function table_(name) {
  const values = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name).getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  return { header: header, rows: values.slice(1).map(function (row, i) {
    const record = { _row: i + 2 };
    header.forEach(function (col, c) { if (col) record[col] = row[c]; });
    return record;
  }) };
}

function writeCell_(name, row, column, value) {
  const col = table_(name).header.indexOf(column) + 1;
  if (col < 1) throw new Error('Missing column ' + column + ' on ' + name);
  SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name).getRange(row, col).setValue(value);
}

function appendRecord_(name, record) {
  const row = table_(name).header.map(function (col) { return Object.prototype.hasOwnProperty.call(record, col) ? record[col] : ''; });
  SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name).appendRow(row);
}

function createFolder_(name, parentId) {
  const meta = { name: name, mimeType: 'application/vnd.google-apps.folder' };
  if (parentId) meta.parents = [parentId];
  return Drive.Files.create(meta, null, { supportsAllDrives: true, fields: 'id' }).id;
}

function withLock_(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const result = work();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

function withinRateLimit_(token) {
  const cache = CacheService.getScriptCache();
  const key = 'rl_' + token;
  const count = Number(cache.get(key) || 0);
  if (count >= ATTEMPTS_PER_10_MIN) return false;
  cache.put(key, String(count + 1), 600);
  return true;
}

// Stops a file name being read as a spreadsheet formula.
function clean_(value) {
  const text = String(value).replace(/[\u0000-\u001f]/g, ' ').trim();
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function truthy_(value) {
  return value === true || ['true', 'yes'].indexOf(String(value).trim().toLowerCase()) >= 0;
}

function fail_(message) { return json_({ ok: false, message: message }); }

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
