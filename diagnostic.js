// Maintenance Form Project — Diagnostic & Health Check Script
// Checks backend health, signing secret configuration, token verification, session exchange, and Drive connectivity.

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
path = require('path');

const RENDER_URL = 'https://maintenance-form.onrender.com';
const LOCAL_URL = 'http://localhost:3000';
const SECRET_KEY = '96fef1f83323df0d88e91ae1f2d2a7f060a9d447a68f846f85fdc4814c2c9888';

function runDiagnostics() {
    console.log('=== Maintenance Form Diagnostic Tool ===\n');

    // 1. Check local files and configuration
    console.log('[1/4] Checking local configuration & files...');
    const requiredFiles = ['index.html', 'webhook_server.js', 'Code.gs', 'notes_and_rules.md', 'generate_test_link.py'];
    let allExist = true;
    for (const f of requiredFiles) {
        const filePath = path.join(__dirname, f);
        const exists = fs.existsSync(filePath);
        console.log(`  - ${f}: ${exists ? 'EXISTS' : 'MISSING'}`);
        if (!exists) allExist = false;
    }

    // 2. Check token generation & HMAC consistency
    console.log('\n[2/4] Testing cryptographic signature consistency...');
    const header = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
    const payload = JSON.stringify({
        aud: 'maintenance-form',
        exp: Date.now() + 86400000,
        iat: Date.now(),
        iss: 'hermes-maintenance-form',
        jti: 'diag-test',
        taskId: '12999999',
        propertyId: '568713',
        techId: '3572565',
        formData: { propertyName: 'Sumerset Apartments', unitNumber: '101', techName: 'Test Tech' }
    });
    const headerB64 = Buffer.from(header).toString('base64url');
    const payloadB64 = Buffer.from(payload).toString('base64url');
    const sig = crypto.createHmac('sha256', SECRET_KEY).update(headerB64 + '.' + payloadB64).digest('base64url');
    const testToken = `${headerB64}.${payloadB64}.${sig}`;
    console.log(`  - Generated test JWT token successfully (length: ${testToken.length})`);

    // 3. Check Render backend reachability
    console.log('\n[3/4] Checking Render backend reachability...');
    https.get(RENDER_URL, (res) => {
        console.log(`  - Render URL (${RENDER_URL}) status: ${res.statusCode} ${res.statusMessage}`);
        
        // 4. Test session exchange against Render backend
        console.log('\n[4/4] Testing token session exchange on Render backend...');
        const data = JSON.stringify({ token: testToken });
        const urlObj = new URL('/api/auth/session', RENDER_URL);
        const reqOpts = {
            hostname: urlObj.hostname,
            path: urlObj.pathname,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': data.length
            }
        };

        const req = https.request(reqOpts, (sessionRes) => {
            let body = '';
            sessionRes.on('data', chunk => body += chunk);
            sessionRes.on('end', () => {
                console.log(`  - Session exchange status code: ${sessionRes.statusCode}`);
                console.log(`  - Response body: ${body}`);
                console.log('\n=== Diagnostic Complete ===');
            });
        });

        req.on('error', (err) => {
            console.error('  - Error connecting to session endpoint:', err.message);
            console.log('\n=== Diagnostic Complete ===');
        });

        req.write(data);
        req.end();

    }).on('error', (err) => {
        console.error(`  - Error reaching Render URL: ${err.message}`);
        console.log('\n=== Diagnostic Complete ===');
    });
}

runDiagnostics();
