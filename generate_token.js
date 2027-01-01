const SPREADSHEET_ID = '1TjSEjAJ-2vlSjcLOhp1eKj5sBuRJ-yu2S6vs4Eut7Rs';
const FORM_BASE_URL = 'https://maintenance-form.onrender.com/';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const ISSUER = 'hermes-maintenance-form';
const AUDIENCE = 'maintenance-form';

function base64UrlNoPadding(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/g, '');
}

function canonicalJson(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    for (var i = 0; i < value.length; i++) {
      var item = value[i];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol' || typeof item === 'bigint') {
        throw new TypeError('Unsupported value in canonical JSON');
      }
    }
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  if (typeof value === 'object') {
    var proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('Only plain objects are supported');
    }
    var keys = Object.keys(value).sort();
    return '{' + keys.map(function(key) {
      return JSON.stringify(key) + ':' + canonicalJson(value[key]);
    }).join(',') + '}';
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!isFinite(value)) throw new TypeError('Non-finite number in canonical JSON');
    return JSON.stringify(value);
  }
  throw new TypeError('Unsupported type in canonical JSON');
}

function getSigningSecret() {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('SIGNING_SECRET');
  if (!secret || secret.trim().length === 0) throw new Error('SIGNING_SECRET not configured');
  return secret.trim();
}

function signToken(headerB64, payloadB64) {
  const signingInput = headerB64 + '.' + payloadB64;
  const key = Utilities.base64Decode(getSigningSecret());
  const sig = Utilities.computeHmacSha256Signature(signingInput, key);
  return base64UrlNoPadding(sig);
}

function generateSignedToken(claims) {
  const header = canonicalJson({ alg: 'HS256', typ: 'JWT' });
  const nowMs = Date.now();
  const payload = canonicalJson({
    aud: AUDIENCE,
    exp: claims.exp || nowMs + TOKEN_TTL_MS,
    formData: claims.formData || {},
    iat: claims.iat || nowMs,
    iss: ISSUER,
    jti: claims.jti || Utilities.getUuid(),
    propertyId: claims.propertyId,
    taskId: claims.taskId,
    techId: claims.techId
  });
  const headerB64 = base64UrlNoPadding(Utilities.base64Encode(header));
  const payloadB64 = base64UrlNoPadding(Utilities.base64Encode(payload));
  const signature = signToken(headerB64, payloadB64);
  return headerB64 + '.' + payloadB64 + '.' + signature;
}

function testGenerateToken() {
  const task_ids = ["12888888", "12888889"];
  const form_data = {
    "propertyName": "Grand Palm Apartments",
    "unitNumber": "204",
    "techName": "Jane Smith",
    "taskIds": task_ids,
    "trade": "Plumbing",
    "tripNumber": 1,
    "issueDescriptions": {
      "12888888": "Kitchen sink leaking under cabinet - water pooling on floor",
      "12888889": "Bathroom toilet running continuously - flapper valve needs replacement"
    },
    "technicianInstructions": {
      "12888888": "Check supply lines and P-trap. Replace corroded fittings. Test for leaks after repair.",
      "12888889": "Remove tank lid, inspect flapper and chain. Replace flapper if worn. Adjust chain length. Verify proper flush."
    }
  };
  
  const token = generateSignedToken({
    taskId: task_ids[0],
    techId: "tech_jane_smith",
    propertyId: "grand_palm_apt_204",
    formData: form_data
  });
  
  const params = {
    token: token,
    taskIds: task_ids.join(','),
    titles: "Plumbing — Kitchen Sink Leaking|Plumbing — Bathroom Toilet Running",
    trades: "Plumbing|Plumbing",
    property: "Grand Palm Apartments",
    unit: "204",
    tech: "Jane Smith"
  };
  
  const url = FORM_BASE_URL + "?" + Object.entries(params).map(([k,v]) => k + "=" + encodeURIComponent(v)).join("&");
  Logger.log("TOKEN: " + token);
  Logger.log("URL: " + url);
  return { token: token, url: url };
}
