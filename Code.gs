const SPREADSHEET_ID = '1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs';
const FORM_BASE_URL = 'https://maintenance-form.onrender.com/';
// Express server base URL for task-scoped sensitive data storage (x-api-key authenticated).
// Sensitive fields (address, importantNotes, accessInfo) are posted here server-side
// and never placed in signed tokens or URL query parameters.
const SERVER_URL = (() => {
  const props = PropertiesService.getScriptProperties();
  return props.getProperty('SERVER_URL') || FORM_BASE_URL;
})();
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours — must match server TOKEN_TTL_MS

const ISSUER = 'hermes-maintenance-form';
const AUDIENCE = 'maintenance-form';

function getSigningSecret() {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('SIGNING_SECRET');
  if (!secret || secret.trim().length === 0) {
    throw new Error('SIGNING_SECRET not configured in Script Properties');
  }
  return secret.trim();
}

function base64UrlNoPadding(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/g, '');
}

function canonicalJson(value) {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    for (var i = 0; i < value.length; i++) {
      var item = value[i];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol' || typeof item === 'bigint') {
        throw new TypeError('Unsupported value in canonical JSON');
      }
    }
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  if (typeof value === 'object') {
    var proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('Only plain objects are supported');
    }
    var keys = Object.keys(value).sort();
    return '{' + keys.map(function(key) {
      return JSON.stringify(key) + ':' + canonicalJson(value[key]);
    }).join(',') + '}';
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!isFinite(value)) {
      throw new TypeError('Non-finite number in canonical JSON');
    }
    return JSON.stringify(value);
  }
  throw new TypeError('Unsupported value in canonical JSON');
}

function nowMs() { return Date.now(); }

function generateUuidV4() {
  const bytes = Utilities.getUuid(); // UUID v4, cryptographically random
  return bytes.toString();
}

/**
 * Generates a signed JWT-like token for the maintenance form.
 * Same algorithm as hermes_link_generator.js (Node.js): HMAC-SHA256,
 * canonical JSON, base64url without padding.
 * Claims: iss, aud, exp, iat, jti, taskId, taskIds, techId, propertyId, formData.
 * TTL: 24 hours (TOKEN_TTL_MS).
 */
function generateSignedToken(taskIds, techId, propertyId, formData) {
  if (!taskIds || !Array.isArray(taskIds) || taskIds.length === 0) {
    throw new Error('Invalid taskIds: must be non-empty array');
  }
  for (const tid of taskIds) {
    if (!String(tid).match(/^\d{7,8}$/)) {
      throw new Error('Invalid task ID: ' + tid);
    }
  }
  if (!techId || typeof techId !== 'string') {
    throw new Error('Invalid techId');
  }
  if (!propertyId || typeof propertyId !== 'string') {
    throw new Error('Invalid propertyId');
  }

  const iat = nowMs();
  const exp = iat + TOKEN_TTL_MS;
  const jti = generateUuidV4();

  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const payload = canonicalJson({
    aud: AUDIENCE,
    exp: exp,
    formData: formData || {},
    iat: iat,
    iss: ISSUER,
    jti: jti,
    propertyId: propertyId,
    taskId: String(taskIds[0]),
    taskIds: taskIds.map(String),
    techId: techId
  });

  const headerB64 = base64UrlNoPadding(Utilities.newBlob(header).getBytes());
  const payloadB64 = base64UrlNoPadding(Utilities.newBlob(payload).getBytes());
  const signingInput = headerB64 + '.' + payloadB64;
  const sigBytes = Utilities.computeHmacSha256Signature(signingInput, getSigningSecret());
  const sigB64 = base64UrlNoPadding(sigBytes);

  return headerB64 + '.' + payloadB64 + '.' + sigB64;
}

/**
 * Builds the complete form link: signed token + non-sensitive URL params only.
 * Sensitive fields (accessInfo, importantNotes, address) are NOT placed in URL
 * parameters — HMAC provides integrity, not confidentiality.
 */
function buildFormLink(token, taskId, propertyName, unit, techName, taskTitle, trade) {
  const params = new URLSearchParams();
  params.set('token', token);
  if (taskId) params.set('taskIds', taskId);
  if (taskTitle) params.set('titles', taskTitle);
  if (trade) params.set('trades', trade);
  if (propertyName) params.set('property', propertyName);
  if (unit) params.set('unit', unit);
  if (techName) params.set('tech', techName);
  return FORM_BASE_URL + '?' + params.toString();
}

/**
 * Posts task-scoped sensitive data (address, importantNotes, accessInfo) to the
 * Express server for authenticated, task-scoped retrieval by the technician frontend.
 * Never stored in signed tokens or URL query parameters.
 * Requires WEBHOOK_API_KEY to be set on the Express server and x-api-key header.
 * Throws on failure so caller can prevent link generation.
 */
function postTaskData(taskId, address, importantNotes, accessInfo) {
  const url = SERVER_URL.replace(/\/$/, '') + '/api/task-data';
  const payload = {
    taskId: String(taskId),
    address: address || '',
    importantNotes: importantNotes || '',
    accessInfo: accessInfo || ''
  };
  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    headers: { 'x-api-key': getWebhookApiKey() },
    muteHttpExceptions: true
  };
  const response = UrlFetchApp.fetch(url, options);
  const code = response.getResponseCode();
  if (code >= 200 && code < 300) {
    console.log('Task data stored for task ' + taskId);
  } else {
    const errorMsg = 'postTaskData returned HTTP ' + code + ' for task ' + taskId + ': ' + response.getContentText();
    console.error(errorMsg);
    throw new Error(errorMsg);
  }
}

