import hashlib, hmac, base64, json, time, urllib.parse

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

params = []
params.append(f'token={urllib.parse.quote(token, safe="")}')
params.append('taskIds=11234567')
params.append('titles=HVAC+AC+Repair')
params.append('trades=HVAC')
params.append('property=Lee+Road+Apartments')
params.append('unit=101')
params.append('tech=John+Smith')
params.append('address=1051+Lee+Road%2C+Orlando%2C+FL+32810')

link = 'https://maintenance-form.onrender.com/?' + '&'.join(params)

with open('C:/Users/user/Desktop/immediate_link_hex.txt', 'w') as f:
    f.write(link.encode().hex())

print("Fresh link generated at", time.strftime('%H:%M:%S'))
print("Link length:", len(link))
