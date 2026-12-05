import { doc, setDoc, deleteDoc, Timestamp } from 'firebase/firestore';
import { auth, db, applyPrivacyVisibility } from './firebaseClient.js';
import { clearMediaDownloadCache } from './mediaService.js';

const CURRENT_APP_VERSION_NAME = '2.3.1';
const CURRENT_APP_VERSION_CODE = 40;

export const DEFAULT_WEB_SETTINGS = {
  // Account & Privacy
  lastSeenVisibility: 'Everyone', // 'Everyone' | 'My Contacts' | 'Nobody'
  profilePhotoVisibility: 'Everyone', // 'Everyone' | 'My Contacts' | 'Nobody'
  readReceipts: true,
  appLockPin: '',

  // Chats
  theme: 'Pastel Glass', // 'Pastel Glass' | 'Soft Lavender' | 'Mint Breeze' | 'Dark Glass'
  fontSize: 'Medium', // 'Small' | 'Medium' | 'Large'
  enterKeySends: true,
  mediaVisibility: true,

  // Notifications & Calls
  conversationTones: true,
  messageNotifications: true,
  vibrate: 'Default', // 'Off' | 'Default' | 'Short' | 'Long'
  headsUpPopup: true,
  callRingtone: true,
  callVibrate: true,
  lowDataCalls: false,

  // Storage & Auto-Download
  autoDownloadMobile: { photos: true, videos: false, audio: true, documents: false },
  autoDownloadWifi: { photos: true, videos: true, audio: true, documents: true },

  // Hey Netchat Bilingual Voice Assistant
  voiceWakeWordEnabled: false,
  announceIncomingCaller: true,
  voiceCallAnswerEnabled: true,
  voiceAssistantLanguage: 'Auto Bilingual (Hindi + English)',
};

function storageKey(uid) {
  return `nc_settings_v1_${uid || 'guest'}`;
}

export function getWebSettings(uid) {
  try {
    const raw = localStorage.getItem(storageKey(uid));
    if (!raw) return structuredClone(DEFAULT_WEB_SETTINGS);
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_WEB_SETTINGS,
      ...parsed,
      autoDownloadMobile: {
        ...DEFAULT_WEB_SETTINGS.autoDownloadMobile,
        ...(parsed?.autoDownloadMobile || {}),
      },
      autoDownloadWifi: {
        ...DEFAULT_WEB_SETTINGS.autoDownloadWifi,
        ...(parsed?.autoDownloadWifi || {}),
      },
    };
  } catch {
    return structuredClone(DEFAULT_WEB_SETTINGS);
  }
}

export function saveWebSettings(uid, partialOrFull) {
  const current = getWebSettings(uid);
  const next = {
    ...current,
    ...partialOrFull,
    autoDownloadMobile: {
      ...current.autoDownloadMobile,
      ...(partialOrFull?.autoDownloadMobile || {}),
    },
    autoDownloadWifi: {
      ...current.autoDownloadWifi,
      ...(partialOrFull?.autoDownloadWifi || {}),
    },
  };
  localStorage.setItem(storageKey(uid), JSON.stringify(next));
  applyThemeAndFont(next);
  if (partialOrFull && ('lastSeenVisibility' in partialOrFull || 'profilePhotoVisibility' in partialOrFull)) {
    applyPrivacyVisibility({
      lastSeenVisibility: next.lastSeenVisibility,
      profilePhotoVisibility: next.profilePhotoVisibility,
    }).catch(() => { });
  }
  return next;
}

export function resetWebSettings(uid) {
  const defaults = structuredClone(DEFAULT_WEB_SETTINGS);
  localStorage.setItem(storageKey(uid), JSON.stringify(defaults));
  applyThemeAndFont(defaults);
  applyPrivacyVisibility({
    lastSeenVisibility: defaults.lastSeenVisibility,
    profilePhotoVisibility: defaults.profilePhotoVisibility,
  }).catch(() => { });
  return defaults;
}

export async function blockUser(peerUid, metadata = {}) {
  const uid = auth.currentUser?.uid;
  if (!uid || !peerUid) throw new Error('Missing user ID to block.');
  await setDoc(doc(db, 'users', uid, 'blocked', peerUid), {
    uid: peerUid,
    blockedUid: peerUid,
    name: metadata.name || 'Blocked User',
    email: metadata.email || '',
    blockedAt: Timestamp.now(),
  });
}

export async function unblockUser(peerUid) {
  const uid = auth.currentUser?.uid;
  if (!uid || !peerUid) throw new Error('Missing user ID to unblock.');
  await deleteDoc(doc(db, 'users', uid, 'blocked', peerUid));
}

