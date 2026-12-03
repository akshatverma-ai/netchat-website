import {
  observeAuth,
  checkGoogleRedirectResult,
  signInWithGoogle,
  sendPhoneOtp,
  verifyPhoneOtp,
  syncCurrentUserRegistration,
  updatePresence,
  signOutUser,
} from './firebaseClient.js';
import {
  NetchatWebStore,
  lookupUserByEmail,
  saveContact,
  sendTextMessage,
  sendMediaMessage,
  editTextMessage,
  deleteMessageForEveryone,
  setTypingStatus,
  listenPeerTyping,
} from './chatService.js';
import {
  detectMediaType,
  compressImageIfNeeded,
  convertAudioBlobToWav,
  resolveMediaDownloadUrl,
  formatFileSize,
} from './mediaService.js';
import { WebRtcCallController } from './webrtcCallService.js';

const rootEl = document.getElementById('netchatWebRoot');
const mediaPickerInput = document.getElementById('mediaPickerInput');
const docPickerInput = document.getElementById('docPickerInput');
const toastEl = document.getElementById('webToast');

let currentUser = null;
let store = null;
let callController = null;
let typingUnsub = null;
let typingTimeout = null;

let appState = {
  conversations: [],
  activeChatId: null,
  messages: [],
  filter: 'all', // 'all' | 'unread'
  searchQuery: '',
  isPeerTyping: false,
  replyTo: null,
  uploadProgress: null,
  call: { state: 'IDLE', session: null, isMuted: false, isVideoOff: false, durationSec: 0, hasRemoteVideo: false },
};

const resolvedMediaUrls = new Map();
let deferredPwaPrompt = null;
let mediaRecorder = null;
let recordedChunks = [];
let recordTimerInterval = null;
let recordSeconds = 0;

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastEl._timer);
  toastEl._timer = setTimeout(() => toastEl.classList.remove('show'), 3200);
}

function formatTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDateLabel(ms) {
  const d = new Date(ms);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatDuration(sec = 0) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function logoSvg(size = 34) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 36 36" fill="none">
      <circle cx="13" cy="12" r="8.2" fill="#06B6D4" fill-opacity="0.88" />
      <circle cx="22.5" cy="12" r="8.2" fill="#EC4899" fill-opacity="0.88" />
      <circle cx="13" cy="22" r="8.2" fill="#8B5CF6" fill-opacity="0.88" />
      <circle cx="22.5" cy="22" r="7.2" fill="#10B981" fill-opacity="0.90" />
    </svg>
  `;
}

// Register PWA Service Worker & Capture Install Prompt
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPwaPrompt = e;
  document.querySelectorAll('[data-pwa-install]').forEach((btn) => {
    btn.style.display = 'inline-flex';
  });
});

async function triggerPwaInstall() {
  if (!deferredPwaPrompt) return;
  deferredPwaPrompt.prompt();
  const res = await deferredPwaPrompt.userChoice.catch(() => null);
  if (res?.outcome === 'accepted') {
    showToast('Installing Netchat desktop app...');
    document.querySelectorAll('[data-pwa-install]').forEach((btn) => {
      btn.style.display = 'none';
    });
  }
  deferredPwaPrompt = null;
}

/* ================= AUTH VIEW ================= */
function renderAuthView() {
  rootEl.innerHTML = `
    <div class="nc-auth-shell">
      <div class="nc-auth-card">
        <div class="nc-auth-logo-ring">${logoSvg(56)}</div>
        <h1>Netchat</h1>
        <p class="nc-auth-sub">Decentralized Peer-to-Peer &amp; Mesh Messenger — synced with your Google or Phone account.</p>

        <button type="button" id="googleSignInBtn" class="nc-btn-google">
          <svg width="20" height="20" viewBox="0 0 48 48">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
          </svg>
          <span>Continue with Google</span>
        </button>

        <div class="nc-auth-divider">or Phone OTP (legacy accounts)</div>

        <div class="nc-phone-box" id="phoneAuthBox">
          <div style="display:flex; gap:8px;">
            <input type="tel" id="phoneNumberInput" class="nc-input" placeholder="+91 9876543210">
            <button type="button" id="sendOtpBtn" class="nc-btn-secondary" style="flex-shrink:0;">Send OTP</button>
          </div>
          <div id="otpVerifyRow" style="display:none; gap:8px;">
            <input type="text" id="otpCodeInput" class="nc-input" placeholder="6-digit OTP" maxlength="6">
            <button type="button" id="verifyOtpBtn" class="nc-btn-primary" style="flex-shrink:0;">Verify</button>
          </div>
        </div>

        <div id="authErrorBox" class="nc-auth-error" style="display:none;"></div>

        <div class="nc-auth-links">
          <a href="/">← Back to APK Download</a>
          <button type="button" data-pwa-install id="authInstallBtn" class="nc-btn-secondary" style="display:${deferredPwaPrompt ? 'inline-flex' : 'none'}; padding:6px 12px; font-size:12px;">Install Desktop App</button>
        </div>
      </div>
    </div>
  `;

  const errBox = document.getElementById('authErrorBox');
  const setErr = (msg) => {
    if (!errBox) return;
    if (!msg) {
      errBox.style.display = 'none';
      errBox.textContent = '';
    } else {
      errBox.style.display = 'block';
      errBox.textContent = msg;
    }
  };

  document.getElementById('authInstallBtn')?.addEventListener('click', triggerPwaInstall);

  const googleBtn = document.getElementById('googleSignInBtn');
  googleBtn?.addEventListener('click', async () => {
    setErr('');
    googleBtn.disabled = true;
    try {
      await signInWithGoogle();
    } catch (err) {
      googleBtn.disabled = false;
      if (err?.code === 'auth/unauthorized-domain') {
        setErr(`Domain '${window.location.hostname}' must be added under Firebase Console -> Authentication -> Settings -> Authorized domains.`);
      } else if (err?.code !== 'auth/popup-closed-by-user') {
        setErr(err?.message || 'Google sign-in failed.');
      }
    }
  });

  document.getElementById('sendOtpBtn')?.addEventListener('click', async () => {
    const phone = document.getElementById('phoneNumberInput')?.value || '';
    if (!phone.trim()) {
      setErr('Enter your phone number with country code (e.g. +91...).');
      return;
    }
    setErr('');
    try {
      await sendPhoneOtp(phone);
      const row = document.getElementById('otpVerifyRow');
      if (row) row.style.display = 'flex';
      showToast('Verification OTP sent.');
    } catch (err) {
      setErr(err?.message || 'Failed to send OTP.');
    }
  });

  document.getElementById('verifyOtpBtn')?.addEventListener('click', async () => {
    const code = document.getElementById('otpCodeInput')?.value || '';
    setErr('');
    try {
      await verifyPhoneOtp(code);
    } catch (err) {
      setErr(err?.message || 'Invalid OTP code.');
    }
  });
}

/* ================= WORKSPACE SHELL ================= */
function renderWorkspaceSkeleton() {
  const name = currentUser.displayName || currentUser.email?.split('@')[0] || currentUser.phoneNumber || 'You';
  const email = currentUser.email || currentUser.phoneNumber || '';
  const avatarHtml = currentUser.photoURL
    ? `<img src="${escapeHtml(currentUser.photoURL)}" alt="${escapeHtml(name)}">`
    : escapeHtml((name[0] || 'U').toUpperCase());

  rootEl.innerHTML = `
    <div id="ncAppShell" class="nc-app-shell">
      <nav class="nc-nav-rail" aria-label="Netchat Navigation">
        <div class="nc-rail-top">
          <a href="/" class="nc-rail-logo" title="Netchat Landing Page">${logoSvg(24)}</a>
          <div class="nc-rail-items">
            <button type="button" class="nc-rail-btn active" title="Chats">
              <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
              </svg>
            </button>
            <button type="button" class="nc-rail-btn" id="railNewChatBtn" title="New Chat (Search Gmail)">
              <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
                <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
              </svg>
            </button>
            <a href="/" class="nc-rail-btn" title="Download Android APK">
              <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
            </a>
          </div>
        </div>
        <div class="nc-rail-bottom">
          <div class="nc-avatar-wrap" title="${escapeHtml(name)}">
            <div class="nc-avatar" style="width:36px; height:36px; font-size:13px; background: linear-gradient(135deg, #8B5CF6, #EC4899);">
              ${avatarHtml}
            </div>
            <span class="nc-online-dot" style="width:10px; height:10px;"></span>
          </div>
        </div>
      </nav>

      <aside class="nc-sidebar">
        <div class="nc-sidebar-header">
          <div class="nc-sidebar-title-wrap">
            <div class="nc-avatar-wrap">
              <div class="nc-avatar" style="width:40px; height:40px; font-size:15px; background: linear-gradient(135deg, #8B5CF6, #EC4899);">
                ${avatarHtml}
              </div>
              <span class="nc-online-dot" style="width:11px; height:11px;"></span>
            </div>
            <div style="min-width:0;">
              <div class="nc-chats-heading">Chats</div>
              <div class="nc-me-sub">${escapeHtml(email || name)}</div>
            </div>
          </div>

          <div class="nc-icon-actions">
            <button type="button" class="nc-fab-btn" id="newChatBtn" title="New Chat (Search Gmail)">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24">
                <path d="M12 5v14M5 12h14"/>
              </svg>
            </button>
            <button type="button" class="nc-icon-btn" data-pwa-install id="sidebarInstallBtn" title="Install Netchat Desktop App" style="display:${deferredPwaPrompt ? 'inline-flex' : 'none'};">
              <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M12 3v12"/><polyline points="7 10 12 15 17 10"/><rect x="3" y="17" width="18" height="4" rx="1"/>
              </svg>
            </button>
            <button type="button" class="nc-icon-btn" id="logoutBtn" title="Sign Out">
              <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
              </svg>
            </button>
          </div>
        </div>

        <div class="nc-sidebar-tools">
          <div class="nc-search-wrap">
            <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
            <input type="text" id="chatSearchInput" class="nc-search-input" placeholder="Search conversations...">
          </div>
          <div class="nc-filter-tabs">
            <button type="button" class="nc-tab-pill active" data-filter="all">All</button>
            <button type="button" class="nc-tab-pill" data-filter="unread">Unread</button>
          </div>
        </div>

        <div id="chatListEl" class="nc-chat-list"></div>

        <div class="nc-sidebar-footer">
          <a href="/">Download Android APK</a>
          <span>Netchat • v1.2.2</span>
        </div>
      </aside>

      <main id="mainPaneEl" class="nc-main-pane">
        <div id="welcomePane" class="nc-welcome-pane">
          <div class="nc-auth-logo-ring" style="width:82px; height:82px; margin-bottom:12px;">${logoSvg(50)}</div>
          <h2>Netchat</h2>
          <p>Real-time messaging, encrypted media via Supabase Storage, and browser-to-mobile WebRTC voice &amp; video calling — synced directly with your Android account.</p>
          <button type="button" id="welcomeNewChatBtn" class="nc-btn-primary">Start or Search Chat by Gmail</button>
        </div>

        <div id="activeChatShell" style="display:none; flex-direction:column; height:100%; min-height:0;">
          <header class="nc-chat-header">
            <div class="nc-chat-header-left">
              <button type="button" id="mobileBackBtn" class="nc-icon-btn nc-mobile-back" aria-label="Back to chats">
                <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                  <polyline points="15 18 9 12 15 6"/>
                </svg>
              </button>
              <div class="nc-avatar-wrap">
                <div id="peerHeaderAvatar" class="nc-avatar" style="width:40px; height:40px; font-size:15px;"></div>
              </div>
              <div style="min-width:0;">
                <div id="peerHeaderName" class="nc-me-name">Contact</div>
                <div id="peerHeaderStatus" class="nc-peer-status">Offline</div>
              </div>
            </div>

            <div class="nc-icon-actions">
              <button type="button" id="savePeerBtn" class="nc-unsaved-pill" style="display:none;">+ Save Contact</button>
              <button type="button" id="voiceCallBtn" class="nc-icon-btn" title="Voice Call">
                <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
                </svg>
              </button>
              <button type="button" id="videoCallBtn" class="nc-icon-btn" title="Video Call">
                <svg width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
                  <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
                </svg>
              </button>
            </div>
          </header>

          <div id="messagesArea" class="nc-messages-area"></div>

          <div id="uploadBar" class="nc-upload-bar" style="display:none;">
            <span id="uploadBarLabel">Uploading media...</span>
            <span id="uploadBarPct">0%</span>
          </div>

          <div id="replyBanner" class="nc-reply-banner" style="display:none;">
            <div>
              <strong id="replyBannerSender" style="color:var(--nc-purple);">Replying</strong>
              <div id="replyBannerText" style="color:var(--nc-text-dim);"></div>
            </div>
            <button type="button" id="cancelReplyBtn" class="nc-icon-btn" style="width:28px; height:28px;">✕</button>
          </div>

          <div class="nc-composer">
            <button type="button" id="attachMediaBtn" class="nc-icon-btn" title="Send Photo or Video">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>
              </svg>
            </button>
            <button type="button" id="attachDocBtn" class="nc-icon-btn" title="Send PDF or Document">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
              </svg>
            </button>

            <div id="recordingPill" class="nc-recording-pill" style="display:none;">
              <span><span class="nc-rec-dot"></span>Recording voice note <strong id="recTimerLabel">00:00</strong></span>
              <div style="display:flex; gap:8px;">
                <button type="button" id="cancelVoiceBtn" class="nc-btn-secondary" style="padding:4px 10px; font-size:12px;">Cancel</button>
                <button type="button" id="sendVoiceBtn" class="nc-btn-primary" style="padding:4px 12px; font-size:12px;">Send</button>
              </div>
            </div>

            <textarea id="composerInput" class="nc-composer-input" rows="1" placeholder="Type a message..."></textarea>

            <button type="button" id="micBtn" class="nc-icon-btn" title="Record Voice Note">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>
              </svg>
            </button>

            <button type="button" id="sendMsgBtn" class="nc-send-btn" title="Send">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            </button>
          </div>
        </div>
      </main>
    </div>

    <!-- New Chat / Gmail Lookup Modal -->
    <div id="newChatModal" class="nc-modal-backdrop" style="display:none;">
      <div class="nc-modal">
        <h3>Start New Chat</h3>
        <p>Enter a contact's verified Netchat Gmail address to look them up securely and start chatting or calling.</p>
        <div style="display:flex; gap:8px; margin-bottom:12px;">
          <input type="email" id="lookupEmailInput" class="nc-input" placeholder="friend@gmail.com">
          <button type="button" id="lookupEmailBtn" class="nc-btn-primary" style="flex-shrink:0;">Search</button>
        </div>
        <div id="lookupResultBox" style="margin-bottom:14px;"></div>
        <div style="display:flex; justify-content:flex-end;">
          <button type="button" id="closeNewChatModalBtn" class="nc-btn-secondary">Close</button>
        </div>
      </div>
    </div>

    <!-- Image Lightbox -->
    <div id="webImageModal" class="nc-modal-backdrop" style="display:none;">
      <div style="position:relative; max-width:92vw; max-height:90vh;">
        <button type="button" id="closeImgModalBtn" class="nc-icon-btn" style="position:absolute; top:-42px; right:0; background:rgba(255,255,255,0.14); color:#fff;">✕</button>
        <img id="webImagePreview" src="" alt="Preview" style="max-width:90vw; max-height:86vh; border-radius:16px; display:block;">
      </div>
    </div>

    <!-- Incoming Call Modal (IncomingCallDialog.kt) -->
    <div id="incomingCallModal" class="nc-modal-backdrop" style="display:none;">
      <div class="nc-modal" style="text-align:center;">
        <div class="nc-call-halo" style="display:inline-block; margin-bottom:10px;">
          <div id="incomingCallAvatar" class="nc-avatar" style="width:76px; height:76px; font-size:28px; margin:0 auto; background:var(--nc-grad-primary);"></div>
        </div>
        <h3 id="incomingCallName">Incoming Call</h3>
        <p id="incomingCallSubtitle">Incoming Voice Call...</p>
        <div style="display:flex; justify-content:center; gap:28px; margin-top:20px;">
          <button type="button" id="declineCallBtn" class="nc-call-btn danger" title="Decline">
            <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/>
              <line x1="23" y1="1" x2="1" y2="23"/>
            </svg>
          </button>
          <button type="button" id="acceptCallBtn" class="nc-call-btn accept" title="Accept">
            <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
            </svg>
          </button>
        </div>
      </div>
    </div>

    <!-- Active Call Overlay (CallScreen.kt Pastel Glass UI) -->
    <div id="activeCallOverlay" class="nc-call-overlay" style="display:none;">
      <div class="nc-call-top-pill">
        <h2 id="activeCallPeerName">Contact</h2>
        <div id="activeCallStatusLabel" style="font-size:13.5px; color:var(--nc-purple); font-weight:600; margin-top:2px;">Calling...</div>
      </div>

      <div class="nc-call-stage">
        <video id="callRemoteVideo" class="nc-remote-video" autoplay playsinline></video>
        <video id="callLocalVideo" class="nc-local-pip" autoplay playsinline muted></video>
        <audio id="callRemoteAudio" autoplay></audio>

        <div id="callAvatarFallback" class="nc-call-avatar-stage">
          <div class="nc-call-halo">
            <div id="activeCallAvatar" class="nc-avatar" style="width:104px; height:104px; font-size:36px; background:var(--nc-grad-primary);"></div>
          </div>
          <div style="color:var(--nc-text-dim); font-size:14px; font-weight:500;" id="activeCallCenterHint">Encrypted WebRTC P2P Audio</div>
        </div>
      </div>

      <div class="nc-call-controls">
        <button type="button" id="callMuteBtn" class="nc-call-btn" title="Mute / Unmute">
          <svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
          </svg>
        </button>
        <button type="button" id="callVideoBtn" class="nc-call-btn" title="Toggle Camera">
          <svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
          </svg>
        </button>
        <button type="button" id="callEndBtn" class="nc-call-btn danger" title="End Call">
          <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
            <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/>
            <line x1="23" y1="1" x2="1" y2="23"/>
          </svg>
        </button>
      </div>
    </div>
  `;

  bindWorkspaceEvents();
}

function bindWorkspaceEvents() {
  document.getElementById('sidebarInstallBtn')?.addEventListener('click', triggerPwaInstall);
  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    await signOutUser();
  });

  document.getElementById('chatSearchInput')?.addEventListener('input', (e) => {
    appState.searchQuery = e.target.value || '';
    renderChatList();
  });

  document.querySelectorAll('.nc-tab-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nc-tab-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      appState.filter = btn.dataset.filter || 'all';
      renderChatList();
    });
  });

  const openNewChat = () => {
    const modal = document.getElementById('newChatModal');
    if (modal) modal.style.display = 'flex';
    document.getElementById('lookupEmailInput')?.focus();
  };
  document.getElementById('newChatBtn')?.addEventListener('click', openNewChat);
  document.getElementById('railNewChatBtn')?.addEventListener('click', openNewChat);
  document.getElementById('welcomeNewChatBtn')?.addEventListener('click', openNewChat);
  document.getElementById('closeNewChatModalBtn')?.addEventListener('click', () => {
    const modal = document.getElementById('newChatModal');
    if (modal) modal.style.display = 'none';
  });

  const runLookup = async () => {
    const email = document.getElementById('lookupEmailInput')?.value || '';
    const box = document.getElementById('lookupResultBox');
    if (!box) return;
    box.innerHTML = '<div style="font-size:13px; color:var(--nc-text-dim);">Searching Netchat directory...</div>';
    try {
      const peer = await lookupUserByEmail(email);
      if (!peer) {
        box.innerHTML = '<div class="nc-auth-error">No registered Netchat account found for this Gmail address.</div>';
        return;
      }
      box.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:12px; border-radius:16px; background:var(--nc-glass-white); border:1px solid var(--nc-glass-border);">
          <div style="min-width:0;">
            <div style="font-weight:700; font-size:14.5px;">${escapeHtml(peer.displayName)}</div>
            <div style="font-size:12px; color:var(--nc-text-dim);">${escapeHtml(peer.email)}</div>
          </div>
          <div style="display:flex; gap:6px;">
            <button type="button" id="startDirectChatBtn" class="nc-btn-secondary">Message</button>
            <button type="button" id="saveAndChatBtn" class="nc-btn-primary" style="padding:8px 12px; font-size:12.5px;">Save &amp; Chat</button>
          </div>
        </div>
      `;
      document.getElementById('startDirectChatBtn')?.addEventListener('click', () => {
        store?.openPeerChat(peer);
        document.getElementById('newChatModal').style.display = 'none';
        openChatInUi(store.activeChatId);
      });
      document.getElementById('saveAndChatBtn')?.addEventListener('click', async () => {
        try {
          await saveContact(peer.uid, peer.email, peer.displayName);
          store?.openPeerChat(peer);
          document.getElementById('newChatModal').style.display = 'none';
          openChatInUi(store.activeChatId);
          showToast('Contact saved & synced');
        } catch (err) {
          showToast(err?.message || 'Failed saving contact');
        }
      });
    } catch (err) {
      box.innerHTML = `<div class="nc-auth-error">${escapeHtml(err?.message || 'Lookup failed')}</div>`;
    }
  };
  document.getElementById('lookupEmailBtn')?.addEventListener('click', runLookup);
  document.getElementById('lookupEmailInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runLookup();
  });

  document.getElementById('mobileBackBtn')?.addEventListener('click', () => {
    document.getElementById('ncAppShell')?.classList.remove('chat-open');
    store?.setActiveChat(null);
  });

  document.getElementById('closeImgModalBtn')?.addEventListener('click', () => {
    document.getElementById('webImageModal').style.display = 'none';
  });
  document.getElementById('webImageModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'webImageModal') e.target.style.display = 'none';
  });

  // Composer Send & Typing
  const inputEl = document.getElementById('composerInput');
  const sendText = async () => {
    const activeConv = getActiveConversation();
    if (!activeConv || !inputEl) return;
    const text = inputEl.value.trim();
    if (!text) return;

    const replyTo = appState.replyTo;
    appState.replyTo = null;
    renderReplyBanner();

    inputEl.value = '';
    inputEl.style.height = 'auto';
    setTypingStatus(activeConv.chatId, false);

    try {
      await sendTextMessage({
        chatId: activeConv.chatId,
        recipientUid: activeConv.peerUid,
        text,
        replyTo,
      });
    } catch (err) {
      showToast(err?.message || 'Failed to send message');
      inputEl.value = text;
    }
  };

  document.getElementById('sendMsgBtn')?.addEventListener('click', sendText);
  inputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendText();
    }
  });
  inputEl?.addEventListener('input', () => {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(120, inputEl.scrollHeight)}px`;
    const activeConv = getActiveConversation();
    if (activeConv) {
      setTypingStatus(activeConv.chatId, inputEl.value.trim().length > 0);
      clearTimeout(typingTimeout);
      typingTimeout = setTimeout(() => setTypingStatus(activeConv.chatId, false), 3000);
    }
  });

  document.getElementById('cancelReplyBtn')?.addEventListener('click', () => {
    appState.replyTo = null;
    renderReplyBanner();
  });

  // Media & Document Attachments
  document.getElementById('attachMediaBtn')?.addEventListener('click', () => mediaPickerInput?.click());
  document.getElementById('attachDocBtn')?.addEventListener('click', () => docPickerInput?.click());

  mediaPickerInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await handleFileUpload(file);
  });
  docPickerInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await handleFileUpload(file, 'DOCUMENT');
  });

  // Drag & Drop media onto active chat
  const mainPane = document.getElementById('mainPaneEl');
  mainPane?.addEventListener('dragover', (e) => e.preventDefault());
  mainPane?.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file && getActiveConversation()) {
      await handleFileUpload(file);
    }
  });

  // Voice Note Recording
  document.getElementById('micBtn')?.addEventListener('click', startVoiceRecording);
  document.getElementById('cancelVoiceBtn')?.addEventListener('click', () => stopVoiceRecording(false));
  document.getElementById('sendVoiceBtn')?.addEventListener('click', () => stopVoiceRecording(true));

  // Save unsaved peer
  document.getElementById('savePeerBtn')?.addEventListener('click', async () => {
    const conv = getActiveConversation();
    if (!conv) return;
    const customName = window.prompt('Save contact name:', conv.name || conv.email || '')?.trim();
    if (!customName) return;
    try {
      await saveContact(conv.peerUid, conv.email, customName);
      showToast(`Saved ${customName}`);
    } catch (err) {
      showToast(err?.message || 'Could not save contact');
    }
  });

  // WebRTC Calling Buttons
  document.getElementById('voiceCallBtn')?.addEventListener('click', () => initiateWebRtcCall(false));
  document.getElementById('videoCallBtn')?.addEventListener('click', () => initiateWebRtcCall(true));
  document.getElementById('acceptCallBtn')?.addEventListener('click', async () => {
    try {
      await callController?.acceptIncomingCall();
    } catch (err) {
      showToast(err?.message || 'Could not access microphone/camera');
    }
  });
  document.getElementById('declineCallBtn')?.addEventListener('click', () => callController?.rejectIncomingCall());
  document.getElementById('callEndBtn')?.addEventListener('click', () => callController?.endCall());
  document.getElementById('callMuteBtn')?.addEventListener('click', () => callController?.toggleMute());
  document.getElementById('callVideoBtn')?.addEventListener('click', () => callController?.toggleVideo());

  // Attach call media elements
  callController?.attachMediaElements({
    localVideoEl: document.getElementById('callLocalVideo'),
    remoteVideoEl: document.getElementById('callRemoteVideo'),
    remoteAudioEl: document.getElementById('callRemoteAudio'),
  });
}

async function handleFileUpload(rawFile, forcedType = null) {
  const conv = getActiveConversation();
  if (!conv) return;
  const mediaType = forcedType || detectMediaType(rawFile);
  const uploadBar = document.getElementById('uploadBar');
  const uploadLabel = document.getElementById('uploadBarLabel');
  const uploadPct = document.getElementById('uploadBarPct');

  let fileToUpload = rawFile;
  if (mediaType === 'IMAGE') {
    fileToUpload = await compressImageIfNeeded(rawFile);
  }

  if (uploadBar) uploadBar.style.display = 'flex';
  if (uploadLabel) uploadLabel.textContent = `Uploading ${fileToUpload.name}...`;
  if (uploadPct) uploadPct.textContent = '0%';

  try {
    await sendMediaMessage({
      recipientUid: conv.peerUid,
      file: fileToUpload,
      mediaType,
      replyTo: appState.replyTo,
      onProgress: (pct) => {
        if (uploadPct) uploadPct.textContent = `${pct}%`;
      },
    });
    appState.replyTo = null;
    renderReplyBanner();
  } catch (err) {
    showToast(err?.message || 'Media upload failed');
  } finally {
    if (uploadBar) uploadBar.style.display = 'none';
  }
}

async function startVoiceRecording() {
  if (!getActiveConversation()) return;
  if (mediaRecorder) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    recordSeconds = 0;
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };
    mediaRecorder.start();

    document.getElementById('composerInput').style.display = 'none';
    document.getElementById('micBtn').style.display = 'none';
    document.getElementById('sendMsgBtn').style.display = 'none';
    document.getElementById('recordingPill').style.display = 'flex';
    document.getElementById('recTimerLabel').textContent = '00:00';

    recordTimerInterval = setInterval(() => {
      recordSeconds++;
      const label = document.getElementById('recTimerLabel');
      if (label) label.textContent = formatDuration(recordSeconds);
    }, 1000);
  } catch (err) {
    showToast(err?.message || 'Microphone permission denied');
  }
}

async function stopVoiceRecording(shouldSend) {
  if (!mediaRecorder) return;
  const recorder = mediaRecorder;
  const duration = recordSeconds;
  mediaRecorder = null;
  clearInterval(recordTimerInterval);

  document.getElementById('recordingPill').style.display = 'none';
  document.getElementById('composerInput').style.display = 'block';
  document.getElementById('micBtn').style.display = 'inline-flex';
  document.getElementById('sendMsgBtn').style.display = 'inline-flex';

  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });
  recorder.stop();
  recorder.stream.getTracks().forEach((t) => t.stop());
  await stopped;

  if (!shouldSend || recordedChunks.length === 0) return;

  const conv = getActiveConversation();
  if (!conv) return;

  try {
    const rawBlob = new Blob(recordedChunks, { type: recorder.mimeType || 'audio/webm' });
    const wavFile = await convertAudioBlobToWav(rawBlob);
    await handleFileUploadWithVoiceDuration(conv.peerUid, wavFile, duration);
  } catch (err) {
    showToast(err?.message || 'Failed to encode voice message');
  }
}

async function handleFileUploadWithVoiceDuration(recipientUid, wavFile, durationSeconds) {
  const uploadBar = document.getElementById('uploadBar');
  const uploadLabel = document.getElementById('uploadBarLabel');
  const uploadPct = document.getElementById('uploadBarPct');
  if (uploadBar) uploadBar.style.display = 'flex';
  if (uploadLabel) uploadLabel.textContent = 'Uploading voice note...';

  try {
    await sendMediaMessage({
      recipientUid,
      file: wavFile,
      mediaType: 'VOICE',
      durationSeconds,
      onProgress: (pct) => {
        if (uploadPct) uploadPct.textContent = `${pct}%`;
      },
    });
  } catch (err) {
    showToast(err?.message || 'Voice upload failed');
  } finally {
    if (uploadBar) uploadBar.style.display = 'none';
  }
}

async function initiateWebRtcCall(isVideo) {
  const conv = getActiveConversation();
  if (!conv || !callController) return;
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  try {
    await callController.startOutgoingCall({
      peerUid: conv.peerUid,
      peerName: conv.name,
      peerEmail: conv.email,
      isVideo,
    });
  } catch (err) {
    showToast(err?.message || 'Could not start call');
  }
}

function getActiveConversation() {
  if (!appState.activeChatId) return null;
  return appState.conversations.find((c) => c.chatId === appState.activeChatId) || null;
}

function openChatInUi(chatId) {
  store?.setActiveChat(chatId);
  document.getElementById('ncAppShell')?.classList.add('chat-open');

  if (typingUnsub) {
    typingUnsub();
    typingUnsub = null;
  }
  const conv = appState.conversations.find((c) => c.chatId === chatId);
  if (conv) {
    typingUnsub = listenPeerTyping(chatId, conv.peerUid, (isTyping) => {
      appState.isPeerTyping = isTyping;
      renderActiveChatHeader();
    });
  }
  renderChatList();
  renderActiveChatShell();
}

function renderChatList() {
  const listEl = document.getElementById('chatListEl');
  if (!listEl) return;

  const q = appState.searchQuery.trim().toLowerCase();
  const filtered = appState.conversations.filter((c) => {
    if (appState.filter === 'unread' && c.unreadCount <= 0) return false;
    if (!q) return true;
    return (
      (c.name || '').toLowerCase().includes(q) ||
      (c.email || '').toLowerCase().includes(q) ||
      (c.lastMessageText || '').toLowerCase().includes(q)
    );
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div style="padding:36px 20px; text-align:center; color:var(--nc-text-muted); font-size:13px;">
        ${appState.conversations.length === 0 ? 'No conversations yet. Click + above to search a contact by Gmail.' : 'No matching conversations.'}
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((c) => {
      const isActive = c.chatId === appState.activeChatId;
      const avatarContent = c.photoURL
        ? `<img src="${escapeHtml(c.photoURL)}" alt="${escapeHtml(c.name)}">`
        : escapeHtml((c.name?.[0] || 'U').toUpperCase());
      const tickColor = isActive
        ? (c.lastMsgStatus === 'READ' ? '#7DD3FC' : 'rgba(255,255,255,0.85)')
        : (c.lastMsgStatus === 'READ' ? '#06B6D4' : 'var(--nc-text-muted)');
      const tickHtml =
        c.lastSenderId === currentUser?.uid && c.lastMsgStatus
          ? `<span style="font-size:11px; margin-right:4px; color:${tickColor};">${c.lastMsgStatus === 'SENT' ? '✓' : '✓✓'}</span>`
          : '';
      return `
        <div class="nc-chat-item ${isActive ? 'active' : ''}" data-chat-id="${escapeHtml(c.chatId)}">
          <div class="nc-avatar" style="background:${escapeHtml(c.color)};">
            ${avatarContent}
            ${c.isOnline ? '<span class="nc-online-dot"></span>' : ''}
          </div>
          <div class="nc-chat-meta">
            <div class="nc-chat-top">
              <div class="nc-chat-name">${escapeHtml(c.name)}</div>
              <div class="nc-chat-time">${formatTime(c.lastMessageAt)}</div>
            </div>
            <div class="nc-chat-bottom">
              <div class="nc-chat-preview">${tickHtml}${escapeHtml(c.lastMessageText || c.email || 'Tap to chat')}</div>
              ${c.unreadCount > 0 ? `<span class="nc-unread-badge">${c.unreadCount}</span>` : ''}
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('.nc-chat-item').forEach((item) => {
    item.addEventListener('click', () => {
      openChatInUi(item.dataset.chatId);
    });
  });
}

