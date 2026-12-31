import hashlib, hmac, base64, json, time, urllib.parse, urllib.request, http.cookiejar

SIGNING_SECRET = '96fef1f83323df0d88e91ae1f2d2a7f060a9d447a68f846f85fdc4814c2c9888'

def generate_signed_token(task_id, tech_id, property_id, form_data):
    header = base64.urlsafe_b64encode(
        json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode()
    ).rstrip(b'=').decode()
    payload = {
        "aud": "maintenance-form",
        "exp": int(time.time() * 1000) + 86400000,
        "formData": form_data,
        "iat": int(time.time() * 1000),
        "iss": "hermes-maintenance-form",
        "jti": f"gas-{int(time.time()*1000)}",
        "propertyId": property_id,
        "taskId": task_id,
        "techId": tech_id
    }
    payload_b64 = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(',', ':')).encode()
    ).rstrip(b'=').decode()
    sig = base64.urlsafe_b64encode(
        hmac.new(SIGNING_SECRET.encode(), f"{header}.{payload_b64}".encode(), hashlib.sha256).digest()
    ).rstrip(b'=').decode()
    return f"{header}.{payload_b64}.{sig}"

form_data = {
    "address": "1051 Lee Road, Orlando, FL 32810",
    "unitNumber": "101",
    "propertyName": "Lee Road Apartments",
    "techName": "John Smith",
    "taskTitles": ["HVAC AC Repair"],
    "taskTrades": ["HVAC"],
    "importantNotes": "",
    "accessInfo": ""
}
token = generate_signed_token("11234567", "3572565", "568713", form_data)
print("Token:", token[:50] + "...")

# Step 1: Exchange token for session cookie
cookie_jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookie_jar))

# Exchange session
req = urllib.request.Request(
    'https://maintenance-form.onrender.com/api/auth/session',
    data=json.dumps({"token": token}).encode(),
    headers={'Content-Type': 'application/json'},
    method='POST'
)
try:
    with opener.open(req) as resp:
        print("Session exchange:", resp.status, resp.read().decode()[:200])
except urllib.error.HTTPError as e:
    print("Session exchange failed:", e.code, e.read().decode()[:200])

# Print cookies
for c in cookie_jar:
    print(f"Cookie: {c.name}={c.value[:20]}...")

# Step 2: Call ensure-folder
req2 = urllib.request.Request(
    'https://maintenance-form.onrender.com/api/ensure-folder',
    data=json.dumps({
        "property": "Lee Road Apartments",
        "unit": "101",
        "date": "2026-12-27",
        "taskIds": ["11234567"]
    }).encode(),
    headers={'Content-Type': 'application/json'},
    method='POST'
)
try:
    with opener.open(req2) as resp:
        print("Ensure folder:", resp.status, resp.read().decode()[:200])
except urllib.error.HTTPError as e:
    print("Ensure folder failed:", e.code, e.read().decode()[:500])
