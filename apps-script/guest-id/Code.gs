/**
 * Guest ID collection + WhatsApp outbox for the hotel check-in.
 *
 * THIS FILE IS VERSION CONTROL ONLY. It belongs to the Apps Script project bound
 * to the GUEST LIST sheet (not the RSVP sheet). To set up: Extensions > Apps
 * Script in that sheet, paste this file over Code.gs, run `setup` once, then
 * Deploy > New deployment > Web app (execute as: Me, access: Anyone). Later
 * changes: Deploy > Manage deployments > edit > New version (keeps the URL).
 *
 * Tabs:
 *  - "Guest List": the guest sheet. Used headers: Side, Guest Name, Contact No.,
 *    Document Link, Remarks.
 *  - "Uploads": log of every upload.
 *  - "WhatsApp": one row per phone number, read by tools/whatsapp/send.mjs.
 */

var GUEST_SHEET = 'Guest List';
var UPLOADS_SHEET = 'Uploads';
var OUTBOX_SHEET = 'WhatsApp';
var FOLDER_NAME = 'Wedding Guest IDs';
var PAGE_URL = 'https://deepi-ka-harsh.vercel.app/id-upload';
var MAX_BYTES = 8 * 1024 * 1024;
var MAX_UPLOADS = 500;

var MESSAGE_TEMPLATE =
  'Hi {name}! For a smooth hotel check-in at Deepika & Harsh\'s wedding, please upload ' +
  'the Aadhaar (front) or passport (photo page) for {names} here: {link}\n\n' +
  'We delete our copy as soon as check-in is complete. If you would rather not share it ' +
  'online, you can show it at the hotel reception instead.\n\nThank you!';

var CONFIRMATION_TEMPLATE =
  'Thank you! We have received the ID for {names}. We will delete our copy as soon as ' +
  'check-in is complete.\n\n- Deepika & Harsh';

var UPLOADS_HEADER = ['id', 'time', 'firstName', 'lastName', 'phone', 'fileUrl', 'match'];
var OUTBOX_HEADER = ['Phone', 'Name', 'Covers', 'Message', 'Status', 'Sent At', 'Manual Send'];

var FILE_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf'
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Guest IDs')
    .addItem('Build WhatsApp list', 'buildOutbox')
    .addToUi();
}

/** Run once from the editor. Safe to re-run: existing folder and keys are kept. */
function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('folderId')) {
    props.setProperty('folderId', DriveApp.createFolder(FOLDER_NAME).getId());
  }
  if (!props.getProperty('uploadKey')) props.setProperty('uploadKey', randomKey(12));
  if (!props.getProperty('adminToken')) props.setProperty('adminToken', randomKey(32));

  ensureColumn(guestSheet(), 'Remarks');
  getOrCreateSheet(UPLOADS_SHEET, UPLOADS_HEADER);
  buildOutbox();

  console.log('Drive folder: ' + DriveApp.getFolderById(props.getProperty('folderId')).getUrl());
  console.log('Guest link:   ' + guestLink());
  console.log('Admin token (for tools/whatsapp/.env): ' + props.getProperty('adminToken'));
}

function randomKey(length) {
  return Utilities.getUuid().replace(/-/g, '').slice(0, length);
}

function guestLink() {
  return PAGE_URL + '?k=' + PropertiesService.getScriptProperties().getProperty('uploadKey');
}

// ---------------------------------------------------------------- sheet helpers

function headerKey(h) {
  return String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function headerMap(header) {
  var m = {};
  for (var i = 0; i < header.length; i++) m[headerKey(header[i])] = i;
  return m;
}

function guestSheet() {
  var s = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(GUEST_SHEET);
  if (!s) throw new Error('Tab "' + GUEST_SHEET + '" not found');
  return s;
}

function getOrCreateSheet(name, header) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var s = ss.getSheetByName(name);
  if (!s) {
    s = ss.insertSheet(name);
    s.appendRow(header);
  }
  return s;
}

function ensureColumn(sheet, title) {
  var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (!headerMap(header).hasOwnProperty(headerKey(title))) {
    sheet.getRange(1, header.length + 1).setValue(title);
  }
}