function renderActiveChatHeader() {
  const conv = getActiveConversation();
  if (!conv) return;
  const avatarEl = document.getElementById('peerHeaderAvatar');
  const nameEl = document.getElementById('peerHeaderName');
  const statusEl = document.getElementById('peerHeaderStatus');
  const saveBtn = document.getElementById('savePeerBtn');

  if (avatarEl) {
    avatarEl.style.background = conv.color;
    avatarEl.innerHTML =
      (conv.photoURL
        ? `<img src="${escapeHtml(conv.photoURL)}" alt="${escapeHtml(conv.name)}">`
        : escapeHtml((conv.name?.[0] || 'U').toUpperCase())) +
      (conv.isOnline ? '<span class="nc-online-dot"></span>' : '');
  }
  if (nameEl) nameEl.textContent = conv.name;
  if (saveBtn) saveBtn.style.display = conv.isSaved ? 'none' : 'inline-flex';
  if (statusEl) {
    statusEl.className = 'nc-peer-status';
    if (appState.isPeerTyping) {
      statusEl.classList.add('typing');
      statusEl.textContent = 'typing...';
    } else if (conv.isOnline) {
      statusEl.classList.add('online');
      statusEl.textContent = 'Online';
    } else if (conv.lastSeen) {
      statusEl.textContent = `Last seen ${formatTime(conv.lastSeen)}`;
    } else {
      statusEl.textContent = conv.email || 'Offline';
    }
  }
}

