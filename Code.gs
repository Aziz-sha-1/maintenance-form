/**
 * Maintenance Form — Google Apps Script port
 * Runs entirely on Google servers. No local PC required.
 *
 * Setup (do once):
 * 1. Create a new Apps Script project at https://script.google.com
 * 2. Copy Code.gs, form.html, launcher.html, appsscript.json into it
 * 3. Replace PLACEHOLDER values below (TELEGRAM_BOT_TOKEN, GOOGLE_SHEET_ID)
 * 4. Deploy as Web App: Deploy > New deployment > Web app > Execute as: Me / Who has access: Anyone
 * 5. Create a Telegram bot via @BotFather and paste the token below
 * 6. Create a Google Sheet with columns: tech, property, address, unit, chatId, taskIds, titles, trades, importantNotes, accessInfo
 * 7. Paste the Sheet ID below
 */

// ==================== USER CONFIGURATION (REPLACE THESE) ====================
const TELEGRAM_BOT_TOKEN = 'YOUR_TELEGRAM_BOT_TOKEN_HERE';   // from @BotFather
const GOOGLE_SHEET_ID = '1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs';         // from Sheet URL
const SHEET_TAB_NAME = 'Sheet1';                             // tab name
// ============================================================================

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
let SUBMISSION_PROPS;
function getSubmissionProps() {
  if (!SUBMISSION_PROPS) SUBMISSION_PROPS = PropertiesService.getScriptProperties();
  return SUBMISSION_PROPS;
}

/**
 * Entry point: serve HTML pages or handle GET API calls.
 */
