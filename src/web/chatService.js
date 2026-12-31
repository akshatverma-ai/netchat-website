import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  arrayUnion,
  Timestamp,
} from 'firebase/firestore';
import { auth, db } from './firebaseClient.js';
import { uploadMediaFile, forwardMediaAccess, normalizeMediaUrl } from './mediaService.js';
import { notifyChatMessage } from './notifyService.js';
import { getWebSettings } from './settingsService.js';

export const EPHEMERAL_TTL_MS = 86_400_000;
const chatAutoDeleteCache = new Map();

export function isChatAutoDelete24h(chatId) {
  return Boolean(chatId && chatAutoDeleteCache.get(chatId) === true);
}

export async function setChatAutoDelete24h(chatId, enabled) {
  if (!chatId) return;
  const val = Boolean(enabled);
  chatAutoDeleteCache.set(chatId, val);
  try {
    await updateDoc(doc(db, 'chats', chatId), {
      autoDelete24h: val,
      updatedAt: Timestamp.now(),
    });
  } catch {
    await setDoc(doc(db, 'chats', chatId), { id: chatId, autoDelete24h: val, updatedAt: Timestamp.now() }, { merge: true }).catch(() => {});
  }
  if (String(chatId).startsWith('grp_')) {
    await updateDoc(doc(db, 'groups', chatId), { autoDelete24h: val }).catch(() => {});
  }
}

export function getCanonicalParticipants(uidA, uidB) {
  return uidA < uidB ? [uidA, uidB] : [uidB, uidA];
}

export function getDeterministicChatId(uidA, uidB) {
  const [a, b] = getCanonicalParticipants(uidA, uidB);
  return `${a}_${b}`;
}

