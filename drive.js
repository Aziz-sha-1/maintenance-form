// Google Drive integration using googleapis (Node.js) — replaces upload_to_drive.py
// OAuth credentials are provided via Render environment variables:
//   GOOGLE_TOKEN_JSON       — base64-encoded google_token.json
//   GOOGLE_CLIENT_SECRET_JSON — base64-encoded google_client_secret.json
// These are decoded to $HERMES_HOME/google_token.json and google_client_secret.json
// at container start (see render.yaml startCommand).
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { google } = require('googleapis');

const HERMES_HOME = process.env.HERMES_HOME || '/opt/render/.hermes';
const TOKEN_PATH = path.join(HERMES_HOME, 'google_token.json');
const CLIENT_SECRET_PATH = path.join(HERMES_HOME, 'google_client_secret.json');

let drive = null;
let initError = null;

async function initDrive() {
  try {
    await fsp.mkdir(HERMES_HOME, { recursive: true });
    const clientSecretRaw = fs.readFileSync(CLIENT_SECRET_PATH, 'utf8');
    const tokenRaw = fs.readFileSync(TOKEN_PATH, 'utf8');
    const clientSecret = JSON.parse(clientSecretRaw);
    const token = JSON.parse(tokenRaw);

    const clientId = clientSecret.installed?.client_id || clientSecret.web?.client_id;
    const clientSecretValue = clientSecret.installed?.client_secret || clientSecret.web?.client_secret;
    const redirectUri = clientSecret.installed?.redirect_uris?.[0] || clientSecret.web?.redirect_uris?.[0] || 'urn:ietf:wg:oauth:2.0:oob';

    const oauth2Client = new google.auth.OAuth2(clientId, clientSecretValue, redirectUri);
    oauth2Client.setCredentials(token);

    drive = google.drive({ version: 'v3', auth: oauth2Client });
    console.log('Google Drive client initialized');
  } catch (e) {
    initError = e.message;
    console.error('Google Drive init failed:', e.message);
  }
}

function getDrive() {
  if (!drive) throw new Error(initError || 'Google Drive not initialized');
  return drive;
}

// ---- Folder helpers ----

async function findFolderByName(parentId, name) {
  const res = await getDrive().files.list({
    q: `mimeType='application/vnd.google-apps.folder' and name='${name}' and '${parentId}' in parents and trashed=false`,
    fields: 'files(id, name)',
    spaces: 'drive',
  });
  return res.data.files[0] || null;
}

async function createFolder(parentId, name) {
  const res = await getDrive().files.create({
    requestBody: {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: parentId ? [parentId] : undefined,
    },
    fields: 'id, name, webViewLink',
  });
  return res.data;
}

async function getRootFolderId() {
  // Use "My Drive" root
  const res = await getDrive().files.list({
    q: "mimeType='application/vnd.google-apps.folder' and name='Maintenance Forms' and 'root' in parents and trashed=false",
    fields: 'files(id)',
    spaces: 'drive',
  });
  if (res.data.files[0]) return res.data.files[0].id;
  const created = await createFolder(null, 'Maintenance Forms');
  return created.id;
}

// Sanitize a segment for use as a Drive folder name (already validated by caller)
function folderName(segment) {
  return segment.trim();
}

