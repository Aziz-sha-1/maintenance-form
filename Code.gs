const SPREADSHEET_ID = '1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs';
const SIGNING_SECRET = '96fef1f83323df0d88e91ae1f2d2a7f060a9d447a68f846f85fdc4814c2c9888';
const FORM_BASE_URL = 'https://maintenance-form.onrender.com/';

/**
 * Generates a signed JWT-like token for the maintenance form.
 * Same algorithm as hermes_link_generator.js (Node.js).
 */
function generateSignedToken(taskId, techId, propertyId, formData) {
  const header = Utilities.base64EncodeWebSafe(
    Utilities.newBlob(Utilities.jsonStringify({alg: 'HS256', typ: 'JWT'}).getBytes())
  );
  const payload = {
    aud: 'maintenance-form',
    exp: Date.now() + 86400000,
    formData: formData,
    iat: Date.now(),
    iss: 'hermes-maintenance-form',
    jti: 'gas-' + Date.now(),
    propertyId: propertyId,
    taskId: taskId,
    techId: techId
  };
  const payloadB64 = Utilities.base64EncodeWebSafe(
    Utilities.newBlob(Utilities.jsonStringify(payload).getBytes())
  );
  const signingInput = header + '.' + payloadB64;
  const sigBytes = Utilities.computeHmacSha256Signature(signingInput, SIGNING_SECRET);
  const sigB64 = Utilities.base64EncodeWebSafe(Utilities.newBlob(sigBytes));
  return header + '.' + payloadB64 + '.' + sigB64;
}

/**
 * Builds the complete form link: signed token + URL params that populate CONFIG.
 * URL params (taskIds, titles, trades, property, unit, tech, address, etc.)
 * survive the token strip because only token/sig/exp are deleted from the URL.
 */
function buildFormLink(token, taskId, propertyName, unit, techName, address, taskTitle, trade, importantNotes, accessInfo) {
  const params = new URLSearchParams();
  params.set('token', token);
  if (taskId) params.set('taskIds', taskId);
  if (taskTitle) params.set('titles', taskTitle);
  if (trade) params.set('trades', trade);
  if (propertyName) params.set('property', propertyName);
  if (unit) params.set('unit', unit);
  if (techName) params.set('tech', techName);
  if (address) params.set('address', address);
  if (importantNotes) params.set('importantNotes', importantNotes);
  if (accessInfo) params.set('accessInfo', accessInfo);
  return FORM_BASE_URL + '?' + params.toString();
}

/**
 * Generates complete form links for all rows in the spreadsheet
 * and populates column M ("link").
 */
function generateAllLinks() {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName('Sheet1');
  const data = sheet.getDataRange().getValues();
  const links = [];
  const defaultTechId = '3572565';
  const defaultPropertyId = '568713';

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (!row[6]) continue; // skip rows without TaskID (col G)

    const taskId = row[6];
    const propertyName = row[0] || '';
    const unit = row[1] || '';
    const techName = row[2] || '';
    const address = row[3] || '';
    const taskTitle = row[4] || '';
    const trade = row[5] || '';
    const importantNotes = row[8] || '';
    const accessInfo = row[9] || '';

    const formData = {
      address: address,
      unitNumber: unit,
      propertyName: propertyName,
      techName: techName,
      taskTitles: taskTitle ? [taskTitle] : [],
      taskTrades: trade ? [trade] : [],
      importantNotes: importantNotes,
      accessInfo: accessInfo
    };

    const token = generateSignedToken(taskId, defaultTechId, defaultPropertyId, formData);
    const link = buildFormLink(token, taskId, propertyName, unit, techName, address, taskTitle, trade, importantNotes, accessInfo);
    links.push([link]);
  }

  if (links.length > 0) {
    const startRow = 2;
    const endRow = startRow + links.length - 1;
    sheet.getRange(startRow, 13, links.length, 1).setValues(links); // column M
    SpreadsheetApp.getUi().alert('Generated ' + links.length + ' links in column M.');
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
 */
function doGet(e) {
  const taskId = e.parameter.taskId;
  const techId = e.parameter.techId || '3572565';
  const propertyId = e.parameter.propertyId || '568713';
  const address = e.parameter.address || '';
  const unit = e.parameter.unit || '';
  const propertyName = e.parameter.propertyName || '';
  const techName = e.parameter.techName || '';
  const taskTitle = e.parameter.taskTitle || '';
  const trade = e.parameter.trade || '';

  const formData = {
    address: address,
    unitNumber: unit,
    propertyName: propertyName,
    techName: techName,
    taskTitles: taskTitle ? [taskTitle] : [],
    taskTrades: trade ? [trade] : [],
    importantNotes: e.parameter.importantNotes || '',
    accessInfo: e.parameter.accessInfo || ''
  };

  const token = generateSignedToken(taskId, techId, propertyId, formData);
  const link = buildFormLink(token, taskId, propertyName, unit, techName, address, taskTitle, trade, e.parameter.importantNotes || '', e.parameter.accessInfo || '');

  return ContentService.createTextOutput(link)
      .setMimeType(ContentService.MimeType.TEXT);
}