function renderReplyBanner() {
  const banner = document.getElementById('replyBanner');
  if (!banner) return;
  if (!appState.replyTo) {
    banner.style.display = 'none';
    return;
  }
  banner.style.display = 'flex';
  document.getElementById('replyBannerSender').textContent = `Replying to ${appState.replyTo.sender}`;
  document.getElementById('replyBannerText').textContent = appState.replyTo.text;
}

function renderActiveChatShell() {
  const welcomePane = document.getElementById('welcomePane');
  const chatShell = document.getElementById('activeChatShell');
  const conv = getActiveConversation();

  if (!conv) {
    if (welcomePane) welcomePane.style.display = 'block';
    if (chatShell) chatShell.style.display = 'none';
    return;
  }

  if (welcomePane) welcomePane.style.display = 'none';
  if (chatShell) chatShell.style.display = 'flex';
  renderActiveChatHeader();
  renderMessages();
}

function getMessageStatusForUi(msg, peerUid) {
  if (msg.senderId !== currentUser?.uid) return null;
  if ((msg.readBy || []).includes(peerUid)) return 'READ';
  if ((msg.deliveredTo || []).includes(peerUid)) return 'DELIVERED';
  return 'SENT';
}

function hydrateMediaNode(container, msg) {
  if (!msg.mediaUrl || msg.deletedForEveryone) return;
  const cached = resolvedMediaUrls.get(msg.id);
  const attach = (url) => {
    if (!url) return;
    if (msg.type === 'IMAGE') {
      container.innerHTML = `<img src="${escapeHtml(url)}" class="nc-media-img" alt="Photo">`;
      container.querySelector('img')?.addEventListener('click', () => {
        const modal = document.getElementById('webImageModal');
        const img = document.getElementById('webImagePreview');
        if (img && modal) {
          img.src = url;
          modal.style.display = 'flex';
        }
      });
    } else if (msg.type === 'VIDEO') {
      container.innerHTML = `<video src="${escapeHtml(url)}" class="nc-media-video" controls playsinline preload="metadata"></video>`;
    } else if (msg.type === 'VOICE') {
      container.innerHTML = `
        <div class="nc-voice-box">
          <audio src="${escapeHtml(url)}" controls preload="metadata"></audio>
        </div>
      `;
    } else if (msg.type === 'DOCUMENT') {
      const fname = msg.fileName || 'Document';
      const fsize = formatFileSize(msg.fileSizeBytes);
      container.innerHTML = `
        <div class="nc-doc-card">
          <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
          </svg>
          <div class="nc-doc-meta">
            <div class="nc-doc-name">${escapeHtml(fname)}</div>
            <div class="nc-doc-size">${escapeHtml(fsize || 'Document')}</div>
          </div>
          <a href="${escapeHtml(url)}" target="_blank" rel="noopener" download="${escapeHtml(fname)}" class="nc-btn-secondary" style="padding:5px 10px; font-size:11.5px;">Open</a>
        </div>
      `;
    }
  };

  if (cached) {
    attach(cached);
    return;
  }

  container.innerHTML = `<div style="font-size:12px; opacity:0.75; padding:4px 0;">Loading ${escapeHtml(msg.type.toLowerCase())}...</div>`;
  resolveMediaDownloadUrl(msg.mediaUrl)
    .then((url) => {
      if (url) {
        resolvedMediaUrls.set(msg.id, url);
        attach(url);
      }
    })
    .catch(() => {
      container.innerHTML = `<div style="font-size:12px; color:#FCA5A5;">Unable to load media</div>`;
    });
}

