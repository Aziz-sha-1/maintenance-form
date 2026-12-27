import hashlib, hmac, base64, json, time, urllib.request

SIGNING_SECRET = '96fef1f83323df0d88e91ae1f2d2a7f060a9d447a68f846f85fdc4814c2c9888'
SHEET_ID = '1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs'

with open(r'C:\Users\user\AppData\Local\hermes\google_token.json') as f:
    token_data = json.load(f)
ACCESS_TOKEN = token_data['token']

def api_request(method, url, body=None):
    req = urllib.request.Request(url, method=method)
    req.add_header('Authorization', f'Bearer {ACCESS_TOKEN}')
    req.add_header('Content-Type', 'application/json')
    if body:
        req.data = json.dumps(body).encode()
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        print(f"HTTP {e.code}: {e.read().decode()}")
        return None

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

def build_form_link(token, task_id, property_name, unit, tech_name, address, task_title, trade, important_notes, access_info):
    params = []
    params.append(f'token={urllib.parse.quote(token, safe="")}')
    if task_id: params.append(f'taskIds={urllib.parse.quote(task_id)}')
    if task_title: params.append(f'titles={urllib.parse.quote(task_title)}')
    if trade: params.append(f'trades={urllib.parse.quote(trade)}')
    if property_name: params.append(f'property={urllib.parse.quote(property_name)}')
    if unit: params.append(f'unit={urllib.parse.quote(unit)}')
    if tech_name: params.append(f'tech={urllib.parse.quote(tech_name)}')
    if address: params.append(f'address={urllib.parse.quote(address)}')
    if important_notes: params.append(f'importantNotes={urllib.parse.quote(important_notes)}')
    if access_info: params.append(f'accessInfo={urllib.parse.quote(access_info)}')
    return 'https://maintenance-form.onrender.com/?' + '&'.join(params)

import urllib.parse

# Read sheet
result = api_request('GET', f'https://sheets.googleapis.com/v4/spreadsheets/{SHEET_ID}/values/Sheet1!A1:L100')
if not result:
    print("Failed to read sheet")
    exit(1)

rows = result.get('values', [])
print(f"Read {len(rows)} rows")

DEFAULT_TECH_ID = '3572565'
DEFAULT_PROPERTY_ID = '568713'

links = []
for i, row in enumerate(rows[1:], start=2):
    if len(row) < 7 or not row[6]:
        continue
    task_id = row[6]
    property_name = row[0] if len(row) > 0 else ''
    unit = row[1] if len(row) > 1 else ''
    tech_name = row[2] if len(row) > 2 else ''
    address = row[3] if len(row) > 3 else ''
    task_title = row[4] if len(row) > 4 else ''
    trade = row[5] if len(row) > 5 else ''
    important_notes = row[8] if len(row) > 8 else ''
    access_info = row[9] if len(row) > 9 else ''
    
    form_data = {
        "address": address,
        "unitNumber": unit,
        "propertyName": property_name,
        "techName": tech_name,
        "taskTitles": [task_title] if task_title else [],
        "taskTrades": [trade] if trade else [],
        "importantNotes": important_notes,
        "accessInfo": access_info
    }
    
    token = generate_signed_token(task_id, DEFAULT_TECH_ID, DEFAULT_PROPERTY_ID, form_data)
    link = build_form_link(token, task_id, property_name, unit, tech_name, address, task_title, trade, important_notes, access_info)
    links.append([link])
    print(f"Row {i}: Task {task_id} -> link generated")

# Write links to column M
if links:
    end_row = 1 + len(links)
    print(f"\nWriting {len(links)} links to Sheet1!M2:M{end_row}...")
    result = api_request('PUT', f'https://sheets.googleapis.com/v4/spreadsheets/{SHEET_ID}/values/Sheet1!M2:M{end_row}?valueInputOption=RAW', {"values": links})
    if result:
        print(f"Successfully wrote {result.get('updatedCells', 0)} cells")
    else:
        print("Failed to write links")
else:
    print("No data rows to process")