// Stops user-supplied text being evaluated as a formula.
function safeCell(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

// ------------------------------------------------------------------- matching

function normalizeName(s) {
  return String(s == null ? '' : s)
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().trim().replace(/\s+/g, ' ');
}

/** Last 10 digits for Indian numbers; the full digit string for foreign ones. */
function normalizePhone(s) {
  var raw = String(s == null ? '' : s).trim();
  var d = raw.replace(/\D/g, '');
  if (d.length < 10) return '';
  if (d.length === 12 && d.indexOf('91') === 0) return d.slice(2);
  if (d.length === 11 && d.charAt(0) === '0') return d.slice(1);
  return d;
}

/**
 * Parses the guest tab. `row` is the 1-based sheet row. A contact of
 * "Collect from Row N" resolves to row N's number.
 */
function parseGuests(values) {
  var m = headerMap(values[0]);
  var guests = [];
  function contactOf(rowNumber, depth) {
    var r = values[rowNumber - 1];
    if (!r || depth > 5) return '';
    var raw = String(r[m.contactno] == null ? '' : r[m.contactno]);
    var ref = raw.match(/row\D*(\d+)/i);
    return ref ? contactOf(Number(ref[1]), depth + 1) : normalizePhone(raw);
  }
  for (var i = 1; i < values.length; i++) {
    var name = String(values[i][m.guestname] || '').trim();
    if (!name || isTotalRow(values[i])) continue;
    var rawContact = String(values[i][m.contactno] == null ? '' : values[i][m.contactno]);
    guests.push({
      row: i + 1,
      name: name,
      title: titled(name, values[i][m.gender]),
      phone: contactOf(i + 1, 0),
      ownPhone: /row/i.test(rawContact) ? '' : normalizePhone(rawContact),
      link: String(values[i][m.documentlink] || '').trim()
    });
  }
  return guests;
}

/** Adds Mr./Ms. from the Gender column; names without a gender stay as they are. */
function titled(name, gender) {
  var g = String(gender || '').trim().toLowerCase();
  if (/^(mr|ms|mrs)\b/i.test(name)) return name;
  if (g === 'male' || g === 'm') return 'Mr. ' + name;
  if (g === 'female' || g === 'f') return 'Ms. ' + name;
  return name;
}

function isTotalRow(row) {
  return /^\s*total/i.test(String(row[0] || ''));
}

/**
 * Picks the sheet row for an upload, or none when it isn't safe to guess.
 * `owners` maps a file URL to who uploaded it ({ name, phone }), so two people
 * sharing a first name and a phone number can't overwrite each other.
 */
function matchGuest(guests, first, last, phone, owners) {
  var full = normalizeName(first + ' ' + last);
  var candidates = guests.filter(function (g) { return normalizeName(g.name) === full; });
  if (!candidates.length) {
    var f = normalizeName(first);
    candidates = guests.filter(function (g) { return normalizeName(g.name) === f; });
  }

  function takenByOther(g) {
    return Boolean(g.link && owners[g.link] && owners[g.link].name !== full);
  }

  var byPhone = candidates.filter(function (g) { return g.phone && g.phone === phone; });
  if (byPhone.length === 1 && !takenByOther(byPhone[0])) {
    return { guest: byPhone[0], type: 'name+phone', candidates: candidates };
  }
  // A name-only match may be replaced by the same person uploading it again.
  function isRepeat(g) {
    var o = owners[g.link];
    return Boolean(o && o.name === full && o.phone === phone);
  }
  if (!byPhone.length && candidates.length === 1 && (!candidates[0].link || isRepeat(candidates[0]))) {
    return { guest: candidates[0], type: 'name-only', candidates: candidates };
  }
  return { guest: null, type: 'new-row', candidates: candidates };
}

// ------------------------------------------------------------------ web app

function respond(obj, callback) {
  var json = JSON.stringify(obj);
  if (callback && /^[A-Za-z_$][\w$]*$/.test(callback)) {
    return ContentService.createTextOutput(callback + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

/** Public read: only says whether a submission id was saved. Never returns guest data. */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'status' && p.id) {
    return respond({ ok: true, saved: findUpload(p.id) }, p.callback);
  }
  return respond({ ok: true }, p.callback);
}

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();

    if (data.action === 'outbox' || data.action === 'markSent') {
      if (!data.token || data.token !== props.getProperty('adminToken')) {
        return respond({ ok: false, error: 'bad_token' });
      }
      return respond(data.action === 'outbox' ? readOutbox() : markSent(data.phone, data.status));
    }

    if (data.action === 'confirmations' || data.action === 'markConfirmed') {
      if (!data.token || data.token !== props.getProperty('adminToken')) {
        return respond({ ok: false, error: 'bad_token' });
      }
      return respond(data.action === 'confirmations' ? readConfirmations() : markConfirmed(data.ids));
    }

    if (data.action !== 'upload') return respond({ ok: false, error: 'invalid' });
    if (!data.key || data.key !== props.getProperty('uploadKey')) {
      return respond({ ok: false, error: 'bad_key' });
    }

    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      return respond(saveUpload(data, props.getProperty('folderId')));
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.log('doPost failed: ' + err);
    return respond({ ok: false, error: 'server' });
  }
}

