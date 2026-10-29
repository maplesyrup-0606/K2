// Google Apps Script for the feedback sheet.
// Setup: open the target Google Sheet -> Extensions -> Apps Script, replace
// everything with this file, set SECRET to the same value as
// FEEDBACK_SHEET_SECRET in backend/.env, then Deploy -> New deployment -> Web
// app (Execute as: Me, Access: Anyone). Put the /exec URL in
// FEEDBACK_SHEET_WEBHOOK_URL. After any later edit, deploy a NEW VERSION.
// Needs the Drive + Sheets scopes (see appsscript.json oauthScopes).
//
// Sheet columns: Time | User | Category | Message | Page | Device |
//                Photo 1 | Photo 2 | Photo 3
//
// Privacy: photos are saved link-shared ("anyone with the link can view"),
// because =IMAGE() fetches without the viewer's login.
const SECRET = 'change-me';
const FOLDER_NAME = 'K2 Feedback Photos';
const FOLDER_ID = ''; // optional: paste a Drive folder ID to use a specific folder
const MAX_PHOTOS = 3;
const THUMBNAIL_WIDTH = 400;
const LOCK_WAIT_MS = 30000;

function getFolder() {
  if (FOLDER_ID) return DriveApp.getFolderById(FOLDER_ID);
  const folders = DriveApp.getFoldersByName(FOLDER_NAME);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(FOLDER_NAME);
}

// User-supplied text must never become a formula (=IMPORTXML(...), =IMAGE(...)
// beacons, etc.), so a leading formula character is neutralised with an
// apostrophe, which Sheets treats as "this is text" and does not display.
function safe(value) {
  const text = String(value == null ? '' : value);
  return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
}

// Saves one photo to Drive and returns an =IMAGE() formula for its cell.
function savePhoto(folder, photo) {
  const blob = Utilities.newBlob(Utilities.base64Decode(photo.data), 'image/jpeg', photo.name);
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return '=IMAGE("https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w' + THUMBNAIL_WIDTH + '")';
}

// The seen-flag lives in script properties, which outlive rows someone deletes
// from the sheet. Only skip a retry if its row is really still there.
function rowExists(createdAt) {
  const sheet = SpreadsheetApp.getActiveSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) return false;
  const times = sheet.getRange(1, 1, lastRow, 1).getDisplayValues();
  return times.some(function (row) { return row[0] === createdAt; });
}

function doPost(e) {
  if (SECRET === 'change-me') {
    return ContentService.createTextOutput('unconfigured');
  }
  const body = JSON.parse(e.postData.contents);
  if (body.secret !== SECRET) {
    return ContentService.createTextOutput('forbidden');
  }

  // One request at a time, so a retry racing the original can't double-write.
  const lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    const properties = PropertiesService.getScriptProperties();
    // Ids restart at 1 per database, so the key carries the environment.
    const seenKey = 'feedback-' + (body.env || 'dev') + '-' + body.id;
    if (body.id != null && properties.getProperty(seenKey) && rowExists(body.created_at)) {
      return ContentService.createTextOutput('ok'); // retry of a row already written
    }

    const photos = (body.photos || []).slice(0, MAX_PHOTOS);
    const photoCells = [];
    if (photos.length > 0) {
      const folder = getFolder();
      photos.forEach(function (photo) {
        photoCells.push(savePhoto(folder, photo));
      });
    }
    while (photoCells.length < MAX_PHOTOS) photoCells.push('');

    SpreadsheetApp.getActiveSheet().appendRow([
      body.created_at,
      safe(body.username),
      safe(body.category),
      safe(body.message),
      safe(body.page),
      safe(body.user_agent),
    ].concat(photoCells));
    if (body.id != null) properties.setProperty(seenKey, '1');
    return ContentService.createTextOutput('ok');
  } finally {
    lock.releaseLock();
  }
}