function getWebhookApiKey() {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('WEBHOOK_API_KEY');
  if (!key || key.trim().length === 0) {
    throw new Error('WEBHOOK_API_KEY not configured in Script Properties');
  }
  return key.trim();
}

/**
 * Generates complete form links for all rows in the spreadsheet
 * and populates column M ("link").
 * Preserves original row numbers: links are written to the same row as their task data.
 * Rows without task IDs are skipped and remain untouched.
 * If task data submission fails, the link is not generated for that task.
 * Failures are tracked per-row so one failure does not terminate the entire loop.
 */
function generateAllLinks() {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName('Sheet1');
  const data = sheet.getDataRange().getValues();
  const linksToWrite = []; // Array of {row, link}
  const failures = [];     // Array of {row, taskId, reason}
  const defaultTechId = '3572565'; // Fallback if spreadsheet column missing
  const defaultPropertyId = '568713'; // Fallback if spreadsheet column missing
  let generatedCount = 0;
  let skippedCount = 0;

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const sheetRowNum = i + 1; // 1-indexed sheet row (header is row 1)
    
    if (!row[6]) {
      skippedCount++;
      continue; // skip rows without TaskID (col G)
    }

    const taskId = row[6];
    const propertyName = row[0] || '';
    const unit = row[1] || '';
    const techName = row[2] || '';
    const address = row[3] || '';
    const taskTitle = row[4] || '';
    const trade = row[5] || '';
    const importantNotes = row[8] || '';
    const accessInfo = row[9] || '';
    // Read techId and propertyId from spreadsheet columns K and L (0-indexed 10, 11)
    // Fall back to defaults for backward compatibility with existing sheets
    const techId = row[10] || defaultTechId;
    const propertyId = row[11] || defaultPropertyId;

    try {
      // Post sensitive fields server-side so the technician can retrieve them
      // via authenticated GET /api/task-data. Never in the token or URL.
      // If this fails, we do not generate a link for this task.
      postTaskData(taskId, address, importantNotes, accessInfo);

      const formData = {
        unitNumber: unit,
        propertyName: propertyName,
        techName: techName,
        taskTitles: taskTitle ? [taskTitle] : [],
        taskTrades: trade ? [trade] : []
      };

      const token = generateSignedToken([taskId], techId, propertyId, formData);
      const link = buildFormLink(token, taskId, propertyName, unit, techName, taskTitle, trade);
      
      // Store with original sheet row number for correct placement
      linksToWrite.push({ row: sheetRowNum, link: link });
      generatedCount++;

    } catch (error) {
      failures.push({
        row: sheetRowNum,
        taskId: String(taskId),
        reason: String(error.message || error)
      });

      console.error('Task failed at row ' + sheetRowNum + ': ' + error);
      continue;
    }
  }

  // Batch write all links to column M in a single operation
  if (linksToWrite.length > 0) {
    const range = sheet.getRange(2, 13, linksToWrite.length, 1); // column M, starting at row 2
    const values = linksToWrite.map(item => [item.link]);
    range.setValues(values);
  }

  if (generatedCount > 0) {
    let msg = 'Generated ' + generatedCount + ' links in column M. Skipped ' + skippedCount + ' rows without task IDs.';
    if (failures.length > 0) {
      msg += ' Failures: ' + failures.length;
      failures.forEach(function(f) {
        msg += ' | Row ' + f.row + ' (Task ' + f.taskId + '): ' + f.reason;
      });
    }
    SpreadsheetApp.getUi().alert(msg);
  } else {
    SpreadsheetApp.getUi().alert('No links generated. ' + skippedCount + ' rows without task IDs.' + (failures.length ? ' Failures: ' + failures.length : ''));
  }
}

/**
 * Menu item to run link generation from the Sheets UI.
 */
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('Maintenance Form')
      .addItem('Generate Form Links', 'generateAllLinks')
      .addToUi();
}

/**
 * Single-purpose web app endpoint: returns a signed link for a given task.
 * DoGet is used so the form can fetch a link via URL if needed.
 * Locked down to prevent anonymous link minting.
 */
function doGet(e) {
  // Require a secret parameter to prevent anonymous access
  const secret = e.parameter.secret;
  const props = PropertiesService.getScriptProperties();
  const expectedSecret = props.getProperty('DOGET_SECRET');
  if (!expectedSecret || secret !== expectedSecret) {
    return ContentService.createTextOutput('Unauthorized')
        .setMimeType(ContentService.MimeType.TEXT);
  }

  const taskId = e.parameter.taskId;
  const techId = e.parameter.techId || '3572565';
  const propertyId = e.parameter.propertyId || '568713';
  const unit = e.parameter.unit || '';
  const propertyName = e.parameter.propertyName || '';
  const techName = e.parameter.techName || '';
  const taskTitle = e.parameter.taskTitle || '';
  const trade = e.parameter.trade || '';

  const formData = {
    unitNumber: unit,
    propertyName: propertyName,
    techName: techName,
    taskTitles: taskTitle ? [taskTitle] : [],
    taskTrades: trade ? [trade] : []
  };

  const token = generateSignedToken([taskId], techId, propertyId, formData);
  const link = buildFormLink(token, taskId, propertyName, unit, techName, taskTitle, trade);

  return ContentService.createTextOutput(link)
      .setMimeType(ContentService.MimeType.TEXT);
}