export function clearMediaCache(resolvedUrlMap) {
  clearMediaDownloadCache();
  if (resolvedUrlMap && typeof resolvedUrlMap.clear === 'function') {
    resolvedUrlMap.clear();
  }
  return true;
}

export function exportChatHistory(conversations = [], getMessagesFn = null, format = 'json') {
  const normalizedFormat = String(format || 'json').toLowerCase();
  if (normalizedFormat === 'txt') {
    const lines = [];
    for (const c of conversations) {
      lines.push(`=== ${c.name || c.email || c.chatId} ===`);
      const msgs = typeof getMessagesFn === 'function' ? getMessagesFn(c.chatId) : [];
      for (const m of msgs) {
        const who = m.senderId === auth.currentUser?.uid ? 'You' : (c.name || 'Peer');
        const ts = m.createdAt ? new Date(m.createdAt).toLocaleString() : '';
        lines.push(`[${ts}] ${who}: ${m.text || m.mediaUrl || ''}`);
      }
      lines.push('');
    }
    return {
      filename: `netchat_chats_${Date.now()}.txt`,
      mimeType: 'text/plain;charset=utf-8',
      content: lines.join('\n'),
    };
  }
  const payload = {
    exportedAt: new Date().toISOString(),
    conversations: conversations.map((c) => ({
      chatId: c.chatId,
      peerUid: c.peerUid,
      name: c.name,
      email: c.email,
      messages: typeof getMessagesFn === 'function' ? getMessagesFn(c.chatId) : [],
    })),
  };
  return {
    filename: `netchat_chats_${Date.now()}.json`,
    mimeType: 'application/json;charset=utf-8',
    content: JSON.stringify(payload, null, 2),
  };
}

export function applyThemeAndFont(settings) {
  const s = settings || DEFAULT_WEB_SETTINGS;
  const themeMap = {
    'Pastel Glass': 'pastel',
    'Soft Lavender': 'lavender',
    'Mint Breeze': 'mint',
    'Dark Glass': 'dark',
  };
  const fontMap = {
    Small: 'small',
    Medium: 'medium',
    Large: 'large',
  };
  document.documentElement.dataset.ncTheme = themeMap[s.theme] || 'pastel';
  document.documentElement.dataset.ncFont = fontMap[s.fontSize] || 'medium';
}

export function playConversationTone(isSend = true) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(isSend ? 680 : 540, now);
    osc.frequency.exponentialRampToValueAtTime(isSend ? 920 : 720, now + 0.065);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.085);
    setTimeout(() => ctx.close().catch(() => { }), 200);
  } catch {
    // Ignore autoplay blocks
  }
}

export async function sendTestWebNotification() {
  playConversationTone(false);
  if (!('Notification' in window)) {
    return { ok: false, reason: 'Browser does not support desktop notifications.' };
  }
  let perm = Notification.permission;
  if (perm === 'default') {
    perm = await Notification.requestPermission();
  }
  if (perm !== 'granted') {
    return { ok: false, reason: 'Notification permission is blocked in browser settings.' };
  }
  const n = new Notification('Netchat Test Notification', {
    body: 'Notifications are configured and working properly!',
    icon: '/icons/icon-192.png',
    tag: 'netchat_test_notification',
  });
  setTimeout(() => n.close(), 5000);
  return { ok: true };
}

export function estimateWebStorageBytes(resolvedUrlMap) {
  let lsBytes = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i) || '';
    const v = localStorage.getItem(k) || '';
    lsBytes += (k.length + v.length) * 2;
  }
  const mediaCount = resolvedUrlMap ? resolvedUrlMap.size : 0;
  const approxMediaBytes = mediaCount * 160 * 1024;
  return {
    totalBytes: lsBytes + approxMediaBytes,
    settingsBytes: lsBytes,
    cachedMediaCount: mediaCount,
  };
}

export async function checkLiveLatestRelease() {
  const res = await fetch(`https://netchatx.vercel.app/version.json?t=${Date.now()}`, {
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return {
    currentVersionName: CURRENT_APP_VERSION_NAME,
    currentVersionCode: CURRENT_APP_VERSION_CODE,
    remoteVersionName: data.versionName || '',
    remoteVersionCode: Number(data.versionCode || 0),
    apkUrl: data.apkUrl || 'https://netchatx.vercel.app/Netchat.apk',
    releaseNotes: data.releaseNotes || '',
    hasNewerApk: Number(data.versionCode || 0) > CURRENT_APP_VERSION_CODE,
  };
}