function renderMessages() {
  const area = document.getElementById('messagesArea');
  const conv = getActiveConversation();
  if (!area || !conv) return;

  const msgs = appState.messages;
  const wasNearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 140;

  // Build lightweight fingerprint to avoid destroying playing <video>/<audio> unnecessarily
  const fingerprint = msgs
    .map((m) => `${m.id}:${m.text}:${m.edited}:${m.deletedForEveryone}:${getMessageStatusForUi(m, conv.peerUid)}`)
    .join('|');
  if (area.dataset.fingerprint === fingerprint && area.dataset.chatId === conv.chatId) {
    return;
  }

  const prevChatId = area.dataset.chatId;
  area.dataset.fingerprint = fingerprint;
  area.dataset.chatId = conv.chatId;

  if (msgs.length === 0) {
    area.innerHTML = `<div class="nc-date-sep">Say hello to ${escapeHtml(conv.name)}!</div>`;
    return;
  }

  const existingNodes = new Map();
  if (prevChatId === conv.chatId) {
    area.querySelectorAll('.nc-msg-row[data-msg-id]').forEach((node) => {
      existingNodes.set(node.dataset.msgId, node);
    });
  }

  const frag = document.createDocumentFragment();
  let lastDateLabel = '';

  for (const msg of msgs) {
    const dateLabel = formatDateLabel(msg.createdAt);
    if (dateLabel !== lastDateLabel) {
      lastDateLabel = dateLabel;
      const sep = document.createElement('div');
      sep.className = 'nc-date-sep';
      sep.textContent = dateLabel;
      frag.appendChild(sep);
    }

    const isOut = msg.senderId === currentUser?.uid;
    const status = getMessageStatusForUi(msg, conv.peerUid);
    const sig = `${msg.text}|${msg.edited}|${msg.deletedForEveryone}|${status}`;
    const existing = existingNodes.get(msg.id);

    if (existing && existing.dataset.sig === sig) {
      frag.appendChild(existing);
      continue;
    }

    const row = document.createElement('div');
    row.className = `nc-msg-row ${isOut ? 'out' : 'in'}`;
    row.dataset.msgId = msg.id;
    row.dataset.sig = sig;

    const replyHtml = msg.replyTo && !msg.deletedForEveryone
      ? `<div class="nc-reply-quote"><strong>${escapeHtml(msg.replyTo.sender || 'Reply')}</strong><span>${escapeHtml(msg.replyTo.text || '')}</span></div>`
      : '';

    const tickHtml = isOut && status
      ? `<span class="${status === 'READ' ? 'nc-tick-read' : ''}">${status === 'SENT' ? '✓' : '✓✓'}</span>`
      : '';

    const incomingAvatarHtml = !isOut
      ? `<div class="nc-msg-avatar" style="background:${escapeHtml(conv.color || 'var(--nc-purple)')};">${
          conv.photoURL
            ? `<img src="${escapeHtml(conv.photoURL)}" alt="${escapeHtml(conv.name)}">`
            : escapeHtml((conv.name?.[0] || 'U').toUpperCase())
        }</div>`
      : '';

    const showTextLine = msg.deletedForEveryone || msg.type === 'TEXT' || !msg.mediaUrl;
    row.innerHTML = `
      <div class="nc-msg-bubble-wrap">
        ${incomingAvatarHtml}
        <div class="nc-bubble ${msg.deletedForEveryone ? 'deleted' : ''}">
          ${replyHtml}
          <div class="nc-media-slot"></div>
          ${showTextLine ? `<div>${escapeHtml(msg.text)}</div>` : ''}
          <div class="nc-msg-footer">
            ${msg.edited && !msg.deletedForEveryone ? '<span>edited</span>' : ''}
            <span>${formatTime(msg.createdAt)}</span>
            ${tickHtml}
          </div>
        </div>
      </div>
      ${
        !msg.deletedForEveryone
          ? `<div class="nc-msg-actions">
               <button type="button" class="nc-msg-action-btn" data-act="reply">Reply</button>
               ${isOut && msg.type === 'TEXT' ? '<button type="button" class="nc-msg-action-btn" data-act="edit">Edit</button>' : ''}
               ${isOut ? '<button type="button" class="nc-msg-action-btn" data-act="delete">Delete</button>' : ''}
             </div>`
          : ''
      }
    `;

    if (msg.mediaUrl && !msg.deletedForEveryone) {
      hydrateMediaNode(row.querySelector('.nc-media-slot'), msg);
    }

    row.querySelector('[data-act="reply"]')?.addEventListener('click', () => {
      appState.replyTo = {
        id: msg.id,
        text: msg.text,
        sender: isOut ? 'You' : conv.name,
      };
      renderReplyBanner();
      document.getElementById('composerInput')?.focus();
    });

    row.querySelector('[data-act="edit"]')?.addEventListener('click', async () => {
      const updated = window.prompt('Edit message:', msg.text);
      if (updated !== null && updated.trim() && updated.trim() !== msg.text) {
        try {
          await editTextMessage(conv.chatId, msg.id, updated);
        } catch (err) {
          showToast(err?.message || 'Edit failed');
        }
      }
    });

    row.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
      if (!window.confirm('Delete this message for everyone?')) return;
      try {
        await deleteMessageForEveryone(conv.chatId, msg.id);
      } catch (err) {
        showToast(err?.message || 'Delete failed');
      }
    });

    frag.appendChild(row);
  }

  area.innerHTML = '';
  area.appendChild(frag);
  if (wasNearBottom || prevChatId !== conv.chatId) {
    area.scrollTop = area.scrollHeight;
  }
}

