import crypto from 'node:crypto';

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'netchat-897a7';
const CF_RELAY_FALLBACK = process.env.NETCHAT_CF_FCM_RELAY_URL || 'https://netchat-fcm-relay.netchat-media-api.workers.dev';
const JWK_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Max-Age': '86400',
};

let jwkCache = { keys: {}, expiresAt: 0 };
let oauthCache = { token: null, expiresAt: 0 };

function setCors(res) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    res.setHeader(k, v);
  }
}

function getServiceAccountConfig() {
  const jsonEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (jsonEnv) {
    try {
      const parsed = JSON.parse(jsonEnv);
      if (parsed.client_email && parsed.private_key) {
        return {
          projectId: parsed.project_id || PROJECT_ID,
          clientEmail: parsed.client_email,
          privateKey: String(parsed.private_key).replace(/\\n/g, '\n'),
        };
      }
    } catch {
      // Ignore malformed JSON env and check split env vars
    }
  }
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY
    ? String(process.env.FIREBASE_PRIVATE_KEY).replace(/\\n/g, '\n')
    : '';
  if (clientEmail && privateKey) {
    return { projectId: PROJECT_ID, clientEmail, privateKey };
  }
  return null;
}

function base64UrlDecode(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function getGoogleJwks() {
  if (Date.now() < jwkCache.expiresAt && Object.keys(jwkCache.keys).length > 0) {
    return jwkCache.keys;
  }
  const resp = await fetch(JWK_URL);
  if (!resp.ok) throw new Error(`Failed fetching Google JWKs: HTTP ${resp.status}`);
  const data = await resp.json();
  const map = {};
  for (const jwk of data.keys || []) {
    if (jwk.kid) map[jwk.kid] = jwk;
  }
  const cc = resp.headers.get('cache-control') || '';
  const m = cc.match(/max-age=(\d+)/);
  const ttlSec = m ? parseInt(m[1], 10) : 3600;
  jwkCache = { keys: map, expiresAt: Date.now() + ttlSec * 1000 };
  return map;
}

async function verifyFirebaseIdToken(idToken, expectedProjectId) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) return { valid: false, error: 'Malformed JWT' };
  const [hB64, pB64, sB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(hB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(pB64).toString('utf8'));
  } catch {
    return { valid: false, error: 'Invalid JWT JSON encoding' };
  }

  if (header.alg !== 'RS256' || !header.kid) {
    return { valid: false, error: 'Unsupported token header' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    return { valid: false, error: 'Token expired' };
  }
  if (payload.aud !== expectedProjectId) {
    return { valid: false, error: 'Token audience mismatch' };
  }
  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    return { valid: false, error: 'Token issuer mismatch' };
  }
  const uid = payload.user_id || payload.sub;
  if (!uid) return { valid: false, error: 'Token missing uid' };

  const jwks = await getGoogleJwks();
  let jwk = jwks[header.kid];
  if (!jwk) {
    jwkCache.expiresAt = 0;
    const fresh = await getGoogleJwks();
    jwk = fresh[header.kid];
  }
  if (!jwk) return { valid: false, error: 'Unknown signing key' };

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${hB64}.${pB64}`);
  verifier.end();
  const ok = verifier.verify(publicKey, base64UrlDecode(sB64));
  if (!ok) return { valid: false, error: 'Invalid token signature' };

  return { valid: true, uid, email: payload.email || '', name: payload.name || '' };
}

async function getGoogleAccessToken(sa) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (oauthCache.token && nowSec < oauthCache.expiresAt - 180) {
    return oauthCache.token;
  }
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.clientEmail,
      scope: [
        'https://www.googleapis.com/auth/firebase.messaging',
        'https://www.googleapis.com/auth/datastore',
      ].join(' '),
      aud: 'https://oauth2.googleapis.com/token',
      exp: nowSec + 3600,
      iat: nowSec,
    })
  );
  const signingInput = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const sig = base64UrlEncode(signer.sign(sa.privateKey));
  const assertion = `${signingInput}.${sig}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `OAuth2 failed (HTTP ${res.status})`);
  }
  oauthCache = {
    token: data.access_token,
    expiresAt: nowSec + (Number(data.expires_in) || 3600),
  };
  return data.access_token;
}

function parseFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return parseFloat(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return Date.parse(val.timestampValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) return (val.arrayValue.values || []).map(parseFirestoreValue);
  if ('mapValue' in val) return parseFirestoreFields(val.mapValue.fields || {});
  return null;
}

function parseFirestoreFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    out[k] = parseFirestoreValue(v);
  }
  return out;
}

async function firestoreGet(sa, docPath) {
  const token = await getGoogleAccessToken(sa);
  const url = `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return { exists: false, data: null };
  if (!res.ok) throw new Error(`Firestore GET ${docPath} failed (${res.status})`);
  const json = await res.json();
  return { exists: true, data: parseFirestoreFields(json.fields || {}) };
}

async function firestoreList(sa, colPath) {
  const token = await getGoogleAccessToken(sa);
  const url = `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)/documents/${colPath}?pageSize=100`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return [];
  if (!res.ok) return [];
  const json = await res.json();
  return (json.documents || []).map((d) => ({
    id: d.name.split('/').pop(),
    data: parseFirestoreFields(d.fields || {}),
  }));
}

async function firestoreDelete(sa, docPath) {
  const token = await getGoogleAccessToken(sa);
  const url = `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)/documents/${docPath}`;
  await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
}

async function collectRecipientTokens(sa, uid) {
  const tokenDocs = await firestoreList(sa, `users/${uid}/fcm_tokens`);
  const entries = tokenDocs
    .filter((d) => d.data?.token)
    .map((d) => ({ id: d.id, token: String(d.data.token) }));

  // Also check top-level /users/{uid}.fcmToken fallback if present
  const userDoc = await firestoreGet(sa, `users/${uid}`).catch(() => ({ exists: false, data: null }));
  const topToken = userDoc?.data?.fcmToken;
  if (topToken && typeof topToken === 'string' && !entries.some((e) => e.token === topToken)) {
    entries.push({ id: null, token: topToken });
  }
  return entries;
}

async function sendFcmDataMulticast(sa, recipientUid, tokenEntries, dataPayload, ttlSeconds = 0) {
  if (!tokenEntries.length) {
    return { delivered: 0, failed: 0, pruned: 0 };
  }
  const accessToken = await getGoogleAccessToken(sa);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${sa.projectId}/messages:send`;

  const stringData = {};
  for (const [k, v] of Object.entries(dataPayload)) {
    if (v !== undefined && v !== null) {
      stringData[k] = String(v);
    }
  }

  const results = await Promise.allSettled(
    tokenEntries.map(async (entry) => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: entry.token,
            data: stringData,
            android: {
              priority: 'high',
              ttl: `${ttlSeconds}s`,
            },
          },
        }),
      });
      if (res.ok) return { ok: true, entry };
      const errJson = await res.json().catch(() => ({}));
      const errCode = errJson.error?.details?.[0]?.errorCode || errJson.error?.status || '';
      const errMsg = errJson.error?.message || `HTTP ${res.status}`;
      return { ok: false, entry, errCode, errMsg };
    })
  );

  let delivered = 0;
  let failed = 0;
  let pruned = 0;
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.ok) {
      delivered++;
    } else {
      failed++;
      const val = r.status === 'fulfilled' ? r.value : null;
      if (
        val?.entry?.id &&
        (val.errCode === 'UNREGISTERED' ||
          val.errCode === 'INVALID_ARGUMENT' ||
          String(val.errMsg || '').includes('not registered'))
      ) {
        pruned++;
        await firestoreDelete(sa, `users/${recipientUid}/fcm_tokens/${val.entry.id}`);
      }
    }
  }
  return { delivered, failed, pruned };
}

function buildMessagePreview(msgData) {
  const msgType = String(msgData.type || 'TEXT').toUpperCase();
  if (msgType === 'IMAGE') return '📷 Photo';
  if (msgType === 'VIDEO') return '🎥 Video';
  if (msgType === 'VOICE' || msgType === 'AUDIO') return '🎤 Voice message';
  if (msgType === 'DOCUMENT') return `📄 ${msgData.fileName || 'Document'}`;
  return String(msgData.text || '').trim().slice(0, 140) || 'New message';
}

