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

// Warm serverless caches minimize sequential Firestore reads (<150ms notify latency)
const recipientTokensCache = new Map(); // uid -> { entries, expiresAt }
const profileCache = new Map();         // uid -> { displayName, photoURL, expiresAt }
const chatParticipantsCache = new Map(); // chatId -> { participants, expiresAt }

const TOKEN_CACHE_TTL_MS = 60_000;
const PROFILE_CACHE_TTL_MS = 5 * 60_000;
const CHAT_CACHE_TTL_MS = 5 * 60_000;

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

  return { valid: true, uid, email: payload.email || '', name: payload.name || '', picture: payload.picture || '' };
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

async function firestoreGet(sa, docPath, accessToken = null) {
  const token = accessToken || (await getGoogleAccessToken(sa));
  const url = `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return { exists: false, data: null };
  if (!res.ok) throw new Error(`Firestore GET ${docPath} failed (${res.status})`);
  const json = await res.json();
  return { exists: true, data: parseFirestoreFields(json.fields || {}) };
}

async function firestoreList(sa, colPath, accessToken = null) {
  const token = accessToken || (await getGoogleAccessToken(sa));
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

async function firestoreDelete(sa, docPath, accessToken = null) {
  const token = accessToken || (await getGoogleAccessToken(sa));
  const url = `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)/documents/${docPath}`;
  await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
}

async function collectRecipientTokens(sa, uid, accessToken = null) {
  const cached = recipientTokensCache.get(uid);
  if (cached && cached.expiresAt > Date.now() && cached.entries.length > 0) {
    return cached.entries;
  }

  const token = accessToken || (await getGoogleAccessToken(sa));
  const [tokenDocs, userDoc] = await Promise.all([
    firestoreList(sa, `users/${uid}/fcm_tokens`, token),
    firestoreGet(sa, `users/${uid}`, token).catch(() => ({ exists: false, data: null })),
  ]);

  const entries = tokenDocs
    .filter((d) => d.data?.token)
    .map((d) => ({ id: d.id, token: String(d.data.token) }));

  const topToken = userDoc?.data?.fcmToken;
  if (topToken && typeof topToken === 'string' && !entries.some((e) => e.token === topToken)) {
    entries.push({ id: null, token: topToken });
  }

  if (entries.length > 0) {
    recipientTokensCache.set(uid, { entries, expiresAt: Date.now() + TOKEN_CACHE_TTL_MS });
  }
  return entries;
}

async function getCachedProfile(sa, uid, accessToken = null) {
  if (!uid) return { displayName: '', photoURL: '' };
  const cached = profileCache.get(uid);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  const doc = await firestoreGet(sa, `public_profiles/${uid}`, accessToken).catch(() => ({ exists: false, data: null }));
  const profile = {
    displayName: String(doc?.data?.displayName || ''),
    photoURL: String(doc?.data?.photoURL || ''),
    expiresAt: Date.now() + PROFILE_CACHE_TTL_MS,
  };
  if (doc?.exists) {
    profileCache.set(uid, profile);
  }
  return profile;
}

async function getCachedChatParticipants(sa, chatId, accessToken = null) {
  const cached = chatParticipantsCache.get(chatId);
  if (cached && cached.expiresAt > Date.now() && cached.participants.length > 0) {
    return cached.participants;
  }
  const chatDoc = await firestoreGet(sa, `chats/${chatId}`, accessToken).catch(() => ({ exists: false, data: null }));
  const participants = Array.isArray(chatDoc?.data?.participants) ? chatDoc.data.participants.filter(Boolean) : [];
  if (participants.length > 0) {
    chatParticipantsCache.set(chatId, { participants, expiresAt: Date.now() + CHAT_CACHE_TTL_MS });
  }
  return participants;
}

async function sendFcmDataMulticast(sa, recipientUid, tokenEntries, dataPayload, ttlSeconds = 0, accessToken = null) {
  if (!tokenEntries.length) {
    return { delivered: 0, failed: 0, pruned: 0 };
  }
  const token = accessToken || (await getGoogleAccessToken(sa));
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
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: entry.token,
            data: stringData,
            android: {
              priority: 'high',
              ttl: `${ttlSeconds}s`,
              directBootOk: true,
            },
            apns: {
              headers: {
                'apns-priority': '10',
              },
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
  const staleDeletes = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.ok) {
      delivered++;
    } else {
      failed++;
      const val = r.status === 'fulfilled' ? r.value : null;
      if (
        val?.entry &&
        (val.errCode === 'UNREGISTERED' ||
          val.errCode === 'INVALID_ARGUMENT' ||
          String(val.errMsg || '').includes('not registered'))
      ) {
        recipientTokensCache.delete(recipientUid);
        if (val.entry.id) {
          pruned++;
          staleDeletes.push(firestoreDelete(sa, `users/${recipientUid}/fcm_tokens/${val.entry.id}`, token));
        }
      }
    }
  }
  if (staleDeletes.length > 0) {
    await Promise.allSettled(staleDeletes);
  }
  return { delivered, failed, pruned };
}

function buildMessagePreview(msgTypeRaw, textRaw, fileNameRaw) {
  const msgType = String(msgTypeRaw || 'TEXT').toUpperCase();
  if (msgType === 'IMAGE') return '📷 Photo';
  if (msgType === 'VIDEO') return '🎥 Video';
  if (msgType === 'VOICE' || msgType === 'AUDIO') return '🎤 Voice message';
  if (msgType === 'DOCUMENT') return `📄 ${fileNameRaw || 'Document'}`;
  return String(textRaw || '').trim().slice(0, 140) || 'New message';
}

function isDeterministicParticipantPair(chatId, uidA, uidB) {
  if (!chatId || !uidA || !uidB || uidA === uidB) return false;
  const expected = uidA < uidB ? `${uidA}_${uidB}` : `${uidB}_${uidA}`;
  return chatId === expected;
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
      // Fallback worker unavailable
    }
    res.status(503).json({
      error: 'FCM push relay needs FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY) configured in Vercel Environment Variables.',
    });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  body = body || {};

  // Verify caller ID token & warm Google OAuth token simultaneously
  const [verified, accessToken] = await Promise.all([
    verifyFirebaseIdToken(idToken, sa.projectId),
    getGoogleAccessToken(sa),
  ]);
  if (!verified.valid) {
    res.status(401).json({ error: `Unauthorized: ${verified.error}` });
    return;
  }
  const callerUid = verified.uid;
  const kind = forcedKind || String(body.type || '').trim();

  try {
    // 1. INCOMING CALL NOTIFICATION
    if (kind === 'call' || kind === 'incoming_call') {
      const callId = String(body.callId || '').trim();
      if (!callId || !/^call_[a-zA-Z0-9_-]{8,40}$/.test(callId)) {
        res.status(400).json({ error: 'Invalid callId.' });
        return;
      }

      const hintedRecUid = String(body.recipientUid || '').trim();
      const suppliedCallTokens = Array.isArray(body.targetTokens)
        ? body.targetTokens.filter((t) => typeof t === 'string' && t.trim().length >= 20 && t.trim().length <= 512).map((t) => ({ id: null, token: t.trim() }))
        : [];
      const [callDoc, profile, hintedTokens] = await Promise.all([
        firestoreGet(sa, `calls/${callId}`, accessToken),
        getCachedProfile(sa, callerUid, accessToken),
        suppliedCallTokens.length > 0
          ? Promise.resolve(suppliedCallTokens)
          : (hintedRecUid && hintedRecUid !== callerUid
            ? collectRecipientTokens(sa, hintedRecUid, accessToken)
            : Promise.resolve(null)),
      ]);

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

      const tokens =
        hintedTokens && hintedRecUid === receiverUid
          ? hintedTokens
          : await collectRecipientTokens(sa, receiverUid, accessToken);
      const callerPhoto = String(body.callerPhoto || profile.photoURL || verified.picture || '');
      const isVideo = callData.callType === 'video' || callData.isVideo === true;

      const result = await sendFcmDataMulticast(
        sa,
        receiverUid,
        tokens,
        {
          type: 'incoming_call',
          callId,
          callerUid,
          callerName: String(callData.callerName || profile.displayName || verified.name || 'Netchat User'),
          callerEmail: String(callData.callerEmail || verified.email || ''),
          callerPhoto,
          callType: isVideo ? 'video' : 'voice',
          isVideo: String(isVideo),
          sentAt: String(Date.now()),
        },
        0,
        accessToken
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

      const callDoc = await firestoreGet(sa, `calls/${callId}`, accessToken);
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
      const tokens = peerUid ? await collectRecipientTokens(sa, peerUid, accessToken) : [];
      const result = await sendFcmDataMulticast(
        sa,
        peerUid,
        tokens,
        {
          type: 'call_ended',
          callId,
          sentAt: String(Date.now()),
        },
        0,
        accessToken
      );
      res.status(200).json({ success: true, ...result });
      return;
    }

    // 3. CHAT MESSAGE NOTIFICATION (parallel single-roundtrip fast path)
    const chatId = String(body.chatId || '').trim();
    const messageId = String(body.messageId || '').trim();
    if (!chatId || !messageId) {
      res.status(400).json({ error: 'Missing chatId or messageId.' });
      return;
    }

    const hintedRecUid = String(body.recipientUid || '').trim();
    const hasInlinePreview = typeof body.text === 'string' && body.text.trim().length > 0;

    // Optional sender-supplied cached tokens (used only after callerUid is verified as chat/call participant)
    const suppliedTokens = Array.isArray(body.targetTokens)
      ? body.targetTokens.filter((t) => typeof t === 'string' && t.trim().length >= 20 && t.trim().length <= 512).map((t) => ({ id: null, token: t.trim() }))
      : [];

    // Fetch chat participants, sender profile, optional msgDoc, and recipient tokens in ONE Promise.all batch
    const [participants, senderProfile, msgDoc, hintedTokens] = await Promise.all([
      getCachedChatParticipants(sa, chatId, accessToken),
      getCachedProfile(sa, callerUid, accessToken),
      hasInlinePreview
        ? Promise.resolve(null)
        : firestoreGet(sa, `chats/${chatId}/messages/${messageId}`, accessToken),
      suppliedTokens.length > 0
        ? Promise.resolve(suppliedTokens)
        : (hintedRecUid && hintedRecUid !== callerUid
          ? collectRecipientTokens(sa, hintedRecUid, accessToken)
          : Promise.resolve(null)),
    ]);

    let recipientUids = participants.filter((uid) => uid && uid !== callerUid);
    if (participants.length > 0) {
      if (!participants.includes(callerUid)) {
        res.status(403).json({ error: 'Forbidden: Not a chat participant.' });
        return;
      }
    } else if (isDeterministicParticipantPair(chatId, callerUid, hintedRecUid)) {
      // Allow parallel zero-wait push on very first chat message before Firestore chat doc replicates
      recipientUids = [hintedRecUid];
    } else {
      res.status(404).json({ error: 'Chat document not found.' });
      return;
    }

    if (msgDoc) {
      if (!msgDoc.exists) {
        res.status(404).json({ error: 'Message document not found.' });
        return;
      }
      if (msgDoc.data.senderId !== callerUid) {
        res.status(403).json({ error: 'Forbidden: Sender mismatch.' });
        return;
      }
    }

    const msgType = String(msgDoc?.data?.type || body.messageType || 'TEXT').toUpperCase();
    const previewText = buildMessagePreview(
      msgType,
      msgDoc?.data?.text ?? body.text,
      msgDoc?.data?.fileName ?? body.fileName
    );
    const senderName = String(
      msgDoc?.data?.senderName ||
        body.senderName ||
        senderProfile.displayName ||
        verified.name ||
        msgDoc?.data?.senderEmail ||
        verified.email ||
        'Netchat User'
    );
    const senderPhotoUrl = String(body.senderPhotoUrl || senderProfile.photoURL || verified.picture || '');
    const senderEmail = String(msgDoc?.data?.senderEmail || verified.email || '');

    // Resolve tokens for all recipients in one Promise.all batch (using hintedTokens if already fetched!)
    const tokenBatches = await Promise.all(
      recipientUids.map(async (recUid) => {
        const tokens =
          hintedTokens && recUid === hintedRecUid
            ? hintedTokens
            : await collectRecipientTokens(sa, recUid, accessToken);
        return { recUid, tokens };
      })
    );

    const dispatchResults = await Promise.all(
      tokenBatches
        .filter((b) => b.tokens.length > 0)
        .map((b) =>
          sendFcmDataMulticast(
            sa,
            b.recUid,
            b.tokens,
            {
              type: 'chat_message',
              chatId,
              messageId,
              senderUid: callerUid,
              senderName,
              senderEmail,
              senderPhotoUrl,
              messageType: msgType,
              text: previewText,
              sentAt: String(Date.now()),
            },
            0,
            accessToken
          )
        )
    );

    let totalDelivered = 0;
    let totalFailed = 0;
    let totalPruned = 0;
    for (const r of dispatchResults) {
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