/* ================= CALL OVERLAY RENDERING ================= */
function renderCallOverlay(callState) {
  appState.call = callState;
  if (callState.notice) showToast(callState.notice);

  const incomingModal = document.getElementById('incomingCallModal');
  const activeOverlay = document.getElementById('activeCallOverlay');
  if (!incomingModal || !activeOverlay) return;

  const s = callState.session;
  if (callState.state === 'INCOMING_RINGING' && s) {
    incomingModal.style.display = 'flex';
    activeOverlay.style.display = 'none';
    document.getElementById('incomingCallAvatar').textContent = (s.callerName?.[0] || 'C').toUpperCase();
    document.getElementById('incomingCallName').textContent = s.callerName;
    document.getElementById('incomingCallSubtitle').textContent = s.isVideo ? 'Incoming Video Call...' : 'Incoming Voice Call...';
    return;
  }

  incomingModal.style.display = 'none';
  if (callState.state === 'IDLE' || !s) {
    activeOverlay.style.display = 'none';
    return;
  }

  activeOverlay.style.display = 'flex';
  const isCaller = s.callerUid === currentUser?.uid;
  const peerName = isCaller ? (s.receiverName || s.receiverEmail || 'Contact') : (s.callerName || s.callerEmail || 'Contact');
  document.getElementById('activeCallPeerName').textContent = peerName;
  document.getElementById('activeCallAvatar').textContent = (peerName[0] || 'C').toUpperCase();

  const statusText =
    callState.state === 'OUTGOING_RINGING'
      ? 'Ringing...'
      : callState.state === 'CONNECTING'
      ? 'Connecting...'
      : callState.state === 'CONNECTED'
      ? formatDuration(callState.durationSec)
      : 'Initializing...';
  document.getElementById('activeCallStatusLabel').textContent = statusText;

  const showRemoteVideo = s.isVideo && callState.hasRemoteVideo;
  document.getElementById('callRemoteVideo').style.display = showRemoteVideo ? 'block' : 'none';
  document.getElementById('callLocalVideo').style.display = s.isVideo && !callState.isVideoOff ? 'block' : 'none';
  document.getElementById('callAvatarFallback').style.display = showRemoteVideo ? 'none' : 'flex';
  document.getElementById('callVideoBtn').style.display = s.isVideo ? 'inline-flex' : 'none';
  document.getElementById('activeCallCenterHint').textContent = s.isVideo ? 'Connecting video stream...' : 'Encrypted WebRTC P2P Audio';

  document.getElementById('callMuteBtn')?.classList.toggle('active', callState.isMuted);
  document.getElementById('callVideoBtn')?.classList.toggle('active', callState.isVideoOff);
}

