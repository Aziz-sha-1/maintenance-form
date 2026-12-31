// Test the ensure-folder endpoint to see the actual 403 error body
fetch('/api/ensure-folder', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'include',
  body: JSON.stringify({ property: 'Lee Road Apartments', unit: '101', date: '2026-12-27', taskIds: ['11234567'] })
})
.then(r => r.text().then(t => ({ status: r.status, body: t })))
.then(r => {
  console.log('DIRECT CALL RESULT:', JSON.stringify(r));
  document.body.innerHTML += '<pre>' + JSON.stringify(r, null, 2) + '</pre>';
})
.catch(e => {
  console.log('DIRECT CALL ERROR:', e.message);
  document.body.innerHTML += '<pre>ERROR: ' + e.message + '</pre>';
});