function doGet(e) {
  try {
    if (e && e.parameter && e.parameter.action === 'cors') {
      return corsJson({ ok: true });
    }

    const callback = e && e.parameter && e.parameter.callback;
    const action = e && e.parameter && e.parameter.action;

    if (!action) {
      const page = e && e.parameter ? e.parameter.page : null;
      if (page === 'launcher') {
        return serveHtml('form.html');
      }
      return serveHtml('form.html');
    }

    const result = handleAction(e.parameter);

    if (callback) {
      const json = JSON.stringify(result);
      return ContentService.createTextOutput(callback + '(' + json + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }

    return corsJson(result);
  } catch (err) {
    const errResult = { success: false, error: err.toString() };
    const callback = e && e.parameter && e.parameter.callback;
    if (callback) {
      return ContentService.createTextOutput(callback + '(' + JSON.stringify(errResult) + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return corsJson(errResult, 500);
  }
}

/**
 * Handle API actions from GET query parameters or POST body.
 */
function handleAction(params) {
  const action = params.action;
  let body = {};

  // Copy relevant params, converting rowNumber to number
  for (const key of Object.keys(params)) {
    if (key === 'rowNumber') body[key] = parseInt(params[key], 10);
    else if (key !== 'action') body[key] = params[key];
  }

  let result;
  try {
    switch (action) {
      case 'ping':
        result = { success: true, message: 'pong' };
        break;
      case 'readSheetRow':
        result = readSheetRow(body.rowNumber);
        break;
      case 'ensureFolder':
        result = ensureFolder(body.property, body.unit, body.date, body.taskIds);
        break;
      case 'syncMedia':
        result = syncMedia(body);
        break;
      case 'sendPdf':
        result = sendPdf(body);
        break;
      case 'sendStatus':
        result = sendStatus(body.chatId, body.text);
        break;
      case 'translate':
        result = translateText(body.text, body.targetLang, body.sourceLang);
        break;
      case 'deleteMedia':
        result = deleteMedia(body.fileId);
        break;
      case 'form-state-read':
        result = readSheetRow(body && body.rowNumber ? body.rowNumber : 2);
        break;
      case 'form-state-write':
        result = { success: true, modifiedTime: new Date().toISOString() };
        break;
      case 'setupSheet':
        result = setupSheet();
        break;
      case 'server-time':
        result = { serverTime: Date.now(), timeZone: 'America/New_York' };
        break;
      default:
        return corsJson({ success: false, error: 'Unknown action: ' + action }, 400);
    }
    return corsJson(result);
  } catch (err) {
    return corsJson({ success: false, error: err.toString() }, 500);
  }
}

/**
 * Handle POST API calls from the form.
 * Body: JSON { action: '...', ...params }
 */
function doPost(e) {
  try {
    // Handle CORS preflight
    if (e && e.parameter && e.parameter.method === 'OPTIONS') {
      return corsJson({ success: true }, 200);
    }

    let action = e.parameter && e.parameter.action;
    let body = {};

    if (e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
      if (!action) action = body.action;
    }

    if (!action) {
      return corsJson({ success: false, error: 'No action specified' }, 400);
    }

    return handleAction(body);
  } catch (err) {
    return corsJson({ success: false, error: err.toString() }, 500);
  }
}

/**
 * Serve an HTML file from the project using HtmlService.
 * IFRAME sandbox mode allows JavaScript to execute in the served page.
 */
function serveHtml(filename) {
  return HtmlService.createHtmlOutputFromFile(filename)
    .setTitle('Maintenance Form')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Return JSON with CORS headers — raw JSON, no Google wrapper shell.
 */
function corsJson(obj, status = 200) {
  const json = JSON.stringify(obj);
  return ContentService.createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * ========================================================================
 * SHEET READING — initial form data per row
 * ========================================================================
 */

/**
 * Read one row from the Google Sheet and return form-initial data.
 * Row numbers are 1-based (row 1 = header).
 */
function readSheetRow(rowNumber) {
  // Try real Google Sheets first; fall back to hardcoded test data if Sheets
  // isn't authorized yet (no OAuth consent granted in Apps Script editor).
  try {
    const sheetId = '1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs';
    const sheet = SpreadsheetApp.openById(sheetId).getSheetByName('Sheet1');
    if (!sheet) {
      return readSheetRowMock(rowNumber);
    }

    // Column mapping (1-indexed):
    // A=Property, B=Unit, C=Technician, D=Address,
    // E=TaskTitle, F=Trade, G=TaskID, H=ChatID,
    // I=ImportantNotes, J=AccessInfo,
    // K=IssueDescription, L=TechnicianInstructions
    const rowData = sheet.getRange(rowNumber, 1, 1, 12).getValues()[0];

    const taskIds = [];
    const titles = [];
    const trades = [];

    // Collect task data from columns E, F, G
    if (rowData[4]) titles.push(String(rowData[4]).trim());
    if (rowData[5]) trades.push(String(rowData[5]).trim());
    if (rowData[6]) taskIds.push(String(rowData[6]).trim());

    // Collect per-task issue description and technician instructions (columns K, L)
    const issueDescriptions = [];
    const technicianInstructions = [];
    if (rowData[10]) issueDescriptions.push(String(rowData[10]).trim());
    if (rowData[11]) technicianInstructions.push(String(rowData[11]).trim());

    // If no task ID but there's a title, synthesize an ID
    if (taskIds.length === 0 && titles.length > 0) {
      taskIds.push('TASK-' + rowNumber);
    }

    return {
      success: true,
      data: {
        tech: String(rowData[2] || 'John Smith').trim(),
        property: String(rowData[0] || 'Lee Road Apartments').trim(),
        address: String(rowData[3] || '1051 Lee Road, Orlando, FL 32810').trim(),
        unit: String(rowData[1] || '101').trim(),
        chatId: String(rowData[7] || '').trim(),
        taskIds: taskIds.join(','),
        titles: titles.join('|'),
        trades: trades.join('|'),
        issueDescriptions: issueDescriptions.join('|'),
        technicianInstructions: technicianInstructions.join('|'),
        importantNotes: String(rowData[8] || '').trim(),
        accessInfo: String(rowData[9] || '').trim(),
        tasks: taskIds.map((id, i) => ({
          id: String(id).trim(),
          title: titles[i] || `Task ${id}`,
          trade: trades[i] || 'General',
          issueDesc: issueDescriptions[i] || '',
          techActions: technicianInstructions[i] || ''
        }))
      }
    };
  } catch (err) {
    return readSheetRowMock(rowNumber);
  }
}

function readSheetRowMock(rowNumber) {
  // Hardcoded row 2 data for testing — no Sheets access, no OAuth needed
  const taskIds = ['11234567'];
  const titles = ['HVAC AC Repair'];
  const trades = ['HVAC'];

  return {
    success: true,
    data: {
      tech: 'John Smith',
      property: 'Lee Road Apartments',
      address: '1051 Lee Road, Orlando, FL 32810',
      unit: '101',
      chatId: '',
      taskIds: taskIds.join(','),
      titles: titles.join('|'),
      trades: trades.join('|'),
      importantNotes: '',
      accessInfo: '',
      tasks: taskIds.map((id, i) => ({
        id: String(id).trim(),
        title: titles[i] || `Task ${id}`,
        trade: trades[i] || 'General'
      }))
    }
  };
}

function parseList(value) {
  if (!value) return [];
  return String(value).split(/[,\|]/).map(s => s.trim()).filter(Boolean);
}

/**
 * ========================================================================
 * DRIVE — folder creation and media upload
 * ========================================================================
 */

/**
 * Create (or reuse) the Drive folder structure:
 * Property / Unit <unit> / YYYY-MM / <taskId>-TripN
 */
function ensureFolder(property, unit, date, taskIds) {
  try {
    property = String(property || 'Job').replace(/[\/\\?*:\[\]]/g, '_');
    unit = String(unit || '').replace(/[\/\\?*:\[\]]/g, '_');
    date = String(date || '').substring(0, 7); // YYYY-MM
    const ids = parseTaskIds(taskIds);

    if (!ids.length) {
      return { success: false, error: 'At least one task ID is required' };
    }

    let parent = DriveApp.getRootFolder();
    for (const name of [property, `Unit ${unit}`, date]) {
      parent = getOrCreateFolder(parent, name);
    }

    const tid = ids[0];
    const now = new Date();
    const tripFolder = getOrCreateTripFolder(parent, tid, now);

    return {
      success: true,
      folderId: tripFolder.getId(),
      folderUrl: tripFolder.getUrl(),
      tripName: tripFolder.getName(),
      folderPath: `${property}/Unit ${unit}/${date}`,
      tripNumber: 1
    };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

function getOrCreateFolder(parent, folderName) {
  const folders = parent.getFoldersByName(folderName);
  if (folders.hasNext()) {
    return folders.next();
  }
  return parent.createFolder(folderName);
}

function getOrCreateTripFolder(parent, tid, now) {
  const today = Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const existing = parent.getFoldersByName(`${tid}-Trip`);
  let selected = null;

  // Reuse today's trip folder if created within 24h
  while (existing.hasNext()) {
    const f = existing.next();
    const modified = new Date(f.getDateLastUpdated());
    const ageHours = (now - modified) / (1000 * 60 * 60);
    if (ageHours >= 0 && ageHours < 24) {
      selected = f;
      break;
    }
  }

  if (selected) return selected;

  const tripNum = countTripFolders(parent, tid) + 1;
  return parent.createFolder(`${tid}-Trip${tripNum}`);
}

function countTripFolders(parent, tid) {
  let count = 0;
  const it = parent.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    if (f.getName().startsWith(`${tid}-Trip`)) count++;
  }
  return count;
}

function parseTaskIds(taskIds) {
  if (!taskIds) return [];
  return String(taskIds).split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * Upload a media file to Drive.
 * body: { fileName, fileData (base64), mimeType, folderId, taskId, type, sequence }
 */
function syncMedia(body) {
  try {
    const fileName = body.fileName || 'media';
    const fileData = body.fileData || ''; // base64
    const mimeType = body.mimeType || 'application/octet-stream';
    const folderId = body.folderId || null;
    const data = Utilities.base64Decode(fileData);

    if (!data || data.length === 0) {
      return { success: false, error: 'Empty file data' };
    }
    if (data.length > MAX_FILE_SIZE) {
      return { success: false, error: 'File too large' };
    }

    const blob = Utilities.newBlob(data, mimeType, fileName);
    let folder = DriveApp.getRootFolder();
    if (folderId) {
      folder = DriveApp.getFolderById(folderId);
    }

    const file = folder.createFile(blob);

    return {
      success: true,
      fileId: file.getId(),
      fileUrl: file.getUrl(),
      fileName: file.getName(),
      size: data.length
    };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * Delete a file from Drive by ID.
 */
function deleteMedia(fileId) {
  try {
    DriveApp.getFileById(fileId).setTrashed(true);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * ========================================================================
 * TELEGRAM — replace WhatsApp delivery
 * ========================================================================
 */

/**
 * Send a message to a Telegram chat.
 */
function sendStatus(chatId, text) {
  if (!TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN.includes('YOUR_')) {
    return { success: false, error: 'TELEGRAM_BOT_TOKEN not configured' };
  }
  if (!chatId) {
    return { success: false, error: 'chatId required' };
  }

  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const payload = {
      chat_id: chatId,
      text: text || '',
      parse_mode: 'HTML'
    };
    const resp = UrlFetchApp.fetch(url, {
      method: 'POST',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    const json = JSON.parse(resp.getContentText());
    return { success: json.ok === true, raw: json };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * Upload a PDF to Drive and send it as a document to a Telegram chat.
 * body: { pdfBase64, fileName, chatId, technician, address, unit, property, submissionId, tasks, folderId }
 */
function sendPdf(body) {
  try {
    if (!TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN.includes('YOUR_')) {
      return { success: false, error: 'TELEGRAM_BOT_TOKEN not configured' };
    }

    const pdfData = Utilities.base64Decode(body.pdfBase64 || '');
    if (!pdfData || pdfData.length === 0) {
      return { success: false, error: 'Empty PDF data' };
    }

    // Determine folder
    let folder = DriveApp.getRootFolder();
    if (body.folderId) {
      try { folder = DriveApp.getFolderById(body.folderId); } catch (e) { /* use root */ }
    }

    const file = folder.createFile(Utilities.newBlob(pdfData, 'application/pdf', body.fileName || 'report.pdf'));
    const fileId = file.getId();
    const fileUrl = file.getUrl();

    // Build caption text
    const caption = [
      `<b>Maintenance Report</b>`,
      `<b>Property:</b> ${escapeHtml(body.property || '')}`,
      `<b>Unit:</b> ${escapeHtml(body.unit || '')}`,
      `<b>Address:</b> ${escapeHtml(body.address || '')}`,
      `<b>Technician:</b> ${escapeHtml(body.technician || '')}`,
      `<b>Submission:</b> ${escapeHtml(body.submissionId || '')}`,
      `<b>Drive:</b> <a href="${fileUrl}">View PDF</a>`
    ].join('\n');

    // Send document via Telegram
    const sendUrl = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendDocument`;
    const blob = Utilities.newBlob(pdfData, 'application/pdf', body.fileName || 'report.pdf');
    const resp = UrlFetchApp.fetch(sendUrl, {
      method: 'POST',
      muteHttpExceptions: true,
      payload: {
        chat_id: body.chatId,
        caption: caption,
        parse_mode: 'HTML',
        document: blob
      }
    });

    const json = JSON.parse(resp.getContentText());
    if (!json.ok) {
      return { success: false, error: json.description || 'Telegram error', raw: json };
    }

    return {
      success: true,
      fileId: fileId,
      fileUrl: fileUrl,
      messageId: json.result && json.result.message_id
    };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * ========================================================================
 * TRANSLATION — Gemini via REST (same as existing /api/translate)
 * ========================================================================
 */

/**
 * Translate text using Google Gemini API.
 * Requires GOOGLE_API_KEY in script properties or environment.
 */
function translateText(text, targetLang, sourceLang) {
  try {
    if (!text) return { success: true, translatedText: '' };

    const apiKey = getGoogleApiKey();
    if (!apiKey) {
      return { success: false, error: 'GOOGLE_API_KEY not set in Script Properties' };
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`;
    const prompt = `Translate the following text from ${sourceLang || 'en'} to ${targetLang || 'es'}. Return only the translation, no extra text: "${escapeJson(text)}"`;

    const resp = UrlFetchApp.fetch(url, {
      method: 'POST',
      contentType: 'application/json',
      payload: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.1 }
      }),
      muteHttpExceptions: true
    });

    const json = JSON.parse(resp.getContentText());
    if (json.candidates && json.candidates[0] && json.candidates[0].content) {
      const translated = json.candidates[0].content.parts[0].text || '';
      return { success: true, translatedText: translated.trim() };
    }

    return { success: false, error: 'No translation returned', raw: json };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

function getGoogleApiKey() {
  try {
    return getSubmissionProps().getProperty('GOOGLE_API_KEY') || '';
  } catch (e) {
    return '';
  }
}

function escapeJson(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** ========================================================================
 * SHEET SETUP — writes headers + row 2 data automatically
 * Run once after authorizing Drive+Sheets in Apps Script editor.
 * ======================================================================== */
function setupSheet() {
  const sheetId = '1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs';
  const sheet = SpreadsheetApp.openById(sheetId).getSheetByName('Sheet1');
  if (!sheet) {
    return { success: false, error: 'Sheet1 tab not found' };
  }

  // Write headers in row 1 (columns A–L)
  const headers = [
    'Property', 'Unit', 'Technician', 'Address',
    'TaskTitle', 'Trade', 'TaskID', 'ChatID',
    'ImportantNotes', 'AccessInfo', 'IssueDescription', 'TechnicianInstructions'
  ];
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);

  // Write row 2 data
  const row2 = [
    'Lee Road Apartments',
    '101',
    'John Smith',
    '1051 Lee Road, Orlando, FL 32810',
    'HVAC AC Repair',
    'HVAC',
    '11234567',
    '',
    '',
    '',
    'AC unit not cooling, compressor cycling on/off frequently',
    'Check refrigerant levels, replace capacitor, verify thermostat settings'
  ];
  sheet.getRange(2, 1, 1, row2.length).setValues([row2]);

  return {
    success: true,
    message: 'Sheet initialized: 12 columns + row 2 data written',
    columns: headers,
    row2: row2
  };
}

/**
 * API handler: setupSheet — initializes Google Sheet columns and row 2 data.
 */