function uploadRows() {
  var s = getOrCreateSheet(UPLOADS_SHEET, UPLOADS_HEADER);
  return s.getDataRange().getValues().slice(1);
}

function findUpload(id) {
  return uploadRows().some(function (r) { return r[0] === id; });
}

function saveUpload(data, folderId) {
  var id = String(data.id || '');
  var first = String(data.firstName || '').trim().slice(0, 60);
  var last = String(data.lastName || '').trim().slice(0, 60);
  var phone = normalizePhone(data.phone);
  if (!/^[\w-]{8,64}$/.test(id) || !first || !last || !phone) return { ok: false, error: 'invalid' };

  var ext = FILE_TYPES[data.mimeType];
  if (!ext) return { ok: false, error: 'bad_type' };
  var base64 = String(data.data || '');
  if (!base64) return { ok: false, error: 'invalid' };
  if (base64.length * 0.75 > MAX_BYTES) return { ok: false, error: 'too_large' };

  var log = uploadRows();
  if (log.some(function (r) { return r[0] === id; })) return { ok: true }; // retry of a saved upload
  if (log.length >= MAX_UPLOADS) return { ok: false, error: 'server' };

  var folder = DriveApp.getFolderById(folderId);
  var fileName = uniqueFileName(folder, fileSlug(first, last), ext);
  var file = folder.createFile(
    Utilities.newBlob(Utilities.base64Decode(base64), data.mimeType, fileName));
  var url = file.getUrl();

  var match = recordInGuestList(first, last, phone, url, log);
  getOrCreateSheet(UPLOADS_SHEET, UPLOADS_HEADER).appendRow(
    [id, new Date().toISOString(), safeCell(first), safeCell(last), phone, url, match]);
  return { ok: true };
}

function fileSlug(first, last) {
  var slug = normalizeName(first + ' ' + last)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'guest';
}

function uniqueFileName(folder, slug, ext) {
  var name = slug + '.' + ext;
  for (var n = 2; folder.getFilesByName(name).hasNext(); n++) name = slug + '-' + n + '.' + ext;
  return name;
}

function recordInGuestList(first, last, phone, url, log) {
  var sheet = guestSheet();
  ensureColumn(sheet, 'Remarks');
  var values = sheet.getDataRange().getValues();
  var m = headerMap(values[0]);

  var owners = {};
  log.forEach(function (r) {
    owners[r[5]] = { name: normalizeName(r[2] + ' ' + r[3]), phone: normalizePhone(r[4]) };
  });

  var result = matchGuest(parseGuests(values), first, last, phone, owners);
  var fullName = first + ' ' + last;

  if (result.guest) {
    var row = result.guest.row;
    sheet.getRange(row, m.documentlink + 1).setValue(url);
    if (result.type === 'name-only') {
      sheet.getRange(row, m.remarks + 1).setValue(safeCell(
        'Name-only match, verify: uploaded as ' + fullName + ' from ' + phone));
    }
    return result.type + ' (row ' + row + ')';
  }

  var newRow = values[0].map(function () { return ''; });
  newRow[m.guestname] = safeCell(fullName);
  // Foreign numbers keep their + so they are not mistaken for Indian ones.
  newRow[m.contactno] = phone.length > 10 ? safeCell('+' + phone) : phone;
  newRow[m.documentlink] = url;
  newRow[m.remarks] = result.candidates.length
    ? 'Added by upload. Possible duplicate of row ' +
      result.candidates.map(function (g) { return g.row; }).join(', ')
    : 'Added by upload';

  var target = values.length + 1;
  for (var i = 1; i < values.length; i++) {
    if (isTotalRow(values[i])) {
      target = i + 1;
      break;
    }
  }
  if (target <= values.length) sheet.insertRowBefore(target);
  sheet.getRange(target, 1, 1, newRow.length).setValues([newRow]);
  return result.type + ' (row ' + target + ')';
}

// ------------------------------------------------------------------ WhatsApp

