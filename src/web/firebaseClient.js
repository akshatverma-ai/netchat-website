import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signOut,
  onAuthStateChanged,
  updateProfile,
} from 'firebase/auth';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  Timestamp,
} from 'firebase/firestore';

// Public Firebase Web client configuration from C:\Akshat\Netchat\app\google-services.json
export const firebaseConfig = {
  apiKey: 'AIzaSyA0Gj1uP0a2FB0aj6vzfQ5-HFFY_mK_1zs',
  authDomain: 'netchat-897a7.firebaseapp.com',
  projectId: 'netchat-897a7',
  storageBucket: 'netchat-897a7.firebasestorage.app',
  messagingSenderId: '688758284511',
  appId: '1:688758284511:android:c48f7eb9289eef802e096a',
};

export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
auth.useDeviceLanguage();

let dbInstance;
try {
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch {
  dbInstance = getFirestore(app);
}
export const db = dbInstance;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function checkGoogleRedirectResult() {
  try {
    const res = await getRedirectResult(auth);
    return res?.user || null;
  } catch (err) {
    console.warn('[NetchatWeb] Redirect result notice:', err?.code || err?.message);
    return null;
  }
}

export async function signInWithGoogle() {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (err) {
    if (err?.code === 'auth/popup-blocked') {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw err;
  }
}

let recaptchaVerifier = null;
let confirmationResult = null;

export async function sendPhoneOtp(phoneNumber, containerId = 'recaptcha-container') {
  if (recaptchaVerifier) {
    try { recaptchaVerifier.clear(); } catch {}
    recaptchaVerifier = null;
  }
  recaptchaVerifier = new RecaptchaVerifier(auth, containerId, {
    size: 'invisible',
  });
  confirmationResult = await signInWithPhoneNumber(auth, phoneNumber.trim(), recaptchaVerifier);
  return true;
}

export async function verifyPhoneOtp(code) {
  if (!confirmationResult) {
    throw new Error('No active OTP session. Please request a new code.');
  }
  const cred = await confirmationResult.confirm(code.trim());
  confirmationResult = null;
  return cred.user;
}

export function observeAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

export async function getFreshIdToken() {
  const user = auth.currentUser;
  if (!user) throw new Error('User is not authenticated.');
  return user.getIdToken(false);
}

/**
 * Mirrors FirebaseAuthService.syncCurrentUserRegistration() in Android so web logins
 * strictly satisfy firestore.rules and appear cleanly to mobile contacts.
 */
export async function syncCurrentUserRegistration(user) {
  if (!user) return;
  const uid = user.uid;
  const email = user.email || '';
  const normalizedEmail = email.trim().toLowerCase();
  const now = Timestamp.now();

  const fallbackName = normalizedEmail
    ? normalizedEmail.split('@')[0].replace(/^\w/, (c) => c.toUpperCase())
    : (user.phoneNumber || 'Netchat User');
  const displayName = (user.displayName || fallbackName).trim().slice(0, 60);
  const rawHandle = normalizedEmail ? `@${normalizedEmail.split('@')[0]}` : `@user_${uid.slice(0, 6)}`;
  const handle = rawHandle.length >= 3 ? rawHandle.slice(0, 100) : rawHandle.padEnd(3, '_');
  // Check if user previously removed their DP (useInitialsAvatar = true) before touching photoURL
  let useInitialsAvatar = false;
  let existingUserDoc = null;
  try {
    const uSnap = await getDoc(doc(db, 'users', uid));
    if (uSnap.exists()) {
      existingUserDoc = uSnap.data() || {};
      useInitialsAvatar = Boolean(existingUserDoc.useInitialsAvatar) || existingUserDoc.photoURL === '';
    }
  } catch {}
  const photoURL = useInitialsAvatar
    ? ''
    : ((existingUserDoc?.photoURL || user.photoURL || '').trim().slice(0, 2048));

  // 1. Sync /email_lookup/{normalizedEmail} (verified Google email accounts)
  if (email && user.emailVerified) {
    try {
      const lookupRef = doc(db, 'email_lookup', normalizedEmail);
      const snap = await getDoc(lookupRef);
      if (!snap.exists()) {
        await setDoc(lookupRef, {
          uid,
          email,
          normalizedEmail,
          displayName,
          photoURL,
          useInitialsAvatar,
          isEmailVerified: true,
          createdAt: now,
          updatedAt: now,
        });
      } else if (snap.data()?.uid === uid) {
        await updateDoc(lookupRef, {
          displayName,
          photoURL,
          useInitialsAvatar,
          isEmailVerified: true,
          updatedAt: now,
        });
      }
    } catch (e) {
      console.warn('[NetchatWeb] email_lookup sync note:', e?.message);
    }
  }

  // 2. Sync /public_profiles/{uid}
  try {
    const publicRef = doc(db, 'public_profiles', uid);
    const snap = await getDoc(publicRef);
    if (!snap.exists()) {
      await setDoc(publicRef, {
        uid,
        displayName,
        photoURL,
        useInitialsAvatar,
        isOnline: true,
        lastSeen: now,
      });
    } else {
      await updateDoc(publicRef, {
        displayName,
        photoURL,
        useInitialsAvatar,
        isOnline: true,
        lastSeen: now,
      });
    }
  } catch (e) {
    console.warn('[NetchatWeb] public_profiles sync note:', e?.message);
  }

  // 3. Sync /users/{uid}
  try {
    const userRef = doc(db, 'users', uid);
    if (!existingUserDoc) {
      const userData = {
        uid,
        displayName,
        handle,
        statusMessage: 'Online via Netchat Web',
        identityFingerprint: `fp_${uid.slice(0, 16)}`,
        photoURL,
        useInitialsAvatar,
        createdAt: now,
        updatedAt: now,
      };
      if (email) {
        userData.email = email;
        userData.normalizedEmail = normalizedEmail;
        userData.isEmailVerified = Boolean(user.emailVerified);
      } else if (user.phoneNumber) {
        userData.phoneNumber = user.phoneNumber;
      }
      await setDoc(userRef, userData);
    } else {
      const existing = existingUserDoc;
      const updates = {
        displayName: existing.displayName || displayName,
        handle: existing.handle?.length >= 3 ? existing.handle : handle,
        statusMessage: existing.statusMessage || 'Online via Netchat Web',
        useInitialsAvatar,
        photoURL,
        updatedAt: now,
      };
      if (email && !existing.email) {
        updates.email = email;
        updates.normalizedEmail = normalizedEmail;
      }
      if (email) {
        updates.isEmailVerified = Boolean(user.emailVerified);
      }
      await updateDoc(userRef, updates);
    }
  } catch (e) {
    console.warn('[NetchatWeb] users profile sync note:', e?.message);
  }
}

export async function updatePresence(isOnline, visibility = null) {
  const user = auth.currentUser;
  if (!user) return;
  let effectiveVisibility = visibility;
  if (!effectiveVisibility) {
    try {
      const raw = localStorage.getItem(`nc_settings_v1_${user.uid}`);
      effectiveVisibility = raw ? JSON.parse(raw)?.lastSeenVisibility : 'Everyone';
    } catch {
      effectiveVisibility = 'Everyone';
    }
  }
  const publishOnline = effectiveVisibility === 'Nobody' ? false : Boolean(isOnline);
  try {
    await updateDoc(doc(db, 'public_profiles', user.uid), {
      isOnline: publishOnline,
      lastSeen: Timestamp.now(),
    });
  } catch {
    // Profile may not exist yet
  }
}

export async function applyPrivacyVisibility({ lastSeenVisibility, profilePhotoVisibility, ownPhotoUrl }) {
  const user = auth.currentUser;
  if (!user) return;
  const now = Timestamp.now();
  const updates = { lastSeen: now };
  if (lastSeenVisibility === 'Nobody') {
    updates.isOnline = false;
  } else if (lastSeenVisibility) {
    updates.isOnline = true;
  }
  if (profilePhotoVisibility === 'Nobody') {
    updates.photoURL = '';
  } else if (profilePhotoVisibility) {
    updates.photoURL = String(ownPhotoUrl ?? user.photoURL ?? '').slice(0, 2048);
  }
  try {
    await updateDoc(doc(db, 'public_profiles', user.uid), updates);
  } catch {
    // ignore if missing
  }
}

export async function signOutUser() {
  await updatePresence(false);
  await signOut(auth);
}

export async function getCurrentUserProfile() {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    const snap = await getDoc(doc(db, 'users', user.uid));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function updateCurrentUserProfile(displayName, statusMessage) {
  const user = auth.currentUser;
  if (!user) throw new Error('User is not authenticated.');
  const cleanName = String(displayName || '').trim().slice(0, 60);
  const cleanStatus = String(statusMessage || '').trim().slice(0, 140);
  if (!cleanName) throw new Error('Display name cannot be empty.');
  const now = Timestamp.now();

  await updateDoc(doc(db, 'users', user.uid), {
    displayName: cleanName,
    statusMessage: cleanStatus || 'Offline mesh ready',
    bio: cleanStatus || 'Offline mesh ready',
    updatedAt: now,
  });

  try {
    await updateDoc(doc(db, 'public_profiles', user.uid), {
      displayName: cleanName,
      statusMessage: cleanStatus || 'Offline mesh ready',
      bio: cleanStatus || 'Offline mesh ready',
      lastSeen: now,
    });
  } catch {
    // ignore if missing
  }

  await updateProfile(user, { displayName: cleanName }).catch(() => {});

  if (user.email && user.emailVerified) {
    try {
      await updateDoc(doc(db, 'email_lookup', user.email.trim().toLowerCase()), {
        displayName: cleanName,
        updatedAt: now,
      });
    } catch {
      // ignore if missing
    }
  }
  return { displayName: cleanName, statusMessage: cleanStatus || 'Offline mesh ready' };
}

export async function updateCurrentUserPhoto(photoUrl, hidePublicPhoto = false) {
  const user = auth.currentUser;
  if (!user) throw new Error('User is not authenticated.');
  const safeUrl = String(photoUrl || '').trim().slice(0, 2048);
  const useInitialsAvatar = !safeUrl;
  const now = Timestamp.now();

  await updateProfile(user, { photoURL: safeUrl || '' }).catch(() => {});
  await updateDoc(doc(db, 'users', user.uid), {
    photoURL: safeUrl,
    useInitialsAvatar,
    avatarUpdatedAt: now,
    updatedAt: now,
  });

  try {
    await updateDoc(doc(db, 'public_profiles', user.uid), {
      photoURL: hidePublicPhoto ? '' : safeUrl,
      useInitialsAvatar,
      avatarUpdatedAt: now,
      lastSeen: now,
    });
  } catch {}

  if (user.email && user.emailVerified) {
    try {
      await updateDoc(doc(db, 'email_lookup', user.email.trim().toLowerCase()), {
        photoURL: hidePublicPhoto ? '' : safeUrl,
        useInitialsAvatar,
        updatedAt: now,
      });
    } catch {}
  }
  return safeUrl;
}

export function observeCurrentUserProfile(uid, onUpdate) {
  if (!uid) return () => {};
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      if (snap.exists()) {
        onUpdate(snap.data() || null);
      }
    },
    () => {}
  );
}

export async function fetchPeerProfile(peerUid) {
  if (!peerUid) return null;
  try {
    const snap = await getDoc(doc(db, 'public_profiles', peerUid));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}
