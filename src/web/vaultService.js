import { collection, doc, setDoc, deleteDoc, onSnapshot, Timestamp } from 'firebase/firestore';
import { db } from './firebaseClient.js';

const CACHE_KEY_PREFIX = 'nc_vault_items_';

function loadCached(uid) {
  if (!uid) return [];
  try {
    const raw = localStorage.getItem(`${CACHE_KEY_PREFIX}${uid}`);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCached(uid, items) {
  if (!uid) return;
  try {
    localStorage.setItem(`${CACHE_KEY_PREFIX}${uid}`, JSON.stringify(items.slice(0, 500)));
  } catch {
    // Ignore quota errors
  }
}

export function loadCachedVaultItems(uid) {
  return loadCached(uid).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function makeVaultDocId(entry) {
  if (entry.id) return String(entry.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  const raw = entry.messageId || `${entry.chatId || 'chat'}_${entry.fileName || 'doc'}_${entry.createdAt || Date.now()}`;
  return `vault_${String(raw).replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 96);
}

export function observeVaultItems(uid, onUpdate) {
  if (!uid) return () => {};
  const map = new Map();
  for (const cached of loadCached(uid)) {
    if (cached?.id) map.set(cached.id, cached);
  }
  onUpdate(Array.from(map.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)));

  return onSnapshot(
    collection(db, 'users', uid, 'vault'),
    (snap) => {
      snap.forEach((d) => {
        const data = d.data() || {};
        map.set(d.id, {
          id: d.id,
          messageId: data.messageId || d.id,
          chatId: data.chatId || '',
          chatName: data.chatName || 'Chat',
          senderName: data.senderName || 'Contact',
          fileName: data.fileName || 'Document.pdf',
          mimeType: data.mimeType || 'application/pdf',
          fileSizeBytes: Number(data.fileSizeBytes || 0),
          mediaUrl: data.mediaUrl || '',
          createdAt: Number(data.createdAtMs || data.createdAt?.toMillis?.() || Date.now()),
          isOutgoing: Boolean(data.isOutgoing),
          sourceType: data.sourceType || 'CHAT_DOC',
        });
      });
      // Prune items deleted remotely when Firestore snapshot is authoritative
      const remoteIds = new Set(snap.docs.map((d) => d.id));
      for (const id of Array.from(map.keys())) {
        if (!remoteIds.has(id) && !id.startsWith('local_')) {
          map.delete(id);
        }
      }
      const list = Array.from(map.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      saveCached(uid, list);
      onUpdate(list);
    },
    () => {}
  );
}

/**
 * Indexes any sent or received PDF/document into Permanent Vault.
 * Never auto-deletes even when the originating chat has 24-Hour Auto-Delete active.
 */
export async function indexVaultDocument(uid, entry) {
  if (!uid || !entry) return null;
  const vaultId = makeVaultDocId(entry);
  const record = {
    id: vaultId,
    messageId: entry.messageId || vaultId,
    chatId: entry.chatId || '',
    chatName: (entry.chatName || 'Netchat').slice(0, 80),
    senderName: (entry.senderName || 'Contact').slice(0, 80),
    fileName: (entry.fileName || 'Document').slice(0, 220),
    mimeType: (entry.mimeType || 'application/octet-stream').slice(0, 128),
    fileSizeBytes: Number(entry.fileSizeBytes || 0),
    mediaUrl: entry.mediaUrl || '',
    createdAtMs: Number(entry.createdAt || Date.now()),
    createdAt: Timestamp.fromMillis(Number(entry.createdAt || Date.now())),
    isOutgoing: Boolean(entry.isOutgoing),
    sourceType: entry.sourceType || 'CHAT_DOC',
  };

  const existing = loadCached(uid);
  const prevIdx = existing.findIndex((item) => item.id === vaultId);
  const localRecord = { ...record, createdAt: record.createdAtMs };
  if (prevIdx >= 0) {
    existing[prevIdx] = { ...existing[prevIdx], ...localRecord, mediaUrl: localRecord.mediaUrl || existing[prevIdx].mediaUrl };
  } else {
    existing.unshift(localRecord);
  }
  saveCached(uid, existing);

  try {
    await setDoc(doc(db, 'users', uid, 'vault', vaultId), record, { merge: true });
  } catch {
    // Offline cache still persisted locally
  }
  return localRecord;
}

export async function deleteVaultItem(uid, vaultId) {
  if (!uid || !vaultId) return;
  const next = loadCached(uid).filter((item) => item.id !== vaultId);
  saveCached(uid, next);
  try {
    await deleteDoc(doc(db, 'users', uid, 'vault', vaultId));
  } catch { }
}

export async function deleteVaultItems(uid, ids = []) {
  if (!uid || !ids.length) return;
  const idSet = new Set(ids);
  const next = loadCached(uid).filter((item) => !idSet.has(item.id));
  saveCached(uid, next);
  await Promise.all(
    ids.map((id) => deleteDoc(doc(db, 'users', uid, 'vault', id)).catch(() => {}))
  );
}

export function getVaultTotalBytes(items = []) {
  return (items || []).reduce((sum, item) => sum + Number(item?.fileSizeBytes || 0), 0);
}