function joinNames(names) {
  if (names.length < 2) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** One entry per phone number, covering everyone whose contact resolves to it. */
function groupByPhone(guests) {
  var groups = {};
  var order = [];
  guests.forEach(function (g) {
    if (!g.phone) return;
    if (!groups[g.phone]) {
      groups[g.phone] = { phone: g.phone, contact: null, names: [], titles: [] };
      order.push(g.phone);
    }
    groups[g.phone].names.push(g.name);
    groups[g.phone].titles.push(g.title);
    if (g.ownPhone === g.phone && !groups[g.phone].contact) groups[g.phone].contact = g;
  });
  return order.map(function (p) {
    var grp = groups[p];
    grp.greeting = grp.contact ? grp.contact.title : grp.titles[0];
    grp.contact = grp.contact ? grp.contact.name : grp.names[0];
    return grp;
  });
}

function internationalPhone(phone) {
  return phone.length === 10 ? '91' + phone : phone;
}

/** Rebuilds the WhatsApp tab. Edited messages and sent statuses are kept. */
function buildOutbox() {
  var sheet = getOrCreateSheet(OUTBOX_SHEET, OUTBOX_HEADER);
  var previous = {};
  sheet.getDataRange().getValues().slice(1).forEach(function (r) { previous[String(r[0])] = r; });

  var link = guestLink();
  var rows = groupByPhone(parseGuests(guestSheet().getDataRange().getValues())).map(function (g, i) {
    var phone = internationalPhone(g.phone);
    var old = previous[phone];
    // A kept message still follows the current link if the upload key changes.
    var message = (old && String(old[3]).replace(/https:\/\/\S*\/id-upload\S*/g, link)) || MESSAGE_TEMPLATE
      .replace('{name}', g.greeting)
      .replace('{names}', joinNames(g.titles))
      .replace('{link}', link);
    var manual = '=HYPERLINK("https://wa.me/' + phone + '?text="&ENCODEURL(D' + (i + 2) +
      '),"Open chat")';
    return [phone, g.contact, g.names.join(', '), message,
            old ? old[4] : '', old ? old[5] : '', manual];
  });

  sheet.clearContents();
  sheet.getRange('A:A').setNumberFormat('@');
  sheet.getRange(1, 1, 1, OUTBOX_HEADER.length).setValues([OUTBOX_HEADER]);
  if (rows.length) sheet.getRange(2, 1, rows.length, OUTBOX_HEADER.length).setValues(rows);
}

function readOutbox() {
  var sheet = getOrCreateSheet(OUTBOX_SHEET, OUTBOX_HEADER);
  var rows = sheet.getDataRange().getValues().slice(1).map(function (r) {
    return { phone: String(r[0]), name: r[1], covers: r[2], message: r[3], status: r[4] };
  });
  return { ok: true, rows: rows };
}

function markSent(phone, status) {
  var sheet = getOrCreateSheet(OUTBOX_SHEET, OUTBOX_HEADER);
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(phone)) {
      sheet.getRange(i + 1, 5, 1, 2).setValues([[safeCell(status), new Date().toISOString()]]);
      return { ok: true };
    }
  }
  return { ok: false, error: 'not_found' };
}

// ------------------------------------------------------------- confirmations

/** Uploads not yet acknowledged, one message per uploader's phone number. */
function readConfirmations() {
  var sheet = getOrCreateSheet(UPLOADS_SHEET, UPLOADS_HEADER);
  ensureColumn(sheet, 'confirmedAt');
  var values = sheet.getDataRange().getValues();
  var m = headerMap(values[0]);
  var guestValues = guestSheet().getDataRange().getValues();
  var gm = headerMap(guestValues[0]);
  var genders = {};
  guestValues.slice(1).forEach(function (r) {
    if (r[gm.documentlink]) genders[r[gm.documentlink]] = r[gm.gender];
  });
  var groups = {};
  values.slice(1).forEach(function (r) {
    if (!r[m.id] || r[m.confirmedat]) return;
    var phone = internationalPhone(String(r[m.phone]));
    var group = groups[phone] || (groups[phone] = { phone: phone, ids: [], names: [] });
    var name = titled((r[m.firstname] + ' ' + r[m.lastname]).trim(), genders[r[m.fileurl]]);
    group.ids.push(r[m.id]);
    if (group.names.indexOf(name) === -1) group.names.push(name);
  });
  return {
    ok: true,
    rows: Object.keys(groups).map(function (phone) {
      var g = groups[phone];
      return { phone: phone, ids: g.ids, message: CONFIRMATION_TEMPLATE.replace('{names}', joinNames(g.names)) };
    })
  };
}

function markConfirmed(ids) {
  var sheet = getOrCreateSheet(UPLOADS_SHEET, UPLOADS_HEADER);
  ensureColumn(sheet, 'confirmedAt');
  var values = sheet.getDataRange().getValues();
  var m = headerMap(values[0]);
  for (var i = 1; i < values.length; i++) {
    if ((ids || []).indexOf(values[i][m.id]) !== -1) {
      sheet.getRange(i + 1, m.confirmedat + 1).setValue(new Date().toISOString());
    }
  }
  return { ok: true };
}