// ensureDriveFolder: creates {root}/Maintenance Forms/{property}/Unit {unit}/{date}/{taskId}-Trip{N}
// Returns { success, folderId, folderPath, webViewLink }
async function ensureDriveFolder(property, unit, date, taskIds) {
  try {
    const rootId = await getRootFolderId();
    let parentId = rootId;

    const propertyFolder = await findFolderByName(parentId, property);
    parentId = propertyFolder ? propertyFolder.id : (await createFolder(parentId, property)).id;

    const unitName = `Unit ${unit}`;
    const unitFolder = await findFolderByName(parentId, unitName);
    parentId = unitFolder ? unitFolder.id : (await createFolder(parentId, unitName)).id;

    const dateFolder = await findFolderByName(parentId, date);
    parentId = dateFolder ? dateFolder.id : (await createFolder(parentId, date)).id;

    const tripName = taskIds.length > 0 ? `${taskIds[0]}-Trip1` : 'Trip1';
    const tripFolder = await findFolderByName(parentId, tripName);
    let tripId = tripFolder ? tripFolder.id : null;
    let link = tripFolder ? tripFolder.webViewLink : null;
    if (!tripId) {
      const created = await createFolder(parentId, tripName);
      tripId = created.id;
      link = created.webViewLink;
    }

    const folderPath = `Maintenance Forms/${property}/Unit ${unit}/${date}/${tripName}`;
    return { success: true, folderId: tripId, folderPath, webViewLink: link };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ---- File operations ----

async function uploadFileToDrive(filePath, fileName, folderPath) {
  try {
    // folderPath is like "Maintenance Forms/Property/Unit 101/2026-12/11234567-Trip1"
    const folderId = await resolveFolderPath(folderPath);
    const fileSize = (await fsp.stat(filePath)).size;
    const res = await getDrive().files.create({
      requestBody: {
        name: fileName,
        parents: folderId ? [folderId] : undefined,
      },
      media: {
        mimeType: 'application/octet-stream',
        body: fs.createReadStream(filePath),
      },
      fields: 'id, name, webViewLink',
    });
    return { success: true, fileId: res.data.id, webViewLink: res.data.webViewLink };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function batchUploadToDrive(files, folderPath) {
  // files: [{ filePath, fileName, metadata }]
  const results = [];
  for (const file of files) {
    const result = await uploadFileToDrive(file.filePath, file.fileName, folderPath);
    results.push({
      ...result,
      fileId: result.success ? result.fileId : null,
      webViewLink: result.success ? result.webViewLink : null,
    });
  }
  const allSuccess = results.every(r => r.success);
  return { success: allSuccess, results };
}

async function deleteDriveFile(id) {
  try {
    await getDrive().files.delete({ fileId: id });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function downloadDriveMedia(id, outputPath) {
  try {
    const res = await getDrive().files.get({ fileId: id, alt: 'media' }, { responseType: 'stream' });
    await fsp.mkdir(path.dirname(outputPath), { recursive: true });
    const dest = fs.createWriteStream(outputPath);
    res.data.pipe(dest);
    await new Promise((resolve, reject) => {
      dest.on('finish', resolve);
      dest.on('error', reject);
    });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ---- Shared state ----

async function findStateFile(folderPath) {
  const folderId = await resolveFolderPath(folderPath);
  if (!folderId) return null;
  const res = await getDrive().files.list({
    q: `name='shared-state.json' and '${folderId}' in parents and trashed=false`,
    fields: 'files(id, name, modifiedTime)',
    spaces: 'drive',
  });
  return res.data.files[0] || null;
}

async function resolveFolderPath(folderPath) {
  // folderPath like "Maintenance Forms/Property/Unit 101/2026-12/11234567-Trip1"
  const segs = folderPath.split('/').filter(Boolean);
  if (!segs.length) return null;
  // Skip "Maintenance Forms" — handled by getRootFolderId
  let parentId = await getRootFolderId();
  for (const seg of segs) {
    if (seg === 'Maintenance Forms') continue;
    const found = await findFolderByName(parentId, seg);
    if (!found) return null;
    parentId = found.id;
  }
  return parentId;
}

async function readSharedState(folderPath) {
  try {
    const file = await findStateFile(folderPath);
    if (!file) return { success: false, error: 'shared state not found', notFound: true };
    const res = await getDrive().files.get({ fileId: file.id, alt: 'media' });
    const state = JSON.parse(res.data.toString('utf8'));
    return { success: true, state, fileId: file.id, modifiedTime: file.modifiedTime };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function writeSharedState(folderPath, state, expectedModifiedTime) {
  try {
    const folderId = await resolveFolderPath(folderPath);
    if (!folderId) return { success: false, error: 'folder not found' };

    const existing = await findStateFile(folderPath);
    if (existing && expectedModifiedTime && existing.modifiedTime !== expectedModifiedTime) {
      return { conflict: true, error: 'shared state was modified by another client' };
    }

    const content = Buffer.from(JSON.stringify(state, null, 2), 'utf8');
    if (existing) {
      await getDrive().files.update({
        fileId: existing.id,
        media: { mimeType: 'application/json', body: content },
      });
    } else {
      await getDrive().files.create({
        requestBody: { name: 'shared-state.json', parents: [folderId] },
        media: { mimeType: 'application/json', body: content },
        fields: 'id',
      });
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

module.exports = {
  initDrive,
  getDrive,
  ensureDriveFolder,
  uploadFileToDrive,
  batchUploadToDrive,
  deleteDriveFile,
  downloadDriveMedia,
  readSharedState,
  writeSharedState,
};
