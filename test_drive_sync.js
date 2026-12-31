
const drive = require('./drive.js');
async function test() {
  await drive.initDrive();
  const folderRes = await drive.ensureDriveFolder('Lee Road Apartments', '101', '2026-12-28', ['11234567']);
  console.log('Folder res:', folderRes);
  
  const stateRes = await drive.writeSharedState(folderRes, {
    taskId: '11234567',
    status: 'In Progress',
    notes: 'Testing Google Drive state sync',
    timestamp: Date.now()
  });
  console.log('Write state result:', stateRes);
  
  const readRes = await drive.readSharedState(folderRes);
  console.log('Read state result:', readRes);
}
test();
