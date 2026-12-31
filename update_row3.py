import hashlib, hmac, base64, json, time, urllib.parse, subprocess, sys

SIGNING_SECRET = '96fef1f83323df0d88e91ae1f2d2a7f060a9d447a68f846f85fdc4814c2c9888'

header = base64.urlsafe_b64encode(
    json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode()
).rstrip(b'=').decode()
payload = {
    "aud": "maintenance-form",
    "exp": int(time.time() * 1000) + 86400000,
    "formData": {
        "address": "1051 Lee Road, Orlando, FL 32810",
        "unitNumber": "101",
        "propertyName": "Lee Road Apartments",
        "techName": "John Smith",
        "taskTitles": ["HVAC AC Repair"],
        "taskTrades": ["HVAC"],
        "importantNotes": "",
        "accessInfo": ""
    },
    "iat": int(time.time() * 1000),
    "iss": "hermes-maintenance-form",
    "jti": f"gas-{int(time.time()*1000)}",
    "propertyId": "568713",
    "taskId": "11234567",
    "techId": "3572565"
}
payload_b64 = base64.urlsafe_b64encode(
    json.dumps(payload, separators=(',', ':')).encode()
).rstrip(b'=').decode()
sig = base64.urlsafe_b64encode(
    hmac.new(SIGNING_SECRET.encode(), f"{header}.{payload_b64}".encode(), hashlib.sha256).digest()
).rstrip(b'=').decode()
token = f"{header}.{payload_b64}.{sig}"

params = [
    f"token={urllib.parse.quote(token, safe='')}",
    "taskIds=11234567",
    "titles=HVAC+AC+Repair",
    "trades=HVAC",
    "property=Lee+Road+Apartments",
    "unit=101",
    "tech=John+Smith",
    "address=1051+Lee+Road%2C+Orlando%2C+FL+32810"
]
link = "https://maintenance-form.onrender.com/?" + "&".join(params)

values = [[
    "Lee Road Apartments",
    "101",
    "John Smith",
    "1051 Lee Road, Orlando, FL 32810",
    "HVAC AC Repair",
    "HVAC",
    "11234567",
    "", "", "", "", "", "",
    link
]]

# Write values to temp file for CLI
with open("C:/Users/user/Desktop/row3_values.json", "w") as f:
    json.dump(values, f)

# Call google_api.py CLI to update the sheet
result = subprocess.run(
    ["python", "google_api.py", "sheets", "update",
     "1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs",
     "Sheet1!A3:M3",
     "--values", "@C:/Users/user/Desktop/row3_values.json"],
    capture_output=True, text=True, cwd="C:/Users/user/Desktop/MaintenanceForm_GSuite"
)
print("STDOUT:", result.stdout)
print("STDERR:", result.stderr)
print("RC:", result.returncode)