function tsToMillis(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

export function getContactColor(seed = '') {
  const palette = ['#8B5CF6', '#EC4899', '#06B6D4', '#10B981', '#F59E0B', '#3B82F6'];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return palette[Math.abs(hash) % palette.length];
}

export async function lookupUserByEmail(email) {
  const clean = (email || '').trim().toLowerCase();
  if (!clean || !clean.includes('@')) {
    throw new Error('Please enter a valid Gmail address.');
  }
  const currentEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  if (currentEmail && clean === currentEmail) {
    throw new Error('You cannot start a chat with your own account.');
  }

  const snap = await getDoc(doc(db, 'email_lookup', clean));
  if (!snap.exists()) return null;
  const data = snap.data() || {};
  return {
    uid: data.uid,
    email: data.email || clean,
    displayName: data.displayName || clean.split('@')[0],
    photoURL: data.photoURL || '',
    isEmailVerified: Boolean(data.isEmailVerified),
  };
}

export async function saveContact(peerUid, peerEmail, peerName) {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Not signed in.');
  if (!peerUid || peerUid === currentUser.uid) throw new Error('Invalid contact UID.');

  const cleanEmail = (peerEmail || '').trim().toLowerCase().slice(0, 128);
  const cleanName = (peerName || cleanEmail.split('@')[0] || 'Netchat User').trim().slice(0, 60);

  await setDoc(doc(db, 'users', currentUser.uid, 'contacts', peerUid), {
    ownerUid: currentUser.uid,
    contactUid: peerUid,
    contactEmail: cleanEmail,
    contactName: cleanName,
    createdAt: Timestamp.now(),
  });
}

export async function ensureFirestoreChat(senderUid, recipientUid, lastText = '') {
  const participants = getCanonicalParticipants(senderUid, recipientUid);
  const chatId = `${participants[0]}_${participants[1]}`;
  const chatRef = doc(db, 'chats', chatId);
  const now = Timestamp.now();
  const safeText = (lastText || '').slice(0, 500);

  try {
    const existing = await getDoc(chatRef);
    if (existing.exists()) {
      await updateDoc(chatRef, {
        updatedAt: now,
        lastMessageAt: now,
        lastMessageText: safeText,
        lastSenderId: senderUid,
      });
    } else {
      await setDoc(chatRef, {
        id: chatId,
        participants,
        createdAt: now,
        updatedAt: now,
        lastMessageAt: now,
        lastMessageText: safeText,
        lastSenderId: senderUid,
      });
    }
  } catch (err) {
    // Fallback if doc already existed remotely
    await updateDoc(chatRef, {
      updatedAt: now,
      lastMessageAt: now,
      lastMessageText: safeText,
      lastSenderId: senderUid,
    }).catch(() => {
      throw err;
    });
  }

  return chatId;
}

export async function sendTextMessage({ chatId = null, recipientUid, text, replyTo = null, senderName = '' }) {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const trimmed = (text || '').trim();
  if (!trimmed) return null;

  const isGroup = Boolean(chatId && String(chatId).startsWith('grp_'));
  const resolvedSenderName = (senderName || user.displayName || user.email?.split('@')[0] || 'User').slice(0, 60);
  const msgId = `msg_${crypto.randomUUID().slice(0, 8)}`;
  const effectiveChatId = isGroup ? chatId : getDeterministicChatId(user.uid, recipientUid);

  if (!isGroup) {
    // Fire parallel instant FCM push without waiting sequentially for Firestore acks
    notifyChatMessage({
      chatId: effectiveChatId,
      messageId: msgId,
      recipientUid,
      senderName: resolvedSenderName,
      senderPhotoUrl: user.photoURL || '',
      messageType: 'TEXT',
      text: trimmed.slice(0, 140),
    }).catch(() => { });
    await ensureFirestoreChat(user.uid, recipientUid, trimmed);
  } else {
    await updateDoc(doc(db, 'chats', effectiveChatId), {
      lastMessageText: trimmed.slice(0, 300),
      lastMessageAt: Timestamp.now(),
      lastSenderId: user.uid,
      lastSenderName: resolvedSenderName,
      updatedAt: Timestamp.now(),
    }).catch(() => { });
  }
  const now = Timestamp.now();

  const payload = {
    id: msgId,
    chatId: effectiveChatId,
    senderId: user.uid,
    recipientId: isGroup ? effectiveChatId : recipientUid,
    text: trimmed.slice(0, 5000),
    type: 'TEXT',
    senderName: resolvedSenderName,
    createdAt: now,
    updatedAt: now,
    edited: false,
    deletedForEveryone: false,
    deliveredTo: [],
    readBy: [],
  };

  if (user.email) {
    payload.senderEmail = user.email.trim().toLowerCase();
  }
  if (isChatAutoDelete24h(effectiveChatId)) {
    payload.expiresAt = Date.now() + EPHEMERAL_TTL_MS;
  }
  if (replyTo?.id) {
    payload.replyTo = {
      id: String(replyTo.id),
      text: String(replyTo.text || '').slice(0, 300),
      sender: String(replyTo.sender || '').slice(0, 60),
    };
  }

  await setDoc(doc(db, 'chats', effectiveChatId, 'messages', msgId), payload);
  return msgId;
}

export async function sendMediaMessage({
  chatId = null,
  recipientUid,
  file,
  mediaType,
  durationSeconds = 0,
  replyTo = null,
  senderName = '',
  onProgress,
}) {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');

  const msgId = mediaType === 'DOCUMENT'
    ? `doc_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`
    : `msg_${crypto.randomUUID().slice(0, 8)}`;

  const labels = {
    IMAGE: '📷 Photo',
    VIDEO: '🎥 Video',
    VOICE: `🎤 Voice message (${Math.max(0, Math.round(durationSeconds))}s)`,
    DOCUMENT: `📄 ${file.name || 'Document'}`,
  };
  const previewText = (labels[mediaType] || '📎 Attachment').slice(0, 500);

  const isGroup = Boolean(chatId && String(chatId).startsWith('grp_'));
  let effectiveChatId;
  if (isGroup) {
    effectiveChatId = chatId;
    await updateDoc(doc(db, 'chats', chatId), {
      lastMessageText: previewText,
      lastMessageAt: Timestamp.now(),
      lastSenderId: user.uid,
      lastSenderName: (senderName || user.displayName || 'Member').slice(0, 60),
      updatedAt: Timestamp.now(),
    }).catch(() => {});
  } else {
    // Parent chat doc MUST exist in Firestore before media authorization check
    effectiveChatId = await ensureFirestoreChat(user.uid, recipientUid, previewText);
  }

  const uploaded = await uploadMediaFile({
    chatId: effectiveChatId,
    messageId: msgId,
    mediaType,
    file,
    onProgress,
  });

  if (!uploaded?.mediaUrl || !/^https?:\/\//i.test(uploaded.mediaUrl) || /^(content|file|blob):/i.test(uploaded.mediaUrl)) {
    throw new Error('Media upload did not return a valid HTTPS URL.');
  }

  const now = Timestamp.now();
  const effectiveDuration = Number(uploaded.durationSeconds || durationSeconds || 0);
  const payload = {
    id: msgId,
    chatId: effectiveChatId,
    senderId: user.uid,
    recipientId: recipientUid,
    text: previewText.slice(0, 5000),
    type: mediaType,
    mediaUrl: uploaded.mediaUrl,
    mediaStorageProvider: 'CLOUDFLARE_KV',
    fileName: uploaded.fileName.slice(0, 256),
    fileSizeBytes: uploaded.fileSizeBytes,
    mimeType: uploaded.mimeType.slice(0, 128),
    createdAt: now,
    updatedAt: now,
    edited: false,
    deletedForEveryone: false,
    deliveredTo: [],
    readBy: [],
  };

  if (uploaded.thumbnailUrl) {
    payload.thumbnailUrl = uploaded.thumbnailUrl.slice(0, 2048);
  }
  if ((mediaType === 'VOICE' || mediaType === 'VIDEO') && effectiveDuration > 0) {
    payload.audioDurationSeconds = Math.max(0, Math.min(28800, Math.round(effectiveDuration)));
  }
  if (user.email) {
    payload.senderEmail = user.email.trim().toLowerCase();
  }
  if (senderName || isGroup) {
    payload.senderName = (senderName || user.displayName || user.email?.split('@')[0] || 'Member').slice(0, 60);
  }
  if (isChatAutoDelete24h(effectiveChatId)) {
    payload.expiresAt = Date.now() + EPHEMERAL_TTL_MS;
  }
  if (replyTo?.id) {
    payload.replyTo = {
      id: String(replyTo.id),
      text: String(replyTo.text || '').slice(0, 300),
      sender: String(replyTo.sender || '').slice(0, 60),
    };
  }

  await setDoc(doc(db, 'chats', effectiveChatId, 'messages', msgId), payload);
  notifyChatMessage({
    chatId: effectiveChatId,
    messageId: msgId,
    recipientUid,
    senderName: (user.displayName || user.email?.split('@')[0] || 'Netchat User').slice(0, 60),
    senderPhotoUrl: user.photoURL || '',
    messageType: mediaType,
    text: previewText.slice(0, 140),
  }).catch(() => { });
  return msgId;
}

export async function forwardChatMessage({ sourceMsg, targetConv }) {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  if (!sourceMsg || !targetConv?.peerUid) throw new Error('Invalid forward target.');

  const msgType = String(sourceMsg.type || 'TEXT').toUpperCase();
  const recipientUid = targetConv.peerUid;
  const previewText = (sourceMsg.text || (msgType === 'DOCUMENT' ? `📄 ${sourceMsg.fileName || 'Document'}` : 'Forwarded message')).slice(0, 5000);

  if (msgType === 'TEXT' || !sourceMsg.mediaUrl) {
    return sendTextMessage({
      recipientUid,
      text: previewText,
    });
  }

  const newMsgId = msgType === 'DOCUMENT'
    ? `doc_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`
    : `msg_${crypto.randomUUID().slice(0, 8)}`;

  const effectiveChatId = await ensureFirestoreChat(user.uid, recipientUid, previewText.slice(0, 500));
  const forwardedMediaUrl = await forwardMediaAccess({
    sourceMediaUrl: sourceMsg.mediaUrl,
    destChatId: effectiveChatId,
    destMessageId: newMsgId,
  });

  const now = Timestamp.now();
  const payload = {
    id: newMsgId,
    chatId: effectiveChatId,
    senderId: user.uid,
    recipientId: recipientUid,
    text: previewText,
    type: msgType,
    mediaUrl: forwardedMediaUrl,
    mediaStorageProvider: 'CLOUDFLARE_KV',
    createdAt: now,
    updatedAt: now,
    edited: false,
    deletedForEveryone: false,
    deliveredTo: [],
    readBy: [],
  };

  if (sourceMsg.fileName) payload.fileName = String(sourceMsg.fileName).slice(0, 256);
  if (sourceMsg.fileSizeBytes > 0) payload.fileSizeBytes = Number(sourceMsg.fileSizeBytes);
  if (sourceMsg.mimeType) payload.mimeType = String(sourceMsg.mimeType).slice(0, 128);
  if (sourceMsg.audioDurationSeconds > 0) payload.audioDurationSeconds = Number(sourceMsg.audioDurationSeconds);
  if (msgType === 'VIDEO') payload.thumbnailUrl = `${forwardedMediaUrl}_thumb`;
  if (user.email) payload.senderEmail = user.email.trim().toLowerCase();

  await setDoc(doc(db, 'chats', effectiveChatId, 'messages', newMsgId), payload);
  notifyChatMessage({
    chatId: effectiveChatId,
    messageId: newMsgId,
    recipientUid,
    senderName: (user.displayName || user.email?.split('@')[0] || 'Netchat User').slice(0, 60),
    senderPhotoUrl: user.photoURL || '',
    messageType: msgType,
    text: previewText.slice(0, 140),
  }).catch(() => { });
  return newMsgId;
}

export async function editTextMessage(chatId, msgId, newText) {
  const clean = (newText || '').trim();
  if (!clean) throw new Error('Message cannot be empty.');
  const now = Timestamp.now();
  await updateDoc(doc(db, 'chats', chatId, 'messages', msgId), {
    text: clean.slice(0, 5000),
    edited: true,
    editedAt: now,
    updatedAt: now,
  });
}

export async function deleteMessageForEveryone(chatId, msgId) {
  const now = Timestamp.now();
  await updateDoc(doc(db, 'chats', chatId, 'messages', msgId), {
    text: 'This message was deleted',
    deletedForEveryone: true,
    deletedAt: now,
    updatedAt: now,
  });

  // Refresh parent chats/{chatId} summary so home chat list never holds stale deleted text
  try {
    const q = query(
      collection(db, 'chats', chatId, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(15)
    );
    const snap = await getDocs(q);
    let newestDoc = null;
    let prevActiveDoc = null;
    snap.forEach((d) => {
      const m = d.data() || {};
      if (!newestDoc) newestDoc = { id: d.id, ...m };
      if (!prevActiveDoc && !m.deletedForEveryone) prevActiveDoc = { id: d.id, ...m };
    });

    let nextText = '';
    let nextAt = now;
    let nextSenderId = '';
    let nextType = 'TEXT';
    if (!newestDoc) {
      nextText = '';
    } else if (newestDoc.id === msgId || newestDoc.deletedForEveryone) {
      if (prevActiveDoc) {
        nextText = prevActiveDoc.type && prevActiveDoc.type !== 'TEXT'
          ? `[${String(prevActiveDoc.type).toLowerCase()}] ${prevActiveDoc.text || ''}`.trim()
          : (prevActiveDoc.text || '');
        nextAt = prevActiveDoc.createdAt || now;
        nextSenderId = prevActiveDoc.senderId || prevActiveDoc.senderUid || '';
        nextType = prevActiveDoc.type || 'TEXT';
      } else {
        nextText = '🚫 This message was deleted';
        nextAt = newestDoc.createdAt || now;
        nextSenderId = newestDoc.senderId || newestDoc.senderUid || '';
      }
    } else {
      nextText = newestDoc.text || '';
      nextAt = newestDoc.createdAt || now;
      nextSenderId = newestDoc.senderId || newestDoc.senderUid || '';
      nextType = newestDoc.type || 'TEXT';
    }
    await updateDoc(doc(db, 'chats', chatId), {
      lastMessageText: nextText.slice(0, 300),
      lastMessageAt: nextAt,
      lastSenderId: nextSenderId,
      lastMessageType: nextType,
      updatedAt: now,
    });
  } catch {
    // Fallback: mark summary cleanly as deleted tombstone
    try {
      await updateDoc(doc(db, 'chats', chatId), {
        lastMessageText: '🚫 This message was deleted',
        updatedAt: now,
      });
    } catch { }
  }
}

export async function bulkDeleteMessagesForEveryone(chatId, msgIds = []) {
  const cleanIds = [...new Set((msgIds || []).filter(Boolean))];
  if (!chatId || cleanIds.length === 0) return;
  const now = Timestamp.now();

  for (let i = 0; i < cleanIds.length; i += 400) {
    const chunk = cleanIds.slice(i, i + 400);
    const batch = writeBatch(db);
    chunk.forEach((id) => {
      batch.update(doc(db, 'chats', chatId, 'messages', id), {
        text: 'This message was deleted',
        deletedForEveryone: true,
        deletedAt: now,
        updatedAt: now,
      });
    });
    await batch.commit();
  }

  try {
    const q = query(collection(db, 'chats', chatId, 'messages'), orderBy('createdAt', 'desc'), limit(20));
    const snap = await getDocs(q);
    let newestDoc = null;
    let prevActiveDoc = null;
    snap.forEach((d) => {
      const m = d.data() || {};
      if (!newestDoc) newestDoc = { id: d.id, ...m };
      if (!prevActiveDoc && !m.deletedForEveryone) prevActiveDoc = { id: d.id, ...m };
    });
    const delSet = new Set(cleanIds);
    const nextText = !newestDoc
      ? ''
      : (delSet.has(newestDoc.id) || newestDoc.deletedForEveryone)
        ? (prevActiveDoc
          ? (prevActiveDoc.type && prevActiveDoc.type !== 'TEXT'
            ? `[${String(prevActiveDoc.type).toLowerCase()}] ${prevActiveDoc.text || ''}`.trim()
            : (prevActiveDoc.text || ''))
          : '🚫 This message was deleted')
        : (newestDoc.text || '');
    await updateDoc(doc(db, 'chats', chatId), {
      lastMessageText: nextText.slice(0, 300),
      updatedAt: now,
    });
  } catch {
    await updateDoc(doc(db, 'chats', chatId), {
      lastMessageText: '🚫 This message was deleted',
      updatedAt: now,
    }).catch(() => {});
  }
}

export async function blockPeerUser(uid, blockedUid, blockedEmail = '') {
  if (!uid || !blockedUid || uid === blockedUid) return;
  await setDoc(doc(db, 'users', uid, 'blocked', blockedUid), {
    ownerUid: uid,
    blockedUid,
    blockedEmail: String(blockedEmail || '').slice(0, 128),
    createdAt: Timestamp.now(),
  });
}

export async function unblockPeerUser(uid, blockedUid) {
  if (!uid || !blockedUid) return;
  await deleteDoc(doc(db, 'users', uid, 'blocked', blockedUid));
}

export async function listBlockedPeerUsers(uid) {
  if (!uid) return [];
  const snap = await getDocs(collection(db, 'users', uid, 'blocked'));
  const list = [];
  snap.forEach((d) => {
    const data = d.data() || {};
    list.push({
      uid: data.blockedUid || d.id,
      email: data.blockedEmail || '',
    });
  });
  return list;
}

export async function markChatMessagesRead(chatId, messages, currentUid) {
  if (!chatId || !currentUid || !Array.isArray(messages)) return;
  const maxCreatedAt = messages.reduce((mx, m) => Math.max(mx, Number(m?.createdAt || 0)), Date.now());
  try {
    const key = `nc_last_read_${currentUid}_${chatId}`;
    const prev = Number(localStorage.getItem(key) || 0);
    localStorage.setItem(key, String(Math.max(prev, maxCreatedAt)));
  } catch { }
  try {
    await updateDoc(doc(db, 'chats', chatId), {
      [`unreadCounts.${currentUid}`]: 0,
      [`lastReadBy.${currentUid}`]: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
  } catch {
    // Parent chat may not exist yet
  }
  const allowReadReceipts = getWebSettings(currentUid).readReceipts !== false;
  const unread = messages.filter(
    (m) => m.senderId !== currentUid && m.recipientId === currentUid && !(m.readBy || []).includes(currentUid)
  );
  for (const m of unread) {
    try {
      const ack = {
        deliveredTo: arrayUnion(currentUid),
        updatedAt: Timestamp.now(),
      };
      if (allowReadReceipts) ack.readBy = arrayUnion(currentUid);
      await updateDoc(doc(db, 'chats', chatId, 'messages', m.id), ack);
    } catch {
      // Ignore individual ack failures
    }
  }
}

export async function setTypingStatus(chatId, isTyping) {
  const user = auth.currentUser;
  if (!user || !chatId) return;
  try {
    await setDoc(doc(db, 'typing', `${chatId}_${user.uid}`), {
      isTyping: Boolean(isTyping),
      uid: user.uid,
      chatId,
      updatedAt: Timestamp.now(),
    });
  } catch {
    // Parent chat might not exist yet
  }
}

export function listenPeerTyping(chatId, peerUid, callback) {
  if (!chatId || !peerUid) {
    callback(false);
    return () => { };
  }
  return onSnapshot(
    doc(db, 'typing', `${chatId}_${peerUid}`),
    (snap) => {
      if (!snap.exists()) {
        callback(false);
        return;
      }
      const data = snap.data() || {};
      const updated = tsToMillis(data.updatedAt);
      const isRecent = Date.now() - updated < 6000;
      callback(Boolean(data.isTyping) && isRecent);
    },
    () => callback(false)
  );
}

/**
 * Unified real-time chat & contact manager mirroring NetchatRepository.kt.
 */
export class NetchatWebStore {
  constructor(uid, onStateChange, onNewIncomingMessage = null, onDocumentMessageSeen = null) {
    this.uid = uid;
    this.onStateChange = onStateChange;
    this.onNewIncomingMessage = onNewIncomingMessage;
    this.onDocumentMessageSeen = onDocumentMessageSeen;
    this.contactsMap = new Map(); // contactUid -> contact
    this.chatsMap = new Map(); // chatId -> chat doc
    this.messagesMap = new Map(); // chatId -> array of messages
    this.profilesMap = new Map(); // peerUid -> public_profile
    this.blockedUids = new Set(); // blocked peer UIDs
    this.clearedAtMs = Number(localStorage.getItem(`nc_cleared_at_${uid}`) || 0);
    this.activeChatId = null;

    this.unsubscribers = [];
    this.chatMsgUnsubs = new Map();
    this.profileUnsubs = new Map();
    this.initialChatSnapshotsDone = new Set();
    this.seenIncomingMsgIds = new Set();
    try {
      this.deletedForMeIds = new Set(JSON.parse(localStorage.getItem(`nc_del_me_${uid}`) || '[]'));
    } catch {
      this.deletedForMeIds = new Set();
    }
  }

  hideMessageForMe(msgId) {
    if (!msgId) return;
    this.deletedForMeIds.add(msgId);
    try {
      localStorage.setItem(`nc_del_me_${this.uid}`, JSON.stringify([...this.deletedForMeIds].slice(-300)));
    } catch { }
    this.emit();
  }

  start() {
    // 0. Blocked peers at /users/{uid}/blocked
    const unsubBlocked = onSnapshot(
      collection(db, 'users', this.uid, 'blocked'),
      (snap) => {
        const nextBlocked = new Set();
        snap.forEach((d) => {
          const data = d.data() || {};
          nextBlocked.add(data.blockedUid || d.id);
        });
        this.blockedUids = nextBlocked;
        this.emit();
      },
      () => { }
    );
    this.unsubscribers.push(unsubBlocked);

    // 1. Saved contacts at /users/{uid}/contacts
    const unsubContacts = onSnapshot(
      collection(db, 'users', this.uid, 'contacts'),
      (snapshot) => {
        const next = new Map();
        snapshot.forEach((d) => {
          const data = d.data() || {};
          const peerUid = (data.contactUid || d.id || '').trim();
          if (!peerUid || peerUid === this.uid) return;
          next.set(peerUid, {
            contactUid: peerUid,
            contactEmail: (data.contactEmail || '').toLowerCase(),
            contactName: data.contactName || data.contactEmail || 'Netchat Contact',
            isSaved: true,
          });
          this.ensureProfileListener(peerUid);
        });
        this.contactsMap = next;
        this.emit();
      },
      (err) => console.warn('[NetchatWeb] Contacts listener error:', err?.message)
    );
    this.unsubscribers.push(unsubContacts);

    // 2. Chats where user is a participant
    const chatsQuery = query(collection(db, 'chats'), where('participants', 'array-contains', this.uid));
    const unsubChats = onSnapshot(
      chatsQuery,
      (snapshot) => {
        const nextChats = new Map();
        snapshot.forEach((d) => {
          const data = d.data() || {};
          const autoDelete24h = Boolean(data.autoDelete24h);
          chatAutoDeleteCache.set(d.id, autoDelete24h);
          if (data.isGroup === true || d.id.startsWith('grp_')) {
            this.ensureMessagesListener(d.id);
            return;
          }
          const participants = Array.isArray(data.participants) ? data.participants : [];
          const peerUid = participants.find((p) => p !== this.uid);
          if (!peerUid) return;

          nextChats.set(d.id, {
            id: d.id,
            peerUid,
            participants,
            autoDelete24h,
            lastMessageText: data.lastMessageText || '',
            lastMessageAt: tsToMillis(data.lastMessageAt || data.updatedAt || data.createdAt),
            lastSenderId: data.lastSenderId || '',
          });

          this.ensureProfileListener(peerUid);
          this.ensureMessagesListener(d.id);
        });
        this.chatsMap = nextChats;
        this.emit();
      },
      (err) => console.warn('[NetchatWeb] Chats listener error:', err?.message)
    );
    this.unsubscribers.push(unsubChats);
  }

  ensureProfileListener(peerUid) {
    if (!peerUid || this.profileUnsubs.has(peerUid)) return;
    const unsub = onSnapshot(
      doc(db, 'public_profiles', peerUid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() || {};
          this.profilesMap.set(peerUid, {
            uid: peerUid,
            displayName: data.displayName || '',
            photoURL: data.useInitialsAvatar ? '' : (data.photoURL || ''),
            useInitialsAvatar: Boolean(data.useInitialsAvatar),
            bio: data.bio || data.statusMessage || '',
            isOnline: Boolean(data.isOnline),
            lastSeen: tsToMillis(data.lastSeen),
          });
          this.emit();
        }
      },
      () => { }
    );
    this.profileUnsubs.set(peerUid, unsub);
  }

  ensureMessagesListener(chatId) {
    if (!chatId || this.chatMsgUnsubs.has(chatId)) return;
    const msgQuery = query(collection(db, 'chats', chatId, 'messages'), orderBy('createdAt', 'asc'));
    const unsub = onSnapshot(
      msgQuery,
      (snapshot) => {
        const list = [];
        snapshot.forEach((d) => {
          const data = d.data() || {};
          const senderId = data.senderId || data.senderUid || '';
          const recipientId = data.recipientId || data.recipientUid || '';
          if (!senderId || !recipientId) return;

          const createdAt = tsToMillis(data.createdAt) || Date.now();
          const deliveredTo = Array.isArray(data.deliveredTo) ? data.deliveredTo : [];
          const readBy = Array.isArray(data.readBy) ? data.readBy : [];

          const rawMediaUrl =
            data.mediaUrl ||
            data.imageUrl ||
            data.videoUrl ||
            data.fileUrl ||
            data.url ||
            data.attachmentUrl ||
            null;
          let resolvedMediaUrl = rawMediaUrl;
          if (resolvedMediaUrl && resolvedMediaUrl.startsWith('https://wkxfjnpgzyujuwcjnmsv.supabase.co/functions/v1/netchat-media')) {
            resolvedMediaUrl = resolvedMediaUrl.replace(
              'https://wkxfjnpgzyujuwcjnmsv.supabase.co/functions/v1/netchat-media',
              'https://netchatx.vercel.app/api/netchat-media'
            );
          } else if (resolvedMediaUrl && resolvedMediaUrl.startsWith('/v1/media/')) {
            resolvedMediaUrl = `https://netchatx.vercel.app/api/media/${resolvedMediaUrl.slice('/v1/media/'.length)}`;
          } else if (resolvedMediaUrl && (resolvedMediaUrl.startsWith('/api/media/') || resolvedMediaUrl.startsWith('/api/netchat-media/'))) {
            resolvedMediaUrl = `https://netchatx.vercel.app${resolvedMediaUrl}`;
          }

          if (this.blockedUids.has(senderId) && senderId !== this.uid) return;
          if (this.clearedAtMs > 0 && createdAt <= this.clearedAtMs) return;
          const resolvedMsgId = data.id || d.id;
          if (this.deletedForMeIds.has(resolvedMsgId)) return;

          const expiresAt = data.expiresAt
            ? (typeof data.expiresAt === 'number' ? data.expiresAt : tsToMillis(data.expiresAt))
            : 0;
          if (expiresAt > 0 && expiresAt <= Date.now()) {
            deleteDoc(d.ref).catch(() => {});
            return;
          }

          const msgType = String(data.type || 'TEXT').toUpperCase();
          const thumbUrl = data.thumbnailUrl
            ? normalizeMediaUrl(data.thumbnailUrl)
            : (resolvedMediaUrl && msgType === 'VIDEO' ? `${resolvedMediaUrl}_thumb` : null);

          const msgObj = {
            id: data.id || d.id,
            chatId,
            senderId,
            recipientId,
            senderEmail: data.senderEmail || '',
            senderName: data.senderName || '',
            text: data.text || '',
            type: msgType,
            mediaUrl: resolvedMediaUrl,
            thumbnailUrl: thumbUrl,
            fileName: data.fileName || null,
            fileSizeBytes: data.fileSizeBytes || 0,
            audioDurationSeconds: data.audioDurationSeconds || 0,
            mimeType: data.mimeType || null,
            replyTo: data.replyTo || null,
            edited: Boolean(data.edited),
            deletedForEveryone: Boolean(data.deletedForEveryone),
            deliveredTo,
            readBy,
            createdAt,
            expiresAt,
          };
          list.push(msgObj);
          const isDocOrPdf = !msgObj.deletedForEveryone && resolvedMediaUrl && (
            msgType === 'DOCUMENT' ||
            msgType === 'FILE' ||
            String(msgObj.mimeType || '').includes('pdf') ||
            String(msgObj.fileName || '').toLowerCase().endsWith('.pdf')
          );
          if (isDocOrPdf) {
            try {
              this.onDocumentMessageSeen?.(msgObj);
            } catch { }
          }

          // Acknowledge delivery & read receipts when appropriate
          if (senderId !== this.uid && recipientId === this.uid) {
            const allowReadReceipts = getWebSettings(this.uid).readReceipts !== false;
            const needsDelivery = !deliveredTo.includes(this.uid);
            const isViewing = this.activeChatId === chatId && document.visibilityState === 'visible';
            const needsRead = allowReadReceipts && isViewing && !readBy.includes(this.uid);
            if (needsDelivery || needsRead) {
              const ack = {
                deliveredTo: arrayUnion(this.uid),
                updatedAt: Timestamp.now(),
              };
              if (needsRead) ack.readBy = arrayUnion(this.uid);
              updateDoc(d.ref, ack).catch(() => { });
            }
          }
        });

        list.sort((a, b) => a.createdAt - b.createdAt);
        if (this.activeChatId === chatId && document.visibilityState === 'visible' && list.length > 0) {
          const latestTs = list[list.length - 1].createdAt || Date.now();
          this.markLocalReadAt(chatId, latestTs);
          updateDoc(doc(db, 'chats', chatId), {
            [`unreadCounts.${this.uid}`]: 0,
            [`lastReadBy.${this.uid}`]: Timestamp.now(),
          }).catch(() => { });
        }
        this.messagesMap.set(chatId, list);
        this.emit();

        const isFirstSnapshot = !this.initialChatSnapshotsDone.has(chatId);
        if (isFirstSnapshot) {
          this.initialChatSnapshotsDone.add(chatId);
          for (const m of list) this.seenIncomingMsgIds.add(m.id);
        } else {
          for (const m of list) {
            if (!this.seenIncomingMsgIds.has(m.id)) {
              this.seenIncomingMsgIds.add(m.id);
              if (
                m.senderId !== this.uid &&
                m.recipientId === this.uid &&
                m.type === 'TEXT' &&
                !m.deletedForEveryone &&
                Date.now() - m.createdAt < 120_000
              ) {
                try {
                  this.onNewIncomingMessage?.(m);
                } catch { }
              }
            }
          }
        }
      },
      (err) => console.warn(`[NetchatWeb] Messages listener error (${chatId}):`, err?.message)
    );
    this.chatMsgUnsubs.set(chatId, unsub);
  }

  getLocalLastReadAt(chatId) {
    try {
      return Number(localStorage.getItem(`nc_last_read_${this.uid}_${chatId}`) || 0);
    } catch {
      return 0;
    }
  }

  markLocalReadAt(chatId, tsMs) {
    try {
      const key = `nc_last_read_${this.uid}_${chatId}`;
      const prev = Number(localStorage.getItem(key) || 0);
      const next = Math.max(prev, Number(tsMs || Date.now()));
      localStorage.setItem(key, String(next));
    } catch { }
  }

  setActiveChat(chatId) {
    this.activeChatId = chatId;
    if (chatId) {
      const msgs = this.messagesMap.get(chatId) || [];
      const latestTs = msgs.length > 0 ? msgs[msgs.length - 1].createdAt : Date.now();
      this.markLocalReadAt(chatId, latestTs);
      markChatMessagesRead(chatId, msgs, this.uid);
    }
    this.emit();
  }

  openPeerChat(peer) {
    const chatId = getDeterministicChatId(this.uid, peer.uid);
    if (!this.chatsMap.has(chatId)) {
      this.chatsMap.set(chatId, {
        id: chatId,
        peerUid: peer.uid,
        participants: getCanonicalParticipants(this.uid, peer.uid),
        lastMessageText: '',
        lastMessageAt: Date.now(),
        lastSenderId: '',
      });
    }
    if (!this.profilesMap.has(peer.uid)) {
      this.profilesMap.set(peer.uid, {
        uid: peer.uid,
        displayName: peer.displayName || peer.email || 'Netchat Peer',
        photoURL: peer.photoURL || '',
        isOnline: false,
        lastSeen: 0,
      });
    }
    this.ensureProfileListener(peer.uid);
    this.ensureMessagesListener(chatId);
    this.setActiveChat(chatId);
    return chatId;
  }

  getConversations() {
    const convByChatId = new Map();

    // Seed from saved contacts
    for (const [peerUid, contact] of this.contactsMap.entries()) {
      const chatId = getDeterministicChatId(this.uid, peerUid);
      const profile = this.profilesMap.get(peerUid);
      const chatMeta = this.chatsMap.get(chatId);
      const msgs = this.messagesMap.get(chatId) || [];
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
      const lastReadAt = this.getLocalLastReadAt(chatId);
      const unreadCount = msgs.filter(
        (m) => m.senderId !== this.uid && m.recipientId === this.uid && !(m.readBy || []).includes(this.uid) && (m.createdAt || 0) > lastReadAt
      ).length;

      convByChatId.set(chatId, {
        chatId,
        peerUid,
        name: contact.contactName || profile?.displayName || contact.contactEmail || 'Netchat Contact',
        email: contact.contactEmail || '',
        photoURL: profile?.photoURL || '',
        bio: profile?.bio || '',
        color: getContactColor(contact.contactName || peerUid),
        isSaved: true,
        isOnline: Boolean(profile?.isOnline),
        lastSeen: profile?.lastSeen || 0,
        lastMessageText: lastMsg ? (lastMsg.deletedForEveryone ? '🚫 This message was deleted' : lastMsg.text) : (chatMeta?.lastMessageText === 'This message was deleted' ? '🚫 This message was deleted' : (chatMeta?.lastMessageText || '')),
        lastMessageAt: lastMsg?.createdAt || chatMeta?.lastMessageAt || 0,
        lastSenderId: lastMsg?.senderId || chatMeta?.lastSenderId || '',
        lastMsgStatus: lastMsg ? this.computeStatus(lastMsg, peerUid) : null,
        unreadCount,
        autoDelete24h: Boolean(chatAutoDeleteCache.get(chatId) ?? chatMeta?.autoDelete24h),
      });
    }

    // Merge active cloud chats (including unsaved peers)
    for (const [chatId, chatMeta] of this.chatsMap.entries()) {
      if (convByChatId.has(chatId)) continue;
      const peerUid = chatMeta.peerUid;
      const profile = this.profilesMap.get(peerUid);
      const msgs = this.messagesMap.get(chatId) || [];
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
      const inferredEmail = msgs.find((m) => m.senderId === peerUid && m.senderEmail)?.senderEmail || '';
      const lastReadAt = this.getLocalLastReadAt(chatId);
      const unreadCount = msgs.filter(
        (m) => m.senderId !== this.uid && m.recipientId === this.uid && !(m.readBy || []).includes(this.uid) && (m.createdAt || 0) > lastReadAt
      ).length;

      const displayName = profile?.displayName || inferredEmail || `Peer ${peerUid.slice(0, 6)}`;
      convByChatId.set(chatId, {
        chatId,
        peerUid,
        name: displayName,
        email: inferredEmail,
        photoURL: profile?.photoURL || '',
        bio: profile?.bio || '',
        color: getContactColor(displayName || peerUid),
        isSaved: false,
        isOnline: Boolean(profile?.isOnline),
        lastSeen: profile?.lastSeen || 0,
        lastMessageText: lastMsg ? (lastMsg.deletedForEveryone ? '🚫 This message was deleted' : lastMsg.text) : (chatMeta.lastMessageText === 'This message was deleted' ? '🚫 This message was deleted' : (chatMeta.lastMessageText || '')),
        lastMessageAt: lastMsg?.createdAt || chatMeta.lastMessageAt || 0,
        lastSenderId: lastMsg?.senderId || chatMeta.lastSenderId || '',
        lastMsgStatus: lastMsg ? this.computeStatus(lastMsg, peerUid) : null,
        unreadCount,
        autoDelete24h: Boolean(chatAutoDeleteCache.get(chatId) ?? chatMeta.autoDelete24h),
      });
    }

    return Array.from(convByChatId.values()).sort((a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0));
  }

  purgeExpiredLocalMessages() {
    const now = Date.now();
    let changed = false;
    for (const [chatId, msgs] of this.messagesMap.entries()) {
      const kept = msgs.filter((m) => !m.expiresAt || m.expiresAt > now);
      if (kept.length !== msgs.length) {
        this.messagesMap.set(chatId, kept);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  computeStatus(msg, peerUid) {
    if (msg.senderId !== this.uid) return null;
    if ((msg.readBy || []).includes(peerUid)) return 'READ';
    if ((msg.deliveredTo || []).includes(peerUid)) return 'DELIVERED';
    return 'SENT';
  }

  getMessages(chatId) {
    return this.messagesMap.get(chatId) || [];
  }

  emit() {
    this.onStateChange?.({
      conversations: this.getConversations(),
      activeChatId: this.activeChatId,
      messages: this.activeChatId ? this.getMessages(this.activeChatId) : [],
    });
  }

  stop() {
    this.unsubscribers.forEach((u) => { try { u(); } catch { } });
    this.unsubscribers = [];
    this.chatMsgUnsubs.forEach((u) => { try { u(); } catch { } });
    this.chatMsgUnsubs.clear();
    this.profileUnsubs.forEach((u) => { try { u(); } catch { } });
    this.profileUnsubs.clear();
  }
}
