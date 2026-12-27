import hashlib, hmac, base64, json, time, urllib.parse
from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request
from googleapiclient.discovery import build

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

# Save link for record
with open("C:/Users/user/Desktop/link_row3.txt", "w") as f:
    f.write(link)

# Update Google Sheet row 3
TOKEN_PATH = r"C:\Users\user\AppData\Local\hermes\google_token.json"
creds = Credentials.from_authorized_user_file(TOKEN_PATH, [
    "https://www.googleapis.com/auth/spreadsheets"
])
if creds.expired and creds.refresh_token:
    creds.refresh(Request())

service = build("sheets", "v4", credentials=creds)
sheet_id = "1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs"

values = [[
    "Lee Road Apartments",
    "101",
    "John Smith",
    "1051 Lee Road, Orlando, FL 32810",
    "HVAC AC Repair",
    "HVAC",
    "11234567",
    "", "", "", "", "",
    link
]]

result = service.spreadsheets().values().update(
    spreadsheetId=sheet_id,
    range="Sheet1!A3:M3",
    valueInputOption="USER_ENTERED",
    body={"values": values}
).execute()
print("OK rows=" + str(result.get("updatedRows")) + " cells=" + str(result.get("updatedCells")))
