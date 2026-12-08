import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  onSnapshot,
  Timestamp,
} from 'firebase/firestore';
import { auth, db } from './firebaseClient.js';
import { uploadProfileAvatar } from './mediaService.js';

function groupsCacheKey(uid) {
  return `nc_groups_cache_v1_${uid || 'guest'}`;
}

export function loadCachedGroups(uid) {
  try {
    const raw = localStorage.getItem(groupsCacheKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function observeUserGroups(uid, onGroups) {
  if (!uid) return () => {};
  const q = query(collection(db, 'groups'), where('memberIds', 'array-contains', uid));
  return onSnapshot(
    q,
    (snap) => {
      const list = [];
      snap.forEach((d) => {
        const data = d.data() || {};
        const memberIds = Array.isArray(data.memberIds) ? data.memberIds : [];
        const adminIds = Array.isArray(data.adminIds) ? data.adminIds : [];
        const profiles = data.memberProfiles || {};
        const members = memberIds.map((mUid) => {
          const mp = profiles[mUid] || {};
          return {
            uid: mUid,
            name: mp.name || (mUid === uid ? (auth.currentUser?.displayName || 'You') : `Peer ${mUid.slice(0, 6)}`),
            email: mp.email || '',
            photoURL: mp.photoUrl || mp.photoURL || '',
            isAdmin: adminIds.includes(mUid),
          };
        });
        const at =
          data.lastMessageAt?.toMillis?.() ||
          data.updatedAt?.toMillis?.() ||
          Date.now();
        list.push({
          id: data.id || d.id,
          name: data.name || 'Netchat Group',
          description: data.description || '',
          photoURL: data.photoURL || '',
          memberIds,
          adminIds,
          members,
          onlyAdminsCanSend: Boolean(data.onlyAdminsCanSend),
          inviteCode: data.inviteCode || d.id,
          lastMessageText: data.lastMessageText || '',
          lastSenderName: data.lastSenderName || '',
          at,
          avatarColorHex: data.avatarColorHex || '#8B5CF6',
        });
      });
      list.sort((a, b) => (b.at || 0) - (a.at || 0));
      try {
        localStorage.setItem(groupsCacheKey(uid), JSON.stringify(list));
      } catch { }
      onGroups(list);
    },
    (err) => console.warn('[NetchatWeb] Groups listener note:', err?.message)
  );
}

export async function createGroup({ name, description = '', memberConvs = [], photoFile = null, senderName = '' }) {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in required.');
  const cleanName = String(name || '').trim().slice(0, 80);
  if (!cleanName) throw new Error('Group name is required.');

  const groupId = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const myName = senderName || user.displayName || user.email?.split('@')[0] || 'You';
  const memberIds = Array.from(new Set([user.uid, ...memberConvs.map((c) => c.peerUid).filter(Boolean)]));
  const memberProfiles = {
    [user.uid]: {
      name: myName,
      email: user.email || '',
      photoUrl: user.photoURL || '',
    },
  };
  for (const c of memberConvs) {
    if (!c?.peerUid) continue;
    memberProfiles[c.peerUid] = {
      name: c.name || c.email || 'Member',
      email: c.email || '',
      photoUrl: c.photoURL || '',
    };
  }

  let photoURL = '';
  if (photoFile) {
    try {
      photoURL = await uploadProfileAvatar(photoFile);
    } catch { }
  }

  const now = Timestamp.now();
  await setDoc(doc(db, 'chats', groupId), {
    id: groupId,
    participants: memberIds,
    isGroup: true,
    groupName: cleanName,
    groupPhotoUrl: photoURL,
    createdAt: now,
    updatedAt: now,
    lastMessageAt: now,
    lastMessageText: `Group created by ${myName}`,
    lastSenderId: user.uid,
    lastSenderName: myName,
  });

  await setDoc(doc(db, 'groups', groupId), {
    id: groupId,
    name: cleanName,
    description: String(description || '').trim().slice(0, 240),
    photoURL,
    memberIds,
    adminIds: [user.uid],
    memberProfiles,
    onlyAdminsCanSend: false,
    inviteCode: groupId,
    avatarColorHex: '#8B5CF6',
    lastMessageText: `Group created by ${myName}`,
    lastSenderName: myName,
    lastMessageAt: now,
    createdAt: now,
    updatedAt: now,
  });

  return groupId;
}

export async function sendGroupTextMessage({ groupId, text, replyTo = null, senderName = '' }) {
  const user = auth.currentUser;
  const clean = String(text || '').trim();
  if (!user || !groupId || !clean) return;

  const msgId = `gmsg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const now = Timestamp.now();
  const myName = senderName || user.displayName || user.email?.split('@')[0] || 'You';
  const payload = {
    id: msgId,
    chatId: groupId,
    senderId: user.uid,
    senderName: myName,
    recipientId: groupId,
    text: clean.slice(0, 5000),
    type: 'TEXT',
    createdAt: now,
    updatedAt: now,
    edited: false,
    deletedForEveryone: false,
    deliveredTo: [],
    readBy: [],
  };
  if (replyTo?.id && replyTo?.text) {
    payload.replyTo = {
      id: replyTo.id,
      text: String(replyTo.text).slice(0, 200),
      sender: replyTo.sender || 'Member',
    };
  }
  await setDoc(doc(db, 'chats', groupId, 'messages', msgId), payload);
  await updateDoc(doc(db, 'chats', groupId), {
    lastMessageText: clean.slice(0, 500),
    lastSenderId: user.uid,
    lastSenderName: myName,
    lastMessageAt: now,
    updatedAt: now,
  });
  await updateDoc(doc(db, 'groups', groupId), {
    lastMessageText: clean.slice(0, 500),
    lastSenderName: myName,
    lastMessageAt: now,
    updatedAt: now,
  });
}

export async function updateGroupInfo(groupId, { name, description, photoFile = null }) {
  const cleanName = String(name || '').trim().slice(0, 80);
  if (!cleanName) throw new Error('Group name is required.');
  const now = Timestamp.now();
  const updates = { name: cleanName, description: String(description || '').trim().slice(0, 240), updatedAt: now };
  const chatUpdates = { groupName: cleanName, updatedAt: now };
  if (photoFile) {
    const url = await uploadProfileAvatar(photoFile);
    updates.photoURL = url;
    chatUpdates.groupPhotoUrl = url;
  }
  await updateDoc(doc(db, 'groups', groupId), updates);
  await updateDoc(doc(db, 'chats', groupId), chatUpdates);
}

export async function addGroupMembers(group, newConvs) {
  if (!group?.id || !newConvs?.length) return;
  const memberIds = Array.from(new Set([...(group.memberIds || []), ...newConvs.map((c) => c.peerUid).filter(Boolean)]));
  const memberProfiles = {};
  for (const m of group.members || []) {
    memberProfiles[m.uid] = { name: m.name, email: m.email || '', photoUrl: m.photoURL || '' };
  }
  for (const c of newConvs) {
    if (!c.peerUid) continue;
    memberProfiles[c.peerUid] = { name: c.name || c.email || 'Member', email: c.email || '', photoUrl: c.photoURL || '' };
  }
  const now = Timestamp.now();
  await updateDoc(doc(db, 'groups', group.id), { memberIds, memberProfiles, updatedAt: now });
  await updateDoc(doc(db, 'chats', group.id), { participants: memberIds, updatedAt: now });
}

export async function setGroupMemberAdmin(group, targetUid, makeAdmin) {
  const adminIds = makeAdmin
    ? Array.from(new Set([...(group.adminIds || []), targetUid]))
    : (group.adminIds || []).filter((id) => id !== targetUid);
  if (!adminIds.length) throw new Error('Group must have at least one admin.');
  await updateDoc(doc(db, 'groups', group.id), { adminIds, updatedAt: Timestamp.now() });
}

export async function removeGroupMember(group, targetUid) {
  const memberIds = (group.memberIds || []).filter((id) => id !== targetUid);
  let adminIds = (group.adminIds || []).filter((id) => id !== targetUid);
  if (!adminIds.length && memberIds.length) adminIds = [memberIds[0]];
  const now = Timestamp.now();
  await updateDoc(doc(db, 'groups', group.id), { memberIds, adminIds, updatedAt: now });
  await updateDoc(doc(db, 'chats', group.id), { participants: memberIds, updatedAt: now });
}

export async function setGroupOnlyAdminsCanSend(groupId, enabled) {
  await updateDoc(doc(db, 'groups', groupId), { onlyAdminsCanSend: Boolean(enabled), updatedAt: Timestamp.now() });
}

export async function joinGroupByInviteCode(codeOrUrl, myDisplayName = '') {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in required.');
  const cleanId = String(codeOrUrl || '').trim().split('join=').pop().split('&')[0].trim();
  if (!cleanId) throw new Error('Invalid invite code.');
  const snap = await getDoc(doc(db, 'groups', cleanId));
  if (!snap.exists()) throw new Error('Group invite not found.');
  const data = snap.data() || {};
  const memberIds = Array.isArray(data.memberIds) ? data.memberIds : [];
  if (!memberIds.includes(user.uid)) {
    const nextIds = [...memberIds, user.uid];
    const memberProfiles = { ...(data.memberProfiles || {}) };
    memberProfiles[user.uid] = {
      name: myDisplayName || user.displayName || user.email?.split('@')[0] || 'Member',
      email: user.email || '',
      photoUrl: user.photoURL || '',
    };
    const now = Timestamp.now();
    await updateDoc(doc(db, 'groups', cleanId), { memberIds: nextIds, memberProfiles, updatedAt: now });
    await updateDoc(doc(db, 'chats', cleanId), { participants: nextIds, updatedAt: now });
  }
  return cleanId;
}
