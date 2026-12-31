import hashlib, hmac, base64, json, time, urllib.request

SIGNING_SECRET = '96fef1f83323df0d88e91ae1f2d2a7f060a9d447a68f846f85fdc4814c2c9888'
BASE_URL = 'https://maintenance-form.onrender.com/'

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

propertyName = "Sumerset Apartments"
unitNumber = "101"
techName = "Test Technician"
taskTitle = "Electrical — Living Room Power Loss"
trade = "Electrical"

address = "1051 Lee Road, Orlando, FL 32810 unit 101"
importantNotes = "Gate code #1234. Dog is friendly, keep door closed."
accessInfo = "Key in lockbox #5821 on side door. Use side entrance."

form_data = {
    "propertyName": propertyName,
    "unitNumber": unitNumber,
    "techName": techName,
    "taskTitles": [taskTitle],
    "taskTrades": [trade]
}

token = generate_signed_token(task_id, tech_id, property_id, form_data)

params = urllib.parse.urlencode({
    'token': token,
    'taskIds': task_id,
    'titles': taskTitle,
    'trades': trade,
    'property': propertyName,
    'unit': unitNumber,
    'tech': techName
})

local_link = f"{BASE_URL}?{params}"

# Post sensitive task data locally using SIGNING_SECRET as x-api-key
task_data_payload = {
    "taskId": task_id,
    "address": address,
    "importantNotes": importantNotes,
    "accessInfo": accessInfo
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
        print("Local API Post status:", resp.read().decode())
except Exception as e:
    print("Local API Post error:", e)

with open('C:/Users/user/Desktop/test_link.txt', 'w') as f:
    f.write(token + '\n' + local_link)

print("Local test link generated:", local_link)