export async function handleNotifyRequest(req, res, forcedKind = null) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const sa = getServiceAccountConfig();
  if (req.method === 'GET') {
    let cfReady = false;
    if (!sa) {
      try {
        const cfHealth = await fetch(`${CF_RELAY_FALLBACK}/api/health`);
        if (cfHealth.ok) {
          const cfJson = await cfHealth.json().catch(() => null);
          cfReady = Boolean(cfJson?.hasCredentials);
        }
      } catch {}
    }
    const ready = Boolean(sa) || cfReady;
    res.status(200).json({
      status: ready ? 'ready' : 'needs_credentials',
      service: 'netchat-fcm-notify',
      projectId: sa?.projectId || PROJECT_ID,
      hasCredentials: ready,
      backend: sa ? 'vercel' : (cfReady ? 'cloudflare_worker' : 'unconfigured'),
      endpoints: ['/api/notify', '/api/notify-call', '/api/notify-message'],
    });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed. Use POST.' });
    return;
  }

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    return;
  }
  const idToken = authHeader.slice(7).trim();

  // If Vercel env vars are not yet set, attempt Cloudflare Workers relay fallback if active
  if (!sa) {
    const pathname = forcedKind === 'call' ? '/api/notify-call' : forcedKind === 'message' ? '/api/notify-message' : '/api/notify';
    try {
      const forwardBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
      const cfRes = await fetch(`${CF_RELAY_FALLBACK}${pathname}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: forwardBody,
      });
      if (cfRes.status !== 404 && cfRes.status < 500) {
        const txt = await cfRes.text();
        res.status(cfRes.status).send(txt);
        return;
      }
    } catch {
      // Fallback worker unavailable; return clear diagnostic
    }
    res.status(503).json({
      error: 'FCM push relay needs FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY) configured in Vercel Environment Variables.',
    });
    return;
  }

  const verified = await verifyFirebaseIdToken(idToken, sa.projectId);
  if (!verified.valid) {
    res.status(401).json({ error: `Unauthorized: ${verified.error}` });
    return;
  }
  const callerUid = verified.uid;

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  body = body || {};

  const kind = forcedKind || String(body.type || '').trim();

  try {
    // 1. INCOMING CALL NOTIFICATION
    if (kind === 'call' || kind === 'incoming_call') {
      const callId = String(body.callId || '').trim();
      if (!callId || !/^call_[a-zA-Z0-9_-]{8,40}$/.test(callId)) {
        res.status(400).json({ error: 'Invalid callId.' });
        return;
      }

      const callDoc = await firestoreGet(sa, `calls/${callId}`);
      if (!callDoc.exists) {
        res.status(404).json({ error: 'Call document not found.' });
        return;
      }
      const callData = callDoc.data;
      if (callData.callerUid !== callerUid) {
        res.status(403).json({ error: 'Forbidden: Caller UID mismatch.' });
        return;
      }
      if (callData.status !== 'ringing') {
        res.status(200).json({ success: true, delivered: 0, skipped: `Call status is ${callData.status}` });
        return;
      }

      const receiverUid = callData.receiverUid;
      if (!receiverUid || receiverUid === callerUid) {
        res.status(400).json({ error: 'Invalid receiver UID.' });
        return;
      }

      const profileDoc = await firestoreGet(sa, `public_profiles/${callerUid}`).catch(() => ({ exists: false, data: null }));
      const callerPhoto = String(body.callerPhoto || profileDoc?.data?.photoURL || '');
      const isVideo = callData.callType === 'video' || callData.isVideo === true;
      const tokens = await collectRecipientTokens(sa, receiverUid);

      const result = await sendFcmDataMulticast(
        sa,
        receiverUid,
        tokens,
        {
          type: 'incoming_call',
          callId,
          callerUid,
          callerName: String(callData.callerName || verified.name || 'Netchat User'),
          callerEmail: String(callData.callerEmail || verified.email || ''),
          callerPhoto,
          callType: isVideo ? 'video' : 'voice',
          isVideo: String(isVideo),
          sentAt: String(Date.now()),
        },
        0
      );

      res.status(200).json({ success: true, ...result });
      return;
    }

    // 2. CALL ENDED / CANCELLED NOTIFICATION
    if (kind === 'call_ended') {
      const callId = String(body.callId || '').trim();
      if (!callId) {
        res.status(400).json({ error: 'Missing callId.' });
        return;
      }

      const callDoc = await firestoreGet(sa, `calls/${callId}`);
      if (!callDoc.exists) {
        res.status(200).json({ success: true, delivered: 0 });
        return;
      }
      const callData = callDoc.data;
      if (callData.callerUid !== callerUid && callData.receiverUid !== callerUid) {
        res.status(403).json({ error: 'Forbidden: Not a participant of this call.' });
        return;
      }
      const peerUid = callData.callerUid === callerUid ? callData.receiverUid : callData.callerUid;
      const tokens = peerUid ? await collectRecipientTokens(sa, peerUid) : [];
      const result = await sendFcmDataMulticast(
        sa,
        peerUid,
        tokens,
        {
          type: 'call_ended',
          callId,
          sentAt: String(Date.now()),
        },
        0
      );
      res.status(200).json({ success: true, ...result });
      return;
    }

    // 3. CHAT MESSAGE NOTIFICATION (default)
    const chatId = String(body.chatId || '').trim();
    const messageId = String(body.messageId || '').trim();
    if (!chatId || !messageId) {
      res.status(400).json({ error: 'Missing chatId or messageId.' });
      return;
    }

    const chatDoc = await firestoreGet(sa, `chats/${chatId}`);
    if (!chatDoc.exists) {
      res.status(404).json({ error: 'Chat document not found.' });
      return;
    }
    const participants = Array.isArray(chatDoc.data.participants) ? chatDoc.data.participants : [];
    if (!participants.includes(callerUid)) {
      res.status(403).json({ error: 'Forbidden: Not a chat participant.' });
      return;
    }

    const msgDoc = await firestoreGet(sa, `chats/${chatId}/messages/${messageId}`);
    if (!msgDoc.exists) {
      res.status(404).json({ error: 'Message document not found.' });
      return;
    }
    if (msgDoc.data.senderId !== callerUid) {
      res.status(403).json({ error: 'Forbidden: Sender mismatch.' });
      return;
    }

    const recipientUids = participants.filter((uid) => uid && uid !== callerUid);
    const previewText = buildMessagePreview(msgDoc.data);
    const senderProfile = await firestoreGet(sa, `public_profiles/${callerUid}`).catch(() => ({ exists: false, data: null }));
    const senderName = String(
      msgDoc.data.senderName ||
        senderProfile?.data?.displayName ||
        verified.name ||
        msgDoc.data.senderEmail ||
        'Netchat User'
    );

    let totalDelivered = 0;
    let totalFailed = 0;
    let totalPruned = 0;

    for (const recUid of recipientUids) {
      const tokens = await collectRecipientTokens(sa, recUid);
      if (!tokens.length) continue;
      const r = await sendFcmDataMulticast(
        sa,
        recUid,
        tokens,
        {
          type: 'chat_message',
          chatId,
          messageId,
          senderUid: callerUid,
          senderName,
          senderEmail: String(msgDoc.data.senderEmail || verified.email || ''),
          messageType: String(msgDoc.data.type || 'TEXT').toUpperCase(),
          text: previewText,
          sentAt: String(Date.now()),
        },
        0
      );
      totalDelivered += r.delivered;
      totalFailed += r.failed;
      totalPruned += r.pruned;
    }

    res.status(200).json({
      success: true,
      delivered: totalDelivered,
      failed: totalFailed,
      pruned: totalPruned,
    });
  } catch (err) {
    console.error('[NetchatNotify] Dispatch error:', err?.message);
    res.status(500).json({ error: err?.message || 'Internal FCM notify error.' });
  }
}

export default async function handler(req, res) {
  return handleNotifyRequest(req, res, null);
}
