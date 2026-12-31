import hashlib, hmac, base64, json, time, urllib.request, urllib.parse

SIGNING_SECRET = '96fef1f83323df0d88e91ae1f2d2a7f060a9d447a68f846f85fdc4814c2c9888'
BASE_URL = 'http://localhost:3002/'

def generate_signed_token(task_id, tech_id, property_id, form_data):
    header = base64.urlsafe_b64encode(
        json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode()
    ).rstrip(b'=').decode()
    
    payload = {
        "aud": "maintenance-form",
        "exp": int(time.time() * 1000) + 86400000 * 7,
        "formData": form_data,
        "iat": int(time.time() * 1000),
        "iss": "hermes-maintenance-form",
        "jti": f"gas-test-{int(time.time()*1000)}",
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

task_id = "12999999"
tech_id = "3572565"
property_id = "568713"

form_data = {
    "propertyName": "Sumerset Apartments",
    "unitNumber": "101",
    "techName": "Test Technician",
    "taskTitles": ["Electrical — Living Room Power Loss"],
    "taskTrades": ["Electrical"]
}

token = generate_signed_token(task_id, tech_id, property_id, form_data)

params = urllib.parse.urlencode({
    'token': token,
    'taskIds': task_id,
    'titles': "Electrical — Living Room Power Loss",
    'trades': "Electrical",
    'property': "Sumerset Apartments",
    'unit': "101",
    'tech': "Test Technician"
})

url = f"{BASE_URL}?{params}"

with open('C:/Users/user/Desktop/test_link.txt', 'w') as f:
    f.write(url)

# Post sensitive task data locally using SIGNING_SECRET as x-api-key
task_data_payload = {
    "taskId": task_id,
    "address": address,
    "importantNotes": importantNotes,
    "accessInfo": accessInfo,
    "token": token
}

req = urllib.request.Request(
    f"{BASE_URL}api/task-data",
    data=json.dumps(task_data_payload).encode(),
    headers={
        'Content-Type': 'application/json',
        'x-api-key': SIGNING_SECRET
    },
    method='POST'
)

try:
    with urllib.request.urlopen(req) as resp:
        print("Task data post success:", resp.read().decode())
except Exception as e:
    print("Task data post error:", e.read().decode() if hasattr(e, 'read') else e)