/* ================= APP LIFECYCLE ================= */
window.addEventListener('visibilitychange', () => {
  if (!currentUser) return;
  const isVisible = document.visibilityState === 'visible';
  updatePresence(isVisible);
  if (isVisible && store && appState.activeChatId) {
    store.setActiveChat(appState.activeChatId);
  }
});

window.addEventListener('beforeunload', () => {
  if (currentUser) updatePresence(false);
});

(async function boot() {
  await checkGoogleRedirectResult();

  observeAuth(async (user) => {
    store?.stop();
    store = null;
    callController?.destroy();
    callController = null;
    if (typingUnsub) {
      typingUnsub();
      typingUnsub = null;
    }

    currentUser = user;
    if (!user) {
      appState = {
        conversations: [],
        activeChatId: null,
        messages: [],
        filter: 'all',
        searchQuery: '',
        isPeerTyping: false,
        replyTo: null,
        uploadProgress: null,
        call: { state: 'IDLE', session: null, isMuted: false, isVideoOff: false, durationSec: 0, hasRemoteVideo: false },
      };
      renderAuthView();
      return;
    }

    await syncCurrentUserRegistration(user);

    callController = new WebRtcCallController(user.uid, renderCallOverlay);
    callController.startListeningForIncomingCalls();

    renderWorkspaceSkeleton();

    store = new NetchatWebStore(user.uid, (next) => {
      appState.conversations = next.conversations;
      appState.activeChatId = next.activeChatId;
      appState.messages = next.messages;
      renderChatList();
      renderActiveChatShell();
    });
    store.start();
  });
})();
