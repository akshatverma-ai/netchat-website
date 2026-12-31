import {
  observeAuth,
  checkGoogleRedirectResult,
  signInWithGoogle,
  syncCurrentUserRegistration,
  getCurrentUserProfile,
  observeCurrentUserProfile,
  fetchPeerProfile,
  updateCurrentUserProfile,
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
  bulkDeleteMessagesForEveryone,
  forwardChatMessage,
  setTypingStatus,
  listenPeerTyping,
  setChatAutoDelete24h,
  isChatAutoDelete24h,
} from './chatService.js';
import {
  observeVaultItems,
  loadCachedVaultItems,
  indexVaultDocument,
  deleteVaultItem,
  deleteVaultItems,
} from './vaultService.js';
import {
  openMediaSendStudioModal,
  renderVaultTabView,
} from './productivityModals.js';
import { buildPdfFromText } from './pdfService.js';
import {
  detectMediaType,
  compressImageIfNeeded,
  convertAudioBlobToWav,
  resolveMediaDownloadUrl,
  downloadMediaToDevice,
  shareMediaOrMessage,
  formatFileSize,
} from './mediaService.js';
import { WebRtcCallController, VIDEO_CALL_FILTERS, prewarmIceServers } from './webrtcCallService.js';
import { WebVoiceAssistantController } from './voiceAssistantService.js';
import {
  getWebSettings,
  saveWebSettings,
  applyThemeAndFont,
  playConversationTone,
  getAutoPilotState,
  activateAutoPilot,
  disableAutoPilot,
  getAutoPilotLogs,
  appendAutoPilotLog,
  clearAutoPilotLogs,
  getLastBriefingSeenMs,
  markAutoPilotBriefingSeen,
  blockUser,
} from './settingsService.js';
import { renderFullSettingsTab } from './settingsPanel.js';
import {
  loadCachedGroups,
  observeUserGroups,
  createGroup,
  sendGroupTextMessage,
  updateGroupInfo,
  addGroupMembers,
  setGroupMemberAdmin,
  removeGroupMember,
  setGroupOnlyAdminsCanSend,
  joinGroupByInviteCode,
} from './groupService.js';
import {
  pauseAiTwinForChat,
  resumeAiTwinForChat,
  clearAllAiTwinPauses,
  isAiTwinPausedForChat,
  hasAiTwinRepliedInChat,
  recordAiTwinReplyInChat,
  onUserTypedInChat,
  onUserSentManualMessage,
  inspectWebSafetyTrigger,
  buildWebSafeDeflection,
  enforceWebTextOnlyReply,
  learnContactPersona,
} from './autoPilotService.js';

const rootEl = document.getElementById('netchatWebRoot');
const mediaPickerInput = document.getElementById('mediaPickerInput');
const docPickerInput = document.getElementById('docPickerInput');
const toastEl = document.getElementById('webToast');

let currentUser = null;
let userDocProfile = null;
let store = null;
let callController = null;
let voiceController = null;
let lastAnnouncedIncomingCallId = null;
let typingUnsub = null;
let typingTimeout = null;
const handledAutoPilotMsgIds = new Set();
let autoPilotTickerId = null;
let profileDocUnsub = null;
let groupsUnsub = null;
let vaultUnsub = null;
let expirySweepTimer = null;

let appState = {
  activeTab: 'chats', // 'chats' | 'calls' | 'nearby' | 'groups' | 'outbox' | 'profile'
  conversations: [],
  activeChatId: null,
  messages: [],
  filter: 'all', // 'all' | 'unread' | 'groups' | 'favorites'
  searchQuery: '',
  callsFilter: 'all', // 'all' | 'missed'
  callLogs: [],
  groupsFilter: 'all', // 'all' | 'my_groups' | 'join_requests' | 'status_updates'
  groupsSearch: '',
  groups: [],
  statusUpdates: [],
  isBridgeActive: false,
  isPeerTyping: false,
  replyTo: null,
  uploadProgress: null,
  vaultItems: [],
  vaultFilter: 'all',
  vaultQuery: '',
  vaultSelectMode: false,
  vaultSelectedIds: new Set(),
  splitMode: false,
  secondaryChatId: null,
  focusedPane: 1,
  secondaryReplyTo: null,
  selectedMessageIds: new Set(),
  optimisticUploads: [],
  call: { state: 'IDLE', session: null, isMuted: false, isVideoOff: false, durationSec: 0, hasRemoteVideo: false },
};

const resolvedMediaUrls = new Map();
let mediaRecorder = null;
let recordedChunks = [];
let recordTimerInterval = null;
let recordSeconds = 0;
let lastLoggedCallId = null;

const callUiState = {
  isMinimized: false,
  isSelfExpanded: false,
  showFilters: false,
  pipCorner: 'bottom-right', // 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  miniCorner: 'bottom-right',
};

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
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDuration(sec = 0) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function loadUserLocalState(uid) {
  try {
    const calls = JSON.parse(localStorage.getItem(`nc_calls_${uid}`) || '[]');
    const groups = JSON.parse(localStorage.getItem(`nc_groups_${uid}`) || '[]');
    const statuses = JSON.parse(localStorage.getItem(`nc_statuses_${uid}`) || '[]');
    const bridge = localStorage.getItem(`nc_bridge_${uid}`) === '1';
    appState.callLogs = Array.isArray(calls) ? calls : [];
    appState.groups = Array.isArray(groups) ? groups : [];
    appState.statusUpdates = Array.isArray(statuses) ? statuses : [];
    appState.isBridgeActive = bridge;
  } catch {
    appState.callLogs = [];
    appState.groups = [];
    appState.statusUpdates = [];
    appState.isBridgeActive = false;
  }
}

function saveUserCalls() {
  if (!currentUser) return;
  try {
    localStorage.setItem(`nc_calls_${currentUser.uid}`, JSON.stringify(appState.callLogs.slice(0, 50)));
  } catch { }
}

function saveUserGroupsAndStatuses() {
  if (!currentUser) return;
  try {
    localStorage.setItem(`nc_groups_${currentUser.uid}`, JSON.stringify(appState.groups));
    localStorage.setItem(`nc_statuses_${currentUser.uid}`, JSON.stringify(appState.statusUpdates));
  } catch { }
}

/* Exact NetchatLogoView 4-petal circles (GlassComponents.kt & Color.kt) */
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

/* ================= 1. EXACT PHONEAUTHSCREEN.KT ================= */
function renderAuthView() {
  rootEl.innerHTML = `
    <div class="nc-auth-shell">
      <div class="nc-auth-inner">
        <div class="nc-auth-logo-ring">${logoSvg(72)}</div>
        <h1 class="nc-auth-title">Netchat</h1>
        <p class="nc-auth-sub">Decentralized Peer-to-Peer &amp; Mesh Messenger</p>

        <div class="nc-auth-card">
          <button type="button" id="googleSignInBtn" class="nc-btn-google">
            <svg width="22" height="22" viewBox="0 0 48 48">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
            </svg>
            <span id="googleBtnLabel">Continue with Google</span>
          </button>
        </div>

        <div id="authErrorBox" class="nc-auth-error" style="display:none;">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" style="flex-shrink:0; color:#EF4444;">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
          <span id="authErrorText" style="flex:1;"></span>
          <button type="button" id="dismissAuthErrBtn" style="background:transparent; border:none; cursor:pointer; color:#64748B;">✕</button>
        </div>
      </div>
    </div>
  `;

  const errBox = document.getElementById('authErrorBox');
  const errText = document.getElementById('authErrorText');
  const setErr = (msg) => {
    if (!errBox || !errText) return;
    if (!msg) {
      errBox.style.display = 'none';
      errText.textContent = '';
    } else {
      errBox.style.display = 'flex';
      errText.textContent = msg;
    }
  };
  document.getElementById('dismissAuthErrBtn')?.addEventListener('click', () => setErr(''));

  const googleBtn = document.getElementById('googleSignInBtn');
  const googleLabel = document.getElementById('googleBtnLabel');
  googleBtn?.addEventListener('click', async () => {
    setErr('');
    googleBtn.disabled = true;
    if (googleLabel) googleLabel.textContent = 'Connecting...';
    try {
      await signInWithGoogle();
    } catch (err) {
      googleBtn.disabled = false;
      if (googleLabel) googleLabel.textContent = 'Continue with Google';
      if (err?.code === 'auth/unauthorized-domain') {
        setErr(`Domain '${window.location.hostname}' is not authorized in Firebase Console -> Authentication -> Authorized domains.`);
      } else if (err?.code !== 'auth/popup-closed-by-user') {
        setErr(err?.message || 'Google sign-in failed.');
      }
    }
  });
}

/* ================= 2. WORKSPACE + EXACT NETCHATSIDEBARRAIL ================= */
function renderRailNavState() {
  document.querySelectorAll('.nc-rail-btn[data-rail-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.railTab === appState.activeTab);
  });
  document.getElementById('railAvatarBox')?.classList.toggle('active', appState.activeTab === 'profile');
}

function renderWorkspaceSkeleton() {
  const displayName =
    userDocProfile?.displayName ||
    currentUser.displayName ||
    currentUser.email?.split('@')[0] ||
    'You';
  const effectivePhotoUrl = userDocProfile?.useInitialsAvatar
    ? ''
    : (userDocProfile && Object.prototype.hasOwnProperty.call(userDocProfile, 'photoURL')
      ? (userDocProfile.photoURL || '')
      : (currentUser.photoURL || ''));
  const avatarHtml = effectivePhotoUrl
    ? `<img src="${escapeHtml(effectivePhotoUrl)}" alt="${escapeHtml(displayName)}">`
    : escapeHtml((displayName[0] || 'N').toUpperCase());

  rootEl.innerHTML = `
    <div id="ncAppShell" class="nc-app-shell">
      <!-- Exact NetchatSidebarRail (GlassComponents.kt lines 412-619) -->
      <nav class="nc-nav-rail" aria-label="Netchat Navigation">
        <div class="nc-rail-top">
          <button type="button" class="nc-rail-logo" id="railLogoBtn" title="Netchat">
            ${logoSvg(32)}
          </button>

          <div class="nc-rail-items">
            <div class="nc-rail-item-wrap">
              <button type="button" class="nc-rail-btn ${appState.activeTab === 'chats' ? 'active' : ''}" data-rail-tab="chats" title="Chats">
                <svg width="20" height="20" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z"/>
                </svg>
              </button>
            </div>

            <div class="nc-rail-item-wrap">
              <button type="button" class="nc-rail-btn ${appState.activeTab === 'calls' ? 'active' : ''}" data-rail-tab="calls" title="Calls">
                <svg width="20" height="20" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/>
                </svg>
              </button>
            </div>

            <div class="nc-rail-item-wrap">
              <button type="button" class="nc-rail-btn ${appState.activeTab === 'nearby' ? 'active' : ''}" data-rail-tab="nearby" title="Nearby Mesh">
                <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" viewBox="0 0 24 24">
                  <path d="M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/>
                  <path d="M16.24 7.76a6 6 0 0 1 0 8.48"/><path d="M7.76 16.24a6 6 0 0 1 0-8.48"/>
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14"/>
                </svg>
              </button>
              <span class="nc-rail-dot"></span>
            </div>

            <div class="nc-rail-item-wrap">
              <button type="button" class="nc-rail-btn ${appState.activeTab === 'groups' ? 'active' : ''}" data-rail-tab="groups" title="Groups">
                <svg width="20" height="20" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/>
                </svg>
              </button>
            </div>

            <div class="nc-rail-item-wrap">
              <button type="button" class="nc-rail-btn ${appState.activeTab === 'outbox' ? 'active' : ''}" data-rail-tab="outbox" title="Permanent Vault &amp; Outbox">
                <svg width="20" height="20" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/>
                </svg>
              </button>
            </div>
          </div>
        </div>

        <button type="button" class="nc-rail-profile-btn" data-rail-tab="profile" title="Profile &amp; Node Info">
          <div id="railAvatarBox" class="nc-rail-avatar ${appState.activeTab === 'profile' ? 'active' : ''}">
            ${avatarHtml}
          </div>
          <span class="nc-rail-profile-dot"></span>
        </button>
      </nav>

      <!-- Left Screen Host matching Android Chats / Calls / Nearby / Groups / Outbox / Profile -->
      <aside id="tabPaneHost" class="nc-sidebar"></aside>

      <!-- Right Detail Pane (ChatDetailScreen.kt + Dual Split Pane) -->
      <main id="mainPaneEl" class="nc-main-pane">
        <div id="primaryChatPane" class="nc-split-pane nc-pane-focused" style="flex:1;width:100%;">
        <div id="welcomePane" class="nc-welcome-pane">
          <div class="nc-auth-logo-ring" style="width:82px; height:82px; margin-bottom:16px;">${logoSvg(56)}</div>
          <h2>Netchat</h2>
          <p>Decentralized Peer-to-Peer &amp; Mesh Messenger</p>
          <button type="button" id="welcomeNewChatBtn" class="nc-btn-primary">Start New Chat</button>
        </div>

        <div id="activeChatShell" style="display:none; flex-direction:column; height:100%; min-height:0;">
          <header class="nc-chat-header">
            <div class="nc-chat-header-left">
              <button type="button" id="mobileBackBtn" class="nc-icon-btn nc-mobile-back" aria-label="Back to chats">
                <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                  <polyline points="15 18 9 12 15 6"/>
                </svg>
              </button>
              <div id="peerHeaderProfileTrigger" style="display:flex;align-items:center;gap:10px;min-width:0;cursor:pointer;">
                <div id="peerHeaderAvatar" class="nc-avatar" style="width:40px; height:40px; font-size:15px;"></div>
                <div style="min-width:0;">
                  <div id="peerHeaderName" class="nc-me-name">Contact</div>
                  <div id="peerHeaderStatus" class="nc-peer-status">Offline</div>
                </div>
              </div>
            </div>

            <div class="nc-icon-actions">
              <button type="button" id="savePeerBtn" class="nc-unsaved-pill" style="display:none;">+ Save</button>
              <button type="button" id="ttl24hBtn" class="nc-ttl-pill" title="Toggle 24-Hour Auto-Delete">⏱ 24h: Off</button>
              <button type="button" id="splitToggleBtn" class="nc-icon-btn" title="Dual-Chat Split View (2 Chats)">⊞</button>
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
              <button type="button" id="peerInfoBtn" class="nc-icon-btn" title="Contact Info">
                <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
                </svg>
              </button>
            </div>
          </header>

          <div id="aiTwinBanner" style="display:none; padding:6px 14px; align-items:center; justify-content:space-between; gap:10px; border-bottom:1px solid var(--nc-glass-border); background:rgba(139,92,246,0.10);"></div>
          <div id="chatSelectionBar" class="nc-selection-bar" style="display:none;"></div>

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

          <div id="groupMentionBar" style="display:none; padding:6px 12px; gap:6px; overflow-x:auto; border-top:1px solid var(--nc-glass-border); background:var(--nc-glass-white);"></div>
          <div id="composerLockedBanner" style="display:none; padding:12px 16px; text-align:center; font-size:12.5px; font-weight:600; color:var(--nc-text-dim); border-top:1px solid var(--nc-glass-border); background:var(--nc-glass-white);">Only group admins can send messages</div>

          <div id="chatComposerRow" class="nc-composer">
            <button type="button" id="attachMediaBtn" class="nc-composer-plus" title="Photos, PDF Studio or Video">
              <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24">
                <path d="M12 5v14M5 12h14"/>
              </svg>
            </button>
            <button type="button" id="attachDocBtn" class="nc-icon-btn" style="width:34px; height:34px; border:none; background:transparent;" title="Send PDF or Document">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
              </svg>
            </button>

            <div id="recordingPill" class="nc-recording-pill" style="display:none;">
              <span><span class="nc-rec-dot"></span>Recording voice note <strong id="recTimerLabel">00:00</strong></span>
              <div style="display:flex; gap:8px;">
                <button type="button" id="cancelVoiceBtn" class="nc-btn-secondary" style="padding:4px 10px; font-size:12px;">Cancel</button>
                <button type="button" id="sendVoiceBtn" class="nc-btn-primary" style="height:28px; padding:0 12px; font-size:12px;">Send</button>
              </div>
            </div>

            <textarea id="composerInput" class="nc-composer-input" rows="1" placeholder="Message..."></textarea>

            <button type="button" id="micBtn" class="nc-icon-btn" style="width:34px; height:34px; border:none; background:transparent;" title="Record Voice Note">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>
              </svg>
            </button>

            <button type="button" id="sendMsgBtn" class="nc-send-btn" title="Send">
              <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            </button>
          </div>
        </div>
        </div>

        <div id="secondaryChatPane" class="nc-split-pane" style="display:none;">
          <header class="nc-chat-header">
            <div class="nc-chat-header-left" style="flex:1;min-width:0;gap:8px;">
              <div id="peerHeaderAvatar2" class="nc-avatar" style="width:34px; height:34px; font-size:13px;">2</div>
              <select id="secondaryChatSelect" class="nc-input" style="height:32px;padding:0 8px;font-size:13px;font-weight:700;max-width:210px;"></select>
              <span id="peerHeaderStatus2" class="nc-peer-status" style="font-size:11px;"></span>
            </div>
            <div class="nc-icon-actions">
              <button type="button" id="ttl24hBtn2" class="nc-ttl-pill" title="Toggle 24h Auto-Delete">⏱ 24h: Off</button>
              <button type="button" id="closeSplitBtn2" class="nc-icon-btn" title="Close 2nd Pane" style="color:var(--nc-error);">✕</button>
            </div>
          </header>

          <div id="messagesArea2" class="nc-messages-area"></div>

          <div id="replyBanner2" class="nc-reply-banner" style="display:none;">
            <div>
              <strong id="replyBannerSender2" style="color:var(--nc-purple);">Replying</strong>
              <div id="replyBannerText2" style="color:var(--nc-text-dim);"></div>
            </div>
            <button type="button" id="cancelReplyBtn2" class="nc-icon-btn" style="width:28px; height:28px;">✕</button>
          </div>

          <div id="chatComposerRow2" class="nc-composer">
            <button type="button" id="attachMediaBtn2" class="nc-composer-plus" title="Photos or PDF Studio">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24">
                <path d="M12 5v14M5 12h14"/>
              </svg>
            </button>
            <textarea id="composerInput2" class="nc-composer-input" rows="1" placeholder="Message 2nd chat..."></textarea>
            <button type="button" id="sendMsgBtn2" class="nc-send-btn" title="Send">
              <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            </button>
          </div>
        </div>
      </main>
    </div>

    <!-- New Chat Modal (NewChatScreen.kt Gmail lookup) -->
    <div id="newChatModal" class="nc-modal-backdrop" style="display:none;">
      <div class="nc-modal">
        <h3>Start New Chat</h3>
        <p>Enter a registered Netchat Gmail address to verify the contact and start chatting.</p>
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

    <!-- Generic App Modal (Start Call / Create Group / Broadcast Status / Edit Profile / Log Out) -->
    <div id="appModal" class="nc-modal-backdrop" style="display:none;">
      <div id="appModalContent" class="nc-modal"></div>
    </div>

    <!-- Image Lightbox -->
    <div id="webImageModal" class="nc-modal-backdrop" style="display:none;">
      <div style="position:relative; max-width:92vw; max-height:92vh; display:flex; flex-direction:column;">
        <div class="nc-lightbox-toolbar">
          <span id="imgModalMeta" style="font-size:13px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">Photo</span>
          <div style="display:flex; gap:8px;">
            <button type="button" id="imgModalDownloadBtn" class="nc-lightbox-btn">Save</button>
            <button type="button" id="imgModalForwardBtn" class="nc-lightbox-btn">Forward</button>
            <button type="button" id="imgModalShareBtn" class="nc-lightbox-btn">Share</button>
            <button type="button" id="closeImgModalBtn" class="nc-lightbox-btn">✕</button>
          </div>
        </div>
        <img id="webImagePreview" src="" alt="Preview" style="max-width:90vw; max-height:80vh; border-radius:16px; display:block; object-fit:contain; margin:0 auto;">
      </div>
    </div>

    <!-- Fullscreen Video Lightbox -->
    <div id="webVideoModal" class="nc-modal-backdrop" style="display:none;">
      <div style="position:relative; width:min(92vw, 900px); max-height:92vh; display:flex; flex-direction:column;">
        <div class="nc-lightbox-toolbar">
          <span id="vidModalMeta" style="font-size:13px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">Video</span>
          <div style="display:flex; gap:8px;">
            <button type="button" id="vidModalDownloadBtn" class="nc-lightbox-btn">Save</button>
            <button type="button" id="vidModalForwardBtn" class="nc-lightbox-btn">Forward</button>
            <button type="button" id="vidModalShareBtn" class="nc-lightbox-btn">Share</button>
            <button type="button" id="closeVidModalBtn" class="nc-lightbox-btn">✕</button>
          </div>
        </div>
        <video id="webVideoPlayer" controls playsinline style="width:100%; max-height:80vh; border-radius:16px; background:#000;"></video>
      </div>
    </div>

    <!-- Floating "Hey Netchat" Bilingual Voice Assistant Pill -->
    <div id="voiceAssistantPill" class="nc-voice-pill" style="display:none;"></div>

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

    <!-- Active Call Overlay (CallScreen.kt) -->
    <div id="activeCallOverlay" class="nc-call-overlay" style="display:none;">
      <div class="nc-call-top-bar">
        <button type="button" id="callMinimizeBtn" class="nc-call-glass-icon-btn" title="Minimize to Floating Window">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </button>

        <div class="nc-call-top-pill">
          <h2 id="activeCallPeerName">Contact</h2>
          <div id="activeCallStatusLabel" style="font-size:13.5px; color:var(--nc-purple); font-weight:600; margin-top:2px;">Calling...</div>
        </div>

        <div class="nc-call-top-actions">
          <button type="button" id="callCcBtn" class="nc-call-glass-icon-btn nc-call-cc-pill" title="Live Call Captions (CC)">
            <span>CC</span>
          </button>
          <button type="button" id="callCcTranslateBtn" class="nc-call-glass-icon-btn nc-call-cc-pill" title="Live Call Translation (Hindi ↔ English)">
            <span id="callCcTranslateLabel">Translate: Off</span>
          </button>
          <button type="button" id="callSysPipBtn" class="nc-call-glass-icon-btn" title="System Picture-in-Picture" style="display:none;">
            <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="12" width="8" height="6" rx="1"/>
            </svg>
          </button>
          <button type="button" id="callTopFilterBtn" class="nc-call-glass-icon-btn" title="Video Filters" style="display:none;">
            <span>✨</span>
            <span id="callTopFilterLabel">Filters</span>
          </button>
        </div>
      </div>

      <div id="callStageEl" class="nc-call-stage">
        <video id="callRemoteVideo" class="nc-video-primary" autoplay playsinline></video>
        <video id="callLocalVideo" class="nc-video-pip" autoplay playsinline muted title="Drag to corner or tap to swap"></video>
        <audio id="callRemoteAudio" autoplay></audio>

        <div id="callPrimaryBadge" class="nc-video-badge" style="display:none;"></div>
        <div id="callPipBadge" class="nc-pip-badge" style="display:none;">You</div>

        <div id="callAvatarFallback" class="nc-call-avatar-stage">
          <div class="nc-call-halo">
            <div id="activeCallAvatar" class="nc-avatar" style="width:104px; height:104px; font-size:36px; background:var(--nc-grad-primary);"></div>
          </div>
          <div style="color:var(--nc-text-dim); font-size:14px; font-weight:500;" id="activeCallCenterHint">Encrypted WebRTC P2P Audio</div>
        </div>

        <div id="callMiniChrome" class="nc-call-mini-chrome">
          <div class="nc-call-mini-top">
            <div class="nc-call-mini-info">
              <div id="callMiniName" class="nc-call-mini-name">Contact</div>
              <div id="callMiniTime" class="nc-call-mini-time">00:00</div>
            </div>
            <button type="button" id="callExpandBtn" class="nc-call-mini-btn" title="Expand Call">
              <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                <polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/>
                <line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>
              </svg>
            </button>
          </div>
          <div class="nc-call-mini-actions">
            <button type="button" id="callMiniMuteBtn" class="nc-call-mini-btn" title="Mute / Unmute">
              <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
              </svg>
            </button>
            <button type="button" id="callMiniEndBtn" class="nc-call-mini-btn danger" title="End Call">
              <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/>
                <line x1="23" y1="1" x2="1" y2="23"/>
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div id="callLiveSubtitleBar" class="nc-call-subtitle-pill" style="display:none;">
        <div id="callLiveSubtitleOriginal" class="nc-call-subtitle-orig"></div>
        <div id="callLiveSubtitleTranslated" class="nc-call-subtitle-trans"></div>
      </div>

      <div id="callFilterStrip" class="nc-filter-strip" style="display:none;"></div>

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
        <button type="button" id="callFilterBtn" class="nc-call-btn" title="Camera Filters" style="display:none; font-size:19px;">
          ✨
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
  renderActiveTabPane();
}

/* ================= TAB PANE ROUTER (EXACT ANDROID SCREENS) ================= */
function switchTab(tabName) {
  appState.activeTab = tabName;
  renderRailNavState();
  renderActiveTabPane();
}

function renderActiveTabPane() {
  const host = document.getElementById('tabPaneHost');
  if (!host) return;
  if (appState.activeTab === 'chats') {
    renderChatsTabScreen(host);
  } else if (appState.activeTab === 'calls') {
    renderCallsTabScreen(host);
  } else if (appState.activeTab === 'nearby') {
    renderNearbyTabScreen(host);
  } else if (appState.activeTab === 'groups') {
    renderGroupsTabScreen(host);
  } else if (appState.activeTab === 'outbox') {
    renderOutboxTabScreen(host);
  } else if (appState.activeTab === 'profile') {
    renderProfileTabScreen(host);
  }
}

/* ---- Tab 1: ChatsScreen.kt ---- */
function openAutoPilotBriefingModal() {
  if (!currentUser) return;
  const uid = currentUser.uid;
  const logs = getAutoPilotLogs(uid);
  const ap = getAutoPilotState(uid);
  const vipCount = logs.filter((l) => l.isVipAlert).length;
  const cardsHtml = logs.length === 0
    ? `<p style="font-size:13px;color:var(--nc-text-dim);margin:8px 0 14px;">${ap.enabled ? `AI Twin is active (${escapeHtml(ap.status)}). Personalized per-contact summaries will appear here.` : 'No handled messages in AI Twin briefing yet.'}</p>`
    : `<div style="display:flex;flex-direction:column;gap:10px;max-height:380px;overflow-y:auto;margin:10px 0 14px;">
        ${logs.slice(0, 15).map((entry, idx) => {
      const isVip = Boolean(entry.isVipAlert);
      const prio = isVip ? 'VIP ALERT' : (entry.priority || 'MEDIUM').toUpperCase();
      const prioBg = isVip || prio === 'URGENT' || prio === 'HIGH' ? 'rgba(220,38,38,0.14)' : prio === 'MEDIUM' ? 'rgba(217,119,6,0.14)' : 'rgba(5,150,105,0.14)';
      const prioFg = isVip || prio === 'URGENT' || prio === 'HIGH' ? '#DC2626' : prio === 'MEDIUM' ? '#D97706' : '#059669';
      const resp = String(entry.respectUsed || 'NEUTRAL').toUpperCase();
      const toneLabel = resp === 'RESPECTFUL' ? 'Respectful (aap/ji)' : resp === 'CASUAL' ? 'Casual (bhai/tu)' : 'Warm Hinglish';
      const vipNote = isVip
        ? `<div style="font-size:11px;font-weight:700;color:#B91C1C;margin-top:4px;">⚠️ ${entry.vipReason === 'MEDIA_REQUEST' ? 'Photo / file request blocked — Take Over to send manually' : 'Payment / sensitive request — Take Over personally'}</div>`
        : '';
      const sugHtml = Array.isArray(entry.suggestedReplies) && entry.suggestedReplies.length
        ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
                ${entry.suggestedReplies.slice(0, 2).map((chip) => `<button type="button" class="nc-voice-chip ap-quick-chip" data-ap-idx="${idx}" data-ap-reply="${escapeHtml(chip)}" style="font-size:11px;padding:3px 9px;">Send: ${escapeHtml(chip)}</button>`).join('')}
              </div>`
        : '';
      return `
            <div style="padding:10px 12px;border-radius:14px;background:${isVip ? 'rgba(254,242,242,0.95)' : 'rgba(248,250,252,0.95)'};border:1px solid ${isVip ? 'rgba(252,165,165,0.9)' : 'rgba(226,232,240,0.9)'};">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <strong style="font-size:13.5px;color:var(--nc-text);">${escapeHtml(entry.senderName || 'Friend')}</strong>
                <div style="display:flex;align-items:center;gap:6px;">
                  <span style="font-size:11px;color:var(--nc-text-dim);">${escapeHtml(entry.formattedTime || '')}</span>
                  <span style="font-size:10px;font-weight:700;padding:2px 6px;border-radius:8px;background:${prioBg};color:${prioFg};">${escapeHtml(prio)}</span>
                </div>
              </div>
              <div style="font-size:10.5px;font-weight:700;color:var(--nc-purple);margin-top:2px;">Tone: ${escapeHtml(toneLabel)}</div>
              ${vipNote}
              <div style="font-size:12.5px;font-weight:600;color:var(--nc-text);margin-top:4px;">${escapeHtml(entry.summaryTask || entry.incomingPreview || '')}</div>
              <div style="font-size:11.5px;color:var(--nc-purple);margin-top:3px;">Twin replied: "${escapeHtml(entry.replySent || '')}"</div>
              ${sugHtml}
              <div style="display:flex;gap:8px;margin-top:8px;">
                <button type="button" class="nc-btn-secondary ap-briefing-reply-btn" data-ap-idx="${idx}" style="height:26px;padding:0 10px;font-size:11px;color:var(--nc-purple);">${isVip ? 'Take Over & Reply' : 'Reply'}</button>
                <button type="button" class="nc-btn-secondary ap-briefing-call-btn" data-ap-idx="${idx}" style="height:26px;padding:0 10px;font-size:11px;color:#059669;">Call</button>
              </div>
            </div>
          `;
    }).join('')}
      </div>`;

  openAppModal(`
    <h3 style="margin-bottom:2px;">✨ AI Twin Return Briefing</h3>
    <div style="font-size:12px;color:${vipCount > 0 ? '#DC2626' : 'var(--nc-text-dim)'};">Handled ${logs.length} message${logs.length === 1 ? '' : 's'} while away${vipCount > 0 ? ` • ${vipCount} VIP alert(s)` : ''}</div>
    ${cardsHtml}
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      ${logs.length > 0 ? '<button type="button" id="clearBriefingBtn" class="nc-btn-secondary">Clear</button>' : ''}
      <button type="button" id="markBriefingSeenBtn" class="nc-btn-primary" style="height:38px;">Mark Reviewed</button>
    </div>
  `);

  document.querySelectorAll('.ap-quick-chip').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const entry = logs[Number(btn.dataset.apIdx)];
      const replyText = btn.dataset.apReply;
      if (!entry?.chatId || !replyText) return;
      onUserSentManualMessage(entry.chatId);
      const conv = appState.conversations.find((c) => c.chatId === entry.chatId);
      if (conv) {
        await sendTextMessage({ chatId: conv.chatId, recipientUid: conv.peerUid, text: replyText }).catch(() => { });
      }
      markAutoPilotBriefingSeen(uid);
      closeAppModal();
      switchTab('chats');
      openChatInUi(entry.chatId);
    });
  });

  document.querySelectorAll('.ap-briefing-reply-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = logs[Number(btn.dataset.apIdx)];
      markAutoPilotBriefingSeen(uid);
      closeAppModal();
      if (entry?.chatId) {
        switchTab('chats');
        openChatInUi(entry.chatId);
      }
    });
  });
  document.querySelectorAll('.ap-briefing-call-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = logs[Number(btn.dataset.apIdx)];
      markAutoPilotBriefingSeen(uid);
      closeAppModal();
      const conv = appState.conversations.find((c) => c.chatId === entry?.chatId);
      if (conv && callController) {
        callController.startOutgoingCall({
          peerUid: conv.peerUid,
          peerName: conv.name,
          peerEmail: conv.email,
          isVideo: false,
        });
      }
    });
  });
  document.getElementById('clearBriefingBtn')?.addEventListener('click', () => {
    clearAutoPilotLogs(uid);
    markAutoPilotBriefingSeen(uid);
    closeAppModal();
    if (appState.activeTab === 'chats') renderChatsTabScreen(document.getElementById('sidebarTabHost'));
  });
  document.getElementById('markBriefingSeenBtn')?.addEventListener('click', () => {
    markAutoPilotBriefingSeen(uid);
    closeAppModal();
    if (appState.activeTab === 'chats') renderChatsTabScreen(document.getElementById('sidebarTabHost'));
  });
}

function renderChatsTabScreen(host) {
  const unreadCount = appState.conversations.filter((c) => c.unreadCount > 0).length;
  const apState = currentUser ? getAutoPilotState(currentUser.uid) : { enabled: false };
  const apLogs = currentUser ? getAutoPilotLogs(currentUser.uid) : [];
  const hasUnseenBriefing = apLogs.length > 0 && (apLogs[0].timestamp || 0) > getLastBriefingSeenMs(currentUser?.uid);
  let apPillText = '';
  if (apState.enabled) {
    if (apState.untilMs > 0) {
      const totalMins = Math.max(1, Math.ceil((apState.untilMs - Date.now()) / 60000));
      const h = Math.floor(totalMins / 60);
      const m = totalMins % 60;
      apPillText = `Auto-Pilot active • ${h > 0 ? `${h}h ${m}m left` : `${m}m left`}`;
    } else {
      apPillText = 'Auto-Pilot active • Indefinite';
    }
  } else if (hasUnseenBriefing) {
    apPillText = `✨ AI Return Briefing ready (${apLogs.length})`;
  }
  const apPillHtml = apPillText ? `
    <div id="apLiveBannerPill" style="margin:6px 0 2px;padding:8px 12px;border-radius:14px;background:rgba(139,92,246,0.12);border:1px solid rgba(139,92,246,0.28);display:flex;align-items:center;justify-content:space-between;cursor:pointer;font-size:12px;font-weight:700;color:var(--nc-purple);">
      <span>${escapeHtml(apPillText)}</span>
      <span style="font-size:11px;opacity:0.85;">View Briefing ›</span>
    </div>
  ` : '';

  host.innerHTML = `
    <div class="nc-screen-stack">
      <div class="nc-search-row">
        <div class="nc-search-wrap">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input type="text" id="chatSearchInput" class="nc-search-input" value="${escapeHtml(appState.searchQuery)}" placeholder="Search chats, messages, people...">
        </div>
        <button type="button" id="chatsTuneBtn" class="nc-tune-btn" title="Start New Chat">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/>
            <line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/>
            <line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/>
            <line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>
          </svg>
        </button>
      </div>

      <div class="nc-filter-tabs">
        <button type="button" class="nc-tab-pill ${appState.filter === 'all' ? 'active' : ''}" data-chat-filter="all">All</button>
        <button type="button" class="nc-tab-pill ${appState.filter === 'unread' ? 'active' : ''}" data-chat-filter="unread">
          Unread ${unreadCount > 0 ? `<span class="nc-chip-badge">${unreadCount}</span>` : ''}
        </button>
        <button type="button" class="nc-tab-pill ${appState.filter === 'favorites' ? 'active' : ''}" data-chat-filter="favorites">Favorites</button>
      </div>
      ${apPillHtml}

      <div id="chatListEl" class="nc-chat-list"></div>

      <button type="button" id="chatsFabBtn" class="nc-screen-fab" title="New Chat">
        <svg width="24" height="24" fill="currentColor" viewBox="0 0 24 24">
          <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z"/>
        </svg>
      </button>
    </div>
  `;
  document.getElementById('apLiveBannerPill')?.addEventListener('click', openAutoPilotBriefingModal);
  if (autoPilotTickerId) { clearInterval(autoPilotTickerId); autoPilotTickerId = null; }
  if (apState.enabled) {
    autoPilotTickerId = setInterval(() => {
      if (appState.activeTab === 'chats' && document.getElementById('apLiveBannerPill')) {
        renderChatsTabScreen(document.getElementById('sidebarTabHost'));
      }
    }, 30_000);
  }

  document.getElementById('chatSearchInput')?.addEventListener('input', (e) => {
    appState.searchQuery = e.target.value || '';
    renderChatList();
  });
  document.getElementById('chatsTuneBtn')?.addEventListener('click', openNewChatModal);
  document.getElementById('chatsFabBtn')?.addEventListener('click', openNewChatModal);
  host.querySelectorAll('[data-chat-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.filter = btn.dataset.chatFilter || 'all';
      renderChatsTabScreen(host);
    });
  });

  renderChatList();
}

/* ---- Tab 2: CallsScreen.kt ---- */
function renderCallsTabScreen(host) {
  const missedCount = appState.callLogs.filter((c) => c.isMissed).length;
  const shownLogs = appState.callsFilter === 'missed' ? appState.callLogs.filter((c) => c.isMissed) : appState.callLogs;

  const listHtml =
    shownLogs.length === 0
      ? `
      <div class="nc-empty-state">
        <div class="nc-empty-icon-circle">
          <svg width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
          </svg>
        </div>
        <h3>${appState.callsFilter === 'all' ? 'No Call History' : 'No Missed Calls'}</h3>
        <p>${appState.callsFilter === 'all' ? "You haven't initiated or received any mesh voice or video connections yet." : 'You are caught up. There are no missed peer connections on this node.'}</p>
        ${appState.callsFilter === 'all' ? '<button type="button" id="emptyStartCallBtn" class="nc-btn-primary">Start Mesh Call</button>' : ''}
      </div>`
      : `<div class="nc-scroll-body">${shownLogs
        .map(
          (call) => `
          <div class="nc-glass-card" style="padding:12px 14px; display:flex; align-items:center; gap:12px;">
            <div class="nc-avatar" style="width:44px; height:44px; font-size:15px; background:var(--nc-purple);">${escapeHtml((call.peerName?.[0] || 'C').toUpperCase())}</div>
            <div style="flex:1; min-width:0;">
              <div style="font-size:14.5px; font-weight:700; color:${call.isMissed ? 'var(--nc-error)' : 'var(--nc-text)'}; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(call.peerName)}</div>
              <div style="font-size:12px; color:var(--nc-text-dim);">${call.isOutgoing ? 'Outgoing' : 'Incoming'} • ${call.isVideo ? 'Video' : 'Voice'} • ${formatTime(call.at)}</div>
            </div>
            <button type="button" class="nc-icon-btn" data-recall-uid="${escapeHtml(call.peerUid)}" data-recall-video="${call.isVideo ? '1' : '0'}" title="Call again">
              <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                ${call.isVideo ? '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>' : '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>'}
              </svg>
            </button>
          </div>`
        )
        .join('')}</div>`;

  host.innerHTML = `
    <div class="nc-screen-stack">
      <div class="nc-screen-header">
        <div class="nc-screen-header-left">
          <h2>Calls</h2>
          ${missedCount > 0 ? `<span class="nc-header-badge-err">${missedCount} MISSED</span>` : ''}
        </div>
        <button type="button" id="clearCallsBtn" class="nc-header-icon-btn" title="Clear Call History">
          <svg width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>
          </svg>
        </button>
      </div>

      <div class="nc-filter-tabs no-top">
        <button type="button" class="nc-tab-pill ${appState.callsFilter === 'all' ? 'active' : ''}" data-call-filter="all">All (${appState.callLogs.length})</button>
        <button type="button" class="nc-tab-pill ${appState.callsFilter === 'missed' ? 'active' : ''}" data-call-filter="missed">
          Missed ${missedCount > 0 ? `<span class="nc-chip-badge">${missedCount}</span>` : ''}
        </button>
      </div>

      ${listHtml}

      <button type="button" id="callsFabBtn" class="nc-screen-fab" title="Start Mesh Call">
        <svg width="24" height="24" fill="currentColor" viewBox="0 0 24 24">
          <path d="M20 15.5c-1.25 0-2.45-.2-3.57-.57a1.02 1.02 0 0 0-1.02.24l-2.2 2.2a15.05 15.05 0 0 1-6.59-6.59l2.2-2.2c.28-.28.36-.67.25-1.02A11.36 11.36 0 0 1 8.5 4c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1 0 9.39 7.61 17 17 17 .55 0 1-.45 1-1v-3.5c0-.55-.45-1-1-1z"/>
        </svg>
      </button>
    </div>
  `;

  host.querySelectorAll('[data-call-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.callsFilter = btn.dataset.callFilter || 'all';
      renderCallsTabScreen(host);
    });
  });
  document.getElementById('clearCallsBtn')?.addEventListener('click', () => {
    if (appState.callLogs.length === 0) return;
    appState.callLogs = [];
    saveUserCalls();
    renderCallsTabScreen(host);
    showToast('Call history cleared');
  });
  document.getElementById('emptyStartCallBtn')?.addEventListener('click', openStartCallModal);
  document.getElementById('callsFabBtn')?.addEventListener('click', openStartCallModal);
  host.querySelectorAll('[data-recall-uid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const conv = appState.conversations.find((c) => c.peerUid === btn.dataset.recallUid);
      if (conv) {
        callController?.startOutgoingCall({
          peerUid: conv.peerUid,
          peerName: conv.name,
          peerEmail: conv.email,
          isVideo: btn.dataset.recallVideo === '1',
        });
      }
    });
  });
}

/* ---- Tab 3: NearbyBridgeScreen.kt ---- */
function renderNearbyTabScreen(host) {
  host.innerHTML = `
    <div class="nc-screen-stack">
      <div class="nc-screen-header">
        <div class="nc-screen-header-left">
          <button type="button" id="nearbyBackBtn" class="nc-header-icon-btn" title="Back">
            <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <polyline points="15 18 9 12 15 6"/><line x1="9" y1="12" x2="21" y2="12"/>
            </svg>
          </button>
          <h2>Nearby &amp; Internet Bridge</h2>
        </div>
        <button type="button" id="nearbyInfoBtn" class="nc-header-icon-btn" style="color:var(--nc-purple);" title="Bridge Specifications">
          <svg width="20" height="20" fill="currentColor" viewBox="0 0 24 24">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/>
          </svg>
        </button>
      </div>

      <div class="nc-scroll-body">
        <div class="nc-glass-card" style="text-align:center; padding:20px 16px;">
          <div class="nc-radar-wrap">
            <div class="nc-radar-ring"></div>
            <div class="nc-radar-core">
              <svg width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" viewBox="0 0 24 24">
                <path d="M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/>
                <path d="M16.24 7.76a6 6 0 0 1 0 8.48"/><path d="M7.76 16.24a6 6 0 0 1 0-8.48"/>
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14"/>
              </svg>
            </div>
          </div>
          <div style="font-size:15.5px; font-weight:700; color:var(--nc-text);">Scanning Mesh Neighborhood...</div>
          <div style="font-size:12.5px; color:var(--nc-text-dim); margin-top:4px;">Wi-Fi Aware &amp; Bluetooth LE listening loops active</div>
        </div>

        <div class="nc-glass-card" style="display:flex; align-items:center; gap:12px;">
          <div style="width:44px; height:44px; border-radius:12px; background:rgba(139,92,246,0.15); color:var(--nc-purple); display:flex; align-items:center; justify-content:center; flex-shrink:0;">
            <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <rect x="2" y="14" width="20" height="6" rx="2"/><path d="M6 14v-3"/><path d="M18 14v-3"/><path d="M12 14V5"/>
            </svg>
          </div>
          <div style="flex:1;">
            <div style="font-size:14px; font-weight:700; color:var(--nc-text);">Act as Internet Bridge</div>
            <div style="font-size:12px; color:var(--nc-text-dim); line-height:1.4;">Allow nearby offline peers to route envelopes via your internet connection</div>
          </div>
          <button type="button" id="bridgeToggleSwitch" class="nc-switch ${appState.isBridgeActive ? 'on' : ''}" aria-pressed="${appState.isBridgeActive}"></button>
        </div>

        <div style="font-size:11px; font-weight:700; color:var(--nc-text-muted); letter-spacing:1px; padding:4px;">DISCOVERED DIRECT PEERS (0)</div>

        <div class="nc-glass-card" style="font-size:13px; color:var(--nc-text-dim);">
          No direct peers currently detected in radio proximity.
        </div>
      </div>
    </div>
  `;

  document.getElementById('nearbyBackBtn')?.addEventListener('click', () => switchTab('chats'));
  document.getElementById('nearbyInfoBtn')?.addEventListener('click', () => {
    openAppModal(`
      <h3>Internet Bridge Specifications</h3>
      <p>The Internet Bridge allows an online Netchat node to relay encrypted store-and-forward envelopes for completely offline nodes. Relayed messages remain cryptographically opaque to the bridge.</p>
      <div style="display:flex; justify-content:flex-end;">
        <button type="button" id="closeAppModalBtn" class="nc-btn-primary" style="height:38px;">OK</button>
      </div>
    `);
  });
  document.getElementById('bridgeToggleSwitch')?.addEventListener('click', () => {
    appState.isBridgeActive = !appState.isBridgeActive;
    if (currentUser) localStorage.setItem(`nc_bridge_${currentUser.uid}`, appState.isBridgeActive ? '1' : '0');
    renderNearbyTabScreen(host);
    showToast(appState.isBridgeActive ? 'Internet Bridge enabled' : 'Internet Bridge disabled');
  });
}

/* ---- Tab 4: UpdatesScreen.kt (Groups & Mesh Updates) ---- */
function renderGroupsTabScreen(host) {
  const q = appState.groupsSearch.trim().toLowerCase();
  const isStatusTab = appState.groupsFilter === 'status_updates';
  const isJoinTab = appState.groupsFilter === 'join_requests';
  const isAdminOnly = appState.groupsFilter === 'my_groups';
  const filteredGroups = (appState.groups || []).filter((g) => {
    if (isAdminOnly && !(g.adminIds || []).includes(currentUser?.uid)) return false;
    if (!q) return true;
    return (g.name || '').toLowerCase().includes(q) || (g.description || '').toLowerCase().includes(q);
  });

  let bodyHtml = '';
  if (isStatusTab) {
    const statusCards =
      appState.statusUpdates.length === 0
        ? `
        <div class="nc-empty-state">
          <div class="nc-empty-icon-circle">
            <svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
            </svg>
          </div>
          <h3>No Status Updates</h3>
          <p>Recent ephemeral mesh broadcasts from peers will appear here.</p>
          <button type="button" id="emptyBroadcastBtn" class="nc-btn-primary">Broadcast Status</button>
        </div>`
        : appState.statusUpdates
          .map(
            (s) => `
            <div class="nc-glass-card" style="padding:12px 14px; display:flex; align-items:center; gap:12px;">
              <div class="nc-avatar" style="width:44px; height:44px; font-size:15px; background:var(--nc-purple);">${escapeHtml((s.author?.[0] || 'U').toUpperCase())}</div>
              <div style="flex:1; min-width:0;">
                <div style="font-size:14px; font-weight:700; color:var(--nc-text);">${escapeHtml(s.author)}</div>
                <div style="font-size:12.5px; color:var(--nc-text-dim);">${escapeHtml(s.text)}</div>
                <div style="font-size:10.5px; color:var(--nc-text-muted);">${formatTime(s.at)} • Mesh Broadcast</div>
              </div>
            </div>`
          )
          .join('');

    bodyHtml = `
      <div class="nc-scroll-body">
        <div id="broadcastCardBtn" class="nc-glass-card" style="display:flex; align-items:center; gap:12px; cursor:pointer; padding:14px;">
          <div style="width:44px; height:44px; border-radius:50%; background:rgba(139,92,246,0.15); color:var(--nc-purple); display:flex; align-items:center; justify-content:center; flex-shrink:0;">
            <svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>
          </div>
          <div>
            <div style="font-size:14px; font-weight:700; color:var(--nc-text);">Broadcast My Status</div>
            <div style="font-size:12.5px; color:var(--nc-text-dim);">Tap to share with nearby mesh peers</div>
          </div>
        </div>
        ${statusCards}
      </div>
    `;
  } else if (isJoinTab) {
    bodyHtml = `
      <div class="nc-scroll-body">
        <div class="nc-glass-card" style="padding:16px; display:flex; flex-direction:column; gap:10px;">
          <div style="font-size:15px; font-weight:700; color:var(--nc-text);">Join Group via Invite Link</div>
          <div style="font-size:12.5px; color:var(--nc-text-dim);">Paste a Netchat group invite URL (e.g. netchatx.vercel.app/app?join=grp_...) or Group ID to join immediately.</div>
          <input type="text" id="joinInviteInput" class="nc-input" placeholder="Paste invite link or grp_...">
          <button type="button" id="joinInviteSubmitBtn" class="nc-btn-primary" style="height:40px;">Join Group</button>
        </div>
      </div>
    `;
  } else if (filteredGroups.length === 0) {
    bodyHtml = `
      <div class="nc-empty-state">
        <div class="nc-empty-icon-circle">
          <svg width="30" height="30" fill="currentColor" viewBox="0 0 24 24">
            <path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5z"/>
          </svg>
        </div>
        <h3>${q ? 'No Matching Groups' : 'No Groups Joined'}</h3>
        <p>${q ? `No group matched "${escapeHtml(appState.groupsSearch)}".` : 'Create a WhatsApp-style Netchat group with contacts or join via invite link.'}</p>
        <button type="button" id="emptyCreateGroupBtn" class="nc-btn-primary">Create Group</button>
      </div>
    `;
  } else {
    bodyHtml = `<div class="nc-scroll-body">${filteredGroups
      .map((g) => {
        const avatarInner = g.photoURL
          ? `<img src="${escapeHtml(g.photoURL)}" alt="${escapeHtml(g.name)}">`
          : escapeHtml((g.name?.[0] || 'G').toUpperCase());
        const preview = g.lastMessageText
          ? `${g.lastSenderName ? `${g.lastSenderName}: ` : ''}${g.lastMessageText}`
          : `${(g.memberIds || []).length} members • Tap to chat`;
        return `
      <div class="nc-glass-card nc-group-card" data-group-id="${escapeHtml(g.id)}" style="display:flex; align-items:center; gap:12px; padding:12px 14px; cursor:pointer;">
        <div class="nc-avatar" style="width:46px; height:46px; font-size:16px; background:${escapeHtml(g.avatarColorHex || 'var(--nc-purple)')};">${avatarInner}</div>
        <div style="flex:1; min-width:0;">
          <div style="font-size:15px; font-weight:700; color:var(--nc-text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(g.name)}</div>
          <div style="font-size:12px; color:var(--nc-text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(preview)}</div>
        </div>
        <div style="display:flex; flex-direction:column; align-items:flex-end; gap:3px; flex-shrink:0;">
          <span style="font-size:11px; color:var(--nc-text-muted);">${formatTime(g.lastMessageAt)}</span>
          <span style="font-size:10px; font-weight:700; color:var(--nc-purple);">${(g.memberIds || []).length} members</span>
        </div>
      </div>`;
      })
      .join('')}</div>`;
  }

  host.innerHTML = `
    <div class="nc-screen-stack">
      <div class="nc-search-row">
        <div class="nc-search-wrap">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input type="text" id="groupSearchInput" class="nc-search-input" value="${escapeHtml(appState.groupsSearch)}" placeholder="Search groups, people...">
        </div>
        <button type="button" id="groupsTuneBtn" class="nc-tune-btn" title="Broadcast Status">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/>
            <line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/>
            <line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/>
            <line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>
          </svg>
        </button>
      </div>

      <div class="nc-filter-tabs">
        <button type="button" class="nc-tab-pill ${appState.groupsFilter === 'all' ? 'active' : ''}" data-grp-filter="all">All</button>
        <button type="button" class="nc-tab-pill ${appState.groupsFilter === 'my_groups' ? 'active' : ''}" data-grp-filter="my_groups">My Admin Groups</button>
        <button type="button" class="nc-tab-pill ${appState.groupsFilter === 'join_requests' ? 'active' : ''}" data-grp-filter="join_requests">Join by Link</button>
        <button type="button" class="nc-tab-pill ${appState.groupsFilter === 'status_updates' ? 'active' : ''}" data-grp-filter="status_updates">
          Mesh Updates ${appState.statusUpdates.length > 0 ? `<span class="nc-chip-badge">${appState.statusUpdates.length}</span>` : ''}
        </button>
      </div>

      ${bodyHtml}

      <button type="button" id="groupsFabBtn" class="nc-screen-fab" title="${isStatusTab ? 'Broadcast Status' : 'New Group'}">
        <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
          <path d="M12 5v14M5 12h14"/>
        </svg>
      </button>
    </div>
  `;

  document.getElementById('groupSearchInput')?.addEventListener('input', (e) => {
    appState.groupsSearch = e.target.value || '';
    renderGroupsTabScreen(host);
  });
  host.querySelectorAll('[data-grp-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.groupsFilter = btn.dataset.grpFilter || 'all';
      renderGroupsTabScreen(host);
    });
  });
  host.querySelectorAll('.nc-group-card[data-group-id]').forEach((card) => {
    card.addEventListener('click', () => {
      const gId = card.dataset.groupId;
      if (gId) {
        store?.ensureMessagesListener?.(gId);
        openChatInUi(gId);
      }
    });
  });
  document.getElementById('joinInviteSubmitBtn')?.addEventListener('click', async () => {
    const code = document.getElementById('joinInviteInput')?.value?.trim();
    if (!code) return;
    try {
      const myName = userDocProfile?.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Member';
      const joinedId = await joinGroupByInviteCode(code, myName);
      showToast('Joined group!');
      appState.groupsFilter = 'all';
      store?.ensureMessagesListener?.(joinedId);
      openChatInUi(joinedId);
    } catch (err) {
      showToast(err?.message || 'Could not join group');
    }
  });
  document.getElementById('groupsTuneBtn')?.addEventListener('click', openBroadcastStatusModal);
  document.getElementById('broadcastCardBtn')?.addEventListener('click', openBroadcastStatusModal);
  document.getElementById('emptyBroadcastBtn')?.addEventListener('click', openBroadcastStatusModal);
  document.getElementById('emptyCreateGroupBtn')?.addEventListener('click', openCreateGroupModal);
  document.getElementById('groupsFabBtn')?.addEventListener('click', () => {
    if (isStatusTab) openBroadcastStatusModal();
    else openCreateGroupModal();
  });
}

/* ---- Tab 5: Permanent Cloud Vault & Offline Outbox ---- */
function renderOutboxTabScreen(host) {
  renderVaultTabView(host, {
    items: appState.vaultItems || [],
    vaultFilter: appState.vaultFilter || 'all',
    vaultQuery: appState.vaultQuery || '',
    selectMode: Boolean(appState.vaultSelectMode),
    selectedIds: appState.vaultSelectedIds || new Set(),
    resolvedMediaUrls,
    showToast,
    onBack: () => switchTab('chats'),
    onFilterChange: (nextFilter) => {
      appState.vaultFilter = nextFilter;
      renderOutboxTabScreen(host);
    },
    onSearchChange: (nextQ) => {
      appState.vaultQuery = nextQ;
      renderOutboxTabScreen(host);
    },
    onToggleSelectMode: () => {
      appState.vaultSelectMode = !appState.vaultSelectMode;
      if (!appState.vaultSelectMode) appState.vaultSelectedIds.clear();
      renderOutboxTabScreen(host);
    },
    onToggleItemSelect: (id) => {
      if (!id) return;
      if (appState.vaultSelectedIds.has(id)) appState.vaultSelectedIds.delete(id);
      else appState.vaultSelectedIds.add(id);
      renderOutboxTabScreen(host);
    },
    onForwardItem: (item) => {
      openForwardModal({
        id: item.messageId || item.id,
        type: 'DOCUMENT',
        text: `📄 ${item.fileName}`,
        fileName: item.fileName,
        fileSizeBytes: item.fileSizeBytes,
        mimeType: item.mimeType,
        mediaUrl: item.mediaUrl,
      });
    },
    onDeleteItem: async (item) => {
      if (!currentUser || !item?.id) return;
      if (!window.confirm(`Remove "${item.fileName}" from Permanent Vault?`)) return;
      await deleteVaultItem(currentUser.uid, item.id);
      appState.vaultItems = (appState.vaultItems || []).filter((x) => x.id !== item.id);
      showToast('Removed from Vault');
      renderOutboxTabScreen(host);
    },
    onDeleteSelected: async () => {
      const ids = Array.from(appState.vaultSelectedIds || []);
      if (!currentUser || !ids.length) return;
      if (!window.confirm(`Delete ${ids.length} selected file(s) from Permanent Vault?`)) return;
      await deleteVaultItems(currentUser.uid, ids);
      const idSet = new Set(ids);
      appState.vaultItems = (appState.vaultItems || []).filter((x) => !idSet.has(x.id));
      appState.vaultSelectedIds.clear();
      appState.vaultSelectMode = false;
      showToast(`Deleted ${ids.length} file(s) from Vault`);
      renderOutboxTabScreen(host);
    },
  });
}

/* ---- Tab 6: Full WhatsApp-Style Settings & Profile ---- */
function renderProfileTabScreen(host) {
  renderFullSettingsTab(host, {
    currentUser,
    userDocProfile,
    appState,
    resolvedMediaUrls,
    store,
    openAppModal,
    closeAppModal,
    showToast,
    switchTab,
    onVoiceSettingsChanged: () => {
      voiceController?.refreshPassiveWake();
      updateVoiceOrbState();
    },
    onOpenAutoPilotBriefing: openAutoPilotBriefingModal,
    onProfileUpdated: (updated) => {
      userDocProfile = { ...(userDocProfile || {}), ...updated };
      if (('photoURL' in updated || 'useInitialsAvatar' in updated) && currentUser) {
        const railBox = document.getElementById('railAvatarBox');
        if (railBox) {
          const nextPhoto = updated.useInitialsAvatar ? '' : (updated.photoURL || '');
          const dispName = userDocProfile?.displayName || currentUser.displayName || currentUser.email?.split('@')[0] || 'N';
          railBox.innerHTML = nextPhoto
            ? `<img src="${escapeHtml(nextPhoto)}" alt="Profile">`
            : escapeHtml((dispName[0] || 'N').toUpperCase());
        }
      }
    },
    onClearAllChats: () => {
      if (!currentUser) return;
      const nowMs = Date.now();
      localStorage.setItem(`nc_cleared_at_${currentUser.uid}`, String(nowMs));
      if (store) {
        store.clearedAtMs = nowMs;
        store.messagesMap.clear();
        store.emit();
      }
      appState.messages = [];
      renderActiveChatShell();
      showToast('All local chats cleared');
    },
    onSignOut: async () => {
      await signOutUser();
    },
  });
}

/* ================= MODALS ================= */
function openNewChatModal() {
  const modal = document.getElementById('newChatModal');
  if (modal) modal.style.display = 'flex';
  document.getElementById('lookupEmailInput')?.focus();
}

function openAppModal(html) {
  const modal = document.getElementById('appModal');
  const body = document.getElementById('appModalContent');
  if (!modal || !body) return;
  body.innerHTML = html;
  modal.style.display = 'flex';
  document.getElementById('closeAppModalBtn')?.addEventListener('click', closeAppModal);
}

function closeAppModal() {
  const modal = document.getElementById('appModal');
  if (modal) modal.style.display = 'none';
}

function openStartCallModal() {
  const rows =
    appState.conversations.length === 0
      ? '<p style="font-size:13px; color:var(--nc-text-dim);">No contacts available yet. Start a chat by Gmail first.</p>'
      : `<div style="display:flex; flex-direction:column; gap:8px; max-height:260px; overflow-y:auto; margin-bottom:14px;">
          ${appState.conversations
        .map(
          (c) => `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; border-radius:16px; background:var(--nc-glass-white); border:1px solid var(--nc-glass-border);">
              <div style="min-width:0;">
                <div style="font-weight:700; font-size:14px; color:var(--nc-text);">${escapeHtml(c.name)}</div>
                <div style="font-size:11.5px; color:var(--nc-text-dim);">${escapeHtml(c.email || '')}</div>
              </div>
              <div style="display:flex; gap:6px;">
                <button type="button" class="nc-icon-btn" data-modal-call="${escapeHtml(c.peerUid)}" data-modal-vid="0" title="Voice Call">📞</button>
                <button type="button" class="nc-icon-btn" data-modal-call="${escapeHtml(c.peerUid)}" data-modal-vid="1" title="Video Call">📹</button>
              </div>
            </div>`
        )
        .join('')}
        </div>`;

  openAppModal(`
    <h3>Start Mesh Call</h3>
    <p>Choose a verified contact to place an encrypted WebRTC voice or video call.</p>
    ${rows}
    <div style="display:flex; justify-content:flex-end;">
      <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Close</button>
    </div>
  `);

  document.querySelectorAll('[data-modal-call]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const conv = appState.conversations.find((c) => c.peerUid === btn.dataset.modalCall);
      closeAppModal();
      if (conv) {
        callController?.startOutgoingCall({
          peerUid: conv.peerUid,
          peerName: conv.name,
          peerEmail: conv.email,
          isVideo: btn.dataset.modalVid === '1',
        });
      }
    });
  });
}

function openCreateGroupModal() {
  const allConvs = (appState.conversations || []).filter((c) => c.peerUid && c.peerUid !== currentUser?.uid);
  const selectedUids = new Set();
  let filterQ = '';

  const renderStep1 = () => {
    const filtered = allConvs.filter((c) => !filterQ || (c.name || '').toLowerCase().includes(filterQ) || (c.email || '').toLowerCase().includes(filterQ));
    const chipsHtml = selectedUids.size
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
          ${Array.from(selectedUids).map((uid) => {
        const c = allConvs.find((x) => x.peerUid === uid);
        return `<span class="nc-voice-chip" data-rm-uid="${escapeHtml(uid)}" style="cursor:pointer;">${escapeHtml(c?.name || 'Member')} ✕</span>`;
      }).join('')}
        </div>`
      : '';
    openAppModal(`
      <h3>New Group • Select Members</h3>
      <p style="font-size:12.5px;color:var(--nc-text-dim);margin-bottom:8px;">${selectedUids.size} selected</p>
      <input type="text" id="grpMemberSearch" class="nc-input" value="${escapeHtml(filterQ)}" placeholder="Search contacts..." style="margin-bottom:8px;">
      ${chipsHtml}
      <div style="max-height:240px;overflow:auto;display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
        ${filtered.length === 0
        ? '<div style="font-size:12.5px;color:var(--nc-text-dim);padding:8px 0;">No saved contacts match.</div>'
        : filtered.map((c) => `
            <label style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:12px;background:var(--nc-glass-white);cursor:pointer;">
              <input type="checkbox" class="grp-pick-cb" value="${escapeHtml(c.peerUid)}" ${selectedUids.has(c.peerUid) ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--nc-purple);">
              <div style="flex:1;min-width:0;">
                <div style="font-weight:700;font-size:13.5px;">${escapeHtml(c.name)}</div>
                <div style="font-size:11.5px;color:var(--nc-text-dim);">${escapeHtml(c.email || '')}</div>
              </div>
            </label>`).join('')}
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
        <button type="button" id="grpStep1NextBtn" class="nc-btn-primary" style="height:38px;">Next →</button>
      </div>
    `);
    document.getElementById('grpMemberSearch')?.addEventListener('input', (e) => {
      filterQ = (e.target.value || '').trim().toLowerCase();
      renderStep1();
      const el = document.getElementById('grpMemberSearch');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
    document.querySelectorAll('.grp-pick-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) selectedUids.add(cb.value);
        else selectedUids.delete(cb.value);
        renderStep1();
      });
    });
    document.querySelectorAll('[data-rm-uid]').forEach((chip) => {
      chip.addEventListener('click', () => {
        selectedUids.delete(chip.dataset.rmUid);
        renderStep1();
      });
    });
    document.getElementById('grpStep1NextBtn')?.addEventListener('click', () => {
      if (selectedUids.size === 0) {
        showToast('Select at least 1 contact');
        return;
      }
      renderStep2();
    });
  };

  let pickedPhotoFile = null;
  let pickedPreviewUrl = '';
  const renderStep2 = () => {
    const pickedMembers = allConvs.filter((c) => selectedUids.has(c.peerUid));
    openAppModal(`
      <h3>New Group • Group Info</h3>
      <div style="display:flex;align-items:center;gap:14px;margin:10px 0 14px;">
        <label style="cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:4px;">
          <div class="nc-avatar" style="width:64px;height:64px;font-size:24px;background:var(--nc-purple);">
            ${pickedPreviewUrl ? `<img src="${escapeHtml(pickedPreviewUrl)}" alt="DP">` : '📷'}
          </div>
          <span style="font-size:11px;font-weight:700;color:var(--nc-purple);">Group Photo</span>
          <input type="file" id="grpDpFileInput" accept="image/*" style="display:none;">
        </label>
        <div style="flex:1;display:flex;flex-direction:column;gap:8px;">
          <input type="text" id="newGroupNameInput" class="nc-input" placeholder="Group Subject (required)">
          <input type="text" id="newGroupDescInput" class="nc-input" placeholder="Description (optional)">
        </div>
      </div>
      <div style="font-size:12px;color:var(--nc-text-dim);margin-bottom:12px;">Members (${pickedMembers.length + 1}): You, ${escapeHtml(pickedMembers.map((m) => m.name).join(', '))}</div>
      <div style="display:flex;justify-content:space-between;gap:10px;">
        <button type="button" id="grpStep2BackBtn" class="nc-btn-secondary">← Back</button>
        <button type="button" id="confirmCreateGroupBtn" class="nc-btn-primary" style="height:40px;">Create Group</button>
      </div>
    `);
    document.getElementById('grpDpFileInput')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      pickedPhotoFile = f;
      pickedPreviewUrl = URL.createObjectURL(f);
      renderStep2();
    });
    document.getElementById('grpStep2BackBtn')?.addEventListener('click', renderStep1);
    document.getElementById('confirmCreateGroupBtn')?.addEventListener('click', async () => {
      const name = document.getElementById('newGroupNameInput')?.value?.trim();
      const description = document.getElementById('newGroupDescInput')?.value?.trim() || '';
      if (!name) {
        showToast('Enter a group name');
        return;
      }
      const btn = document.getElementById('confirmCreateGroupBtn');
      if (btn) { btn.disabled = true; btn.textContent = 'Creating...'; }
      try {
        const myName = userDocProfile?.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'You';
        const gId = await createGroup({
          name,
          description,
          memberConvs: pickedMembers,
          photoFile: pickedPhotoFile,
          senderName: myName,
        });
        closeAppModal();
        store?.ensureMessagesListener?.(gId);
        showToast(`Created "${name}"`);
        switchTab('groups');
        openChatInUi(gId);
      } catch (err) {
        showToast(err?.message || 'Could not create group');
        if (btn) { btn.disabled = false; btn.textContent = 'Create Group'; }
      }
    });
  };

  renderStep1();
}

function openBroadcastStatusModal() {
  openAppModal(`
    <h3>Broadcast My Status</h3>
    <p>Share an ephemeral mesh status update.</p>
    <input type="text" id="newStatusInput" class="nc-input" placeholder="Status update..." style="margin-bottom:14px;">
    <div style="display:flex; justify-content:flex-end; gap:10px;">
      <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
      <button type="button" id="confirmBroadcastBtn" class="nc-btn-primary" style="height:40px;">Broadcast</button>
    </div>
  `);
  document.getElementById('confirmBroadcastBtn')?.addEventListener('click', () => {
    const text = document.getElementById('newStatusInput')?.value?.trim();
    if (!text) return;
    const author = userDocProfile?.displayName || currentUser?.displayName || 'You';
    appState.statusUpdates.unshift({ id: `st_${Date.now()}`, author, text, at: Date.now() });
    saveUserGroupsAndStatuses();
    closeAppModal();
    appState.groupsFilter = 'status_updates';
    renderActiveTabPane();
  });
}

function openEditProfileModal(currentName, currentStatus) {
  openAppModal(`
    <h3>Edit Profile &amp; Node</h3>
    <p>Update your display name and node status synced across your Netchat devices.</p>
    <input type="text" id="editNameInput" class="nc-input" value="${escapeHtml(currentName)}" placeholder="Display Name" style="margin-bottom:10px;">
    <input type="text" id="editStatusInput" class="nc-input" value="${escapeHtml(currentStatus)}" placeholder="Status Message" style="margin-bottom:16px;">
    <div style="display:flex; justify-content:flex-end; gap:10px;">
      <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
      <button type="button" id="confirmEditProfileBtn" class="nc-btn-primary" style="height:40px;">Save</button>
    </div>
  `);
  document.getElementById('confirmEditProfileBtn')?.addEventListener('click', async () => {
    const name = document.getElementById('editNameInput')?.value;
    const status = document.getElementById('editStatusInput')?.value;
    try {
      const updated = await updateCurrentUserProfile(name, status);
      userDocProfile = { ...(userDocProfile || {}), ...updated };
      closeAppModal();
      renderActiveTabPane();
      showToast('Profile updated');
    } catch (err) {
      showToast(err?.message || 'Failed updating profile');
    }
  });
}

/* ================= EVENT BINDINGS ================= */
function bindWorkspaceEvents() {
  document.getElementById('railLogoBtn')?.addEventListener('click', () => switchTab('chats'));
  document.querySelectorAll('[data-rail-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.railTab || 'chats'));
  });

  document.getElementById('welcomeNewChatBtn')?.addEventListener('click', openNewChatModal);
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
        box.innerHTML = '<div class="nc-auth-error" style="margin-top:0;">No registered Netchat account found for this Gmail address.</div>';
        return;
      }
      box.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:12px; border-radius:16px; background:var(--nc-glass-white); border:1px solid var(--nc-glass-border);">
          <div style="min-width:0;">
            <div style="font-weight:700; font-size:14.5px;">${escapeHtml(peer.displayName)}</div>
            <div style="font-size:12px; color:var(--nc-text-dim);">${escapeHtml(peer.email)}</div>
          </div>
          <div style="display:flex; gap:6px; flex-shrink:0;">
            <button type="button" id="startDirectChatBtn" class="nc-btn-secondary" style="padding:7px 12px; font-size:12px;">Chat</button>
            <button type="button" id="saveAndChatBtn" class="nc-btn-primary" style="height:34px; padding:0 12px; font-size:12px;">Save &amp; Chat</button>
          </div>
        </div>
      `;
      document.getElementById('startDirectChatBtn')?.addEventListener('click', () => {
        store?.openPeerChat(peer);
        document.getElementById('newChatModal').style.display = 'none';
        switchTab('chats');
        openChatInUi(store.activeChatId);
      });
      document.getElementById('saveAndChatBtn')?.addEventListener('click', async () => {
        try {
          await saveContact(peer.uid, peer.email, peer.displayName);
          store?.openPeerChat(peer);
          document.getElementById('newChatModal').style.display = 'none';
          switchTab('chats');
          openChatInUi(store.activeChatId);
          showToast('Contact saved & synced');
        } catch (err) {
          showToast(err?.message || 'Failed saving contact');
        }
      });
    } catch (err) {
      box.innerHTML = `<div class="nc-auth-error" style="margin-top:0;">${escapeHtml(err?.message || 'Lookup failed')}</div>`;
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

  const closeVidModal = () => {
    const modal = document.getElementById('webVideoModal');
    const player = document.getElementById('webVideoPlayer');
    if (player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
    if (modal) modal.style.display = 'none';
  };
  document.getElementById('closeVidModalBtn')?.addEventListener('click', closeVidModal);
  document.getElementById('webVideoModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'webVideoModal') closeVidModal();
  });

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

    const myName = userDocProfile?.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Member';
    try {
      if (activeConv.isGroup) {
        await sendGroupTextMessage({
          groupId: activeConv.chatId,
          text,
          replyTo,
          senderName: myName,
        });
      } else {
        onUserSentManualMessage(activeConv.chatId);
        renderAiTwinBanner(activeConv);
        await sendTextMessage({
          chatId: activeConv.chatId,
          recipientUid: activeConv.peerUid,
          text,
          replyTo,
        });
      }
      const mBar = document.getElementById('groupMentionBar');
      if (mBar) { mBar.style.display = 'none'; mBar.innerHTML = ''; }
      if (getWebSettings(currentUser?.uid).conversationTones !== false) {
        playConversationTone(true);
      }
    } catch (err) {
      showToast(err?.message || 'Failed to send message');
      inputEl.value = text;
    }
  };

  document.getElementById('sendMsgBtn')?.addEventListener('click', sendText);
  inputEl?.addEventListener('keydown', (e) => {
    const enterSends = getWebSettings(currentUser?.uid).enterKeySends !== false;
    if (enterSends && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendText();
    }
  });
  inputEl?.addEventListener('input', () => {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(112, inputEl.scrollHeight)}px`;
    const activeConv = getActiveConversation();
    if (activeConv) {
      if (!activeConv.isGroup) {
        if (inputEl.value.trim().length > 0) {
          onUserTypedInChat(activeConv.chatId);
          renderAiTwinBanner(activeConv);
        }
        setTypingStatus(activeConv.chatId, inputEl.value.trim().length > 0);
        clearTimeout(typingTimeout);
        typingTimeout = setTimeout(() => setTypingStatus(activeConv.chatId, false), 3000);
      }
      renderGroupMentionBar(activeConv, inputEl);
    }
  });

  document.getElementById('cancelReplyBtn')?.addEventListener('click', () => {
    appState.replyTo = null;
    renderReplyBanner();
  });

  document.getElementById('attachMediaBtn')?.addEventListener('click', () => {
    appState.focusedPane = 1;
    mediaPickerInput?.click();
  });
  document.getElementById('attachMediaBtn2')?.addEventListener('click', () => {
    appState.focusedPane = 2;
    mediaPickerInput?.click();
  });
  document.getElementById('attachDocBtn')?.addEventListener('click', () => {
    appState.focusedPane = 1;
    docPickerInput?.click();
  });

  const handlePickedFilesForConv = async (fileList, targetConv) => {
    if (!targetConv || !fileList?.length) return;
    const files = Array.from(fileList);
    const allImages = files.every((f) => String(f.type || '').startsWith('image/'));
    if (allImages) {
      await openMediaSendStudioModal({
        files,
        targetConv,
        openAppModal,
        closeAppModal,
        showToast,
        onSendPhotos: async (orderedPhotos) => {
          for (const photo of orderedPhotos) {
            await handleFileUpload(photo, 'IMAGE', targetConv);
          }
        },
        onSendPdf: async (pdfFile) => {
          await handleFileUpload(pdfFile, 'DOCUMENT', targetConv);
          showToast(`📄 Sent ${pdfFile.name} & archived in Vault`);
        },
      });
    } else {
      for (const file of files) {
        await handleFileUpload(file, null, targetConv);
      }
    }
  };

  mediaPickerInput?.addEventListener('change', async (e) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    const targetConv = appState.splitMode && appState.focusedPane === 2
      ? getConversationById(appState.secondaryChatId)
      : getActiveConversation();
    await handlePickedFilesForConv(picked, targetConv);
  });
  docPickerInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const targetConv = appState.splitMode && appState.focusedPane === 2
      ? getConversationById(appState.secondaryChatId)
      : getActiveConversation();
    if (file && targetConv) await handleFileUpload(file, 'DOCUMENT', targetConv);
  });

  const mainPane = document.getElementById('mainPaneEl');
  mainPane?.addEventListener('dragover', (e) => e.preventDefault());
  mainPane?.addEventListener('drop', async (e) => {
    e.preventDefault();
    const dropped = Array.from(e.dataTransfer?.files || []);
    const targetConv = appState.splitMode && e.target?.closest('#secondaryChatPane')
      ? getConversationById(appState.secondaryChatId)
      : getActiveConversation();
    await handlePickedFilesForConv(dropped, targetConv);
  });

  const toggle24hForConv = async (conv) => {
    if (!conv) return;
    const next = !isChatAutoDelete24h(conv.chatId);
    await setChatAutoDelete24h(conv.chatId, next);
    renderActiveChatShell();
    showToast(next ? `⏱ 24h Auto-Delete ON for ${conv.name} (Vault stays safe)` : `⏱ 24h Auto-Delete OFF`);
  };
  document.getElementById('ttl24hBtn')?.addEventListener('click', () => toggle24hForConv(getActiveConversation()));
  document.getElementById('ttl24hBtn2')?.addEventListener('click', () => toggle24hForConv(getConversationById(appState.secondaryChatId)));

  document.getElementById('splitToggleBtn')?.addEventListener('click', () => {
    appState.splitMode = !appState.splitMode;
    if (appState.splitMode && !appState.secondaryChatId) {
      const other = (appState.conversations || []).find((c) => c.chatId !== appState.activeChatId);
      appState.secondaryChatId = other?.chatId || appState.activeChatId || null;
      if (appState.secondaryChatId) store?.ensureMessagesListener?.(appState.secondaryChatId);
    }
    appState.focusedPane = appState.splitMode ? 2 : 1;
    renderActiveChatShell();
  });
  document.getElementById('closeSplitBtn2')?.addEventListener('click', () => {
    appState.splitMode = false;
    appState.focusedPane = 1;
    renderActiveChatShell();
  });
  const mainPaneEl = document.getElementById('mainPaneEl');
  const setKbdFocusState = (open, paneNum) => {
    if (paneNum) appState.focusedPane = paneNum;
    updateSplitFocusClasses();
    if (mainPaneEl) mainPaneEl.classList.toggle('nc-kbd-open', Boolean(open));
  };
  document.getElementById('composerInput')?.addEventListener('focus', () => setKbdFocusState(true, 1));
  document.getElementById('composerInput2')?.addEventListener('focus', () => setKbdFocusState(true, 2));
  document.getElementById('composerInput')?.addEventListener('blur', () => {
    setTimeout(() => {
      const ae = document.activeElement?.id;
      if (ae !== 'composerInput' && ae !== 'composerInput2') setKbdFocusState(false, null);
    }, 120);
  });
  document.getElementById('composerInput2')?.addEventListener('blur', () => {
    setTimeout(() => {
      const ae = document.activeElement?.id;
      if (ae !== 'composerInput' && ae !== 'composerInput2') setKbdFocusState(false, null);
    }, 120);
  });
  document.getElementById('secondaryChatSelect')?.addEventListener('change', (e) => {
    const cid = e.target.value;
    if (cid) {
      appState.secondaryChatId = cid;
      appState.focusedPane = 2;
      store?.ensureMessagesListener?.(cid);
      renderSecondaryChatPane();
    }
  });
  document.getElementById('primaryChatPane')?.addEventListener('mousedown', () => {
    if (appState.splitMode && appState.focusedPane !== 1) {
      appState.focusedPane = 1;
      updateSplitFocusClasses();
    }
  });
  document.getElementById('secondaryChatPane')?.addEventListener('mousedown', () => {
    if (appState.splitMode && appState.focusedPane !== 2) {
      appState.focusedPane = 2;
      updateSplitFocusClasses();
    }
  });
  const sendSecondaryText = async () => {
    const conv2 = getConversationById(appState.secondaryChatId);
    const input2 = document.getElementById('composerInput2');
    if (!conv2 || !input2) return;
    const text = input2.value.trim();
    if (!text) return;
    const replyTo = appState.secondaryReplyTo;
    appState.secondaryReplyTo = null;
    renderReplyBanner2();
    input2.value = '';
    input2.style.height = 'auto';
    const myName = userDocProfile?.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Member';
    try {
      if (conv2.isGroup) {
        await sendGroupTextMessage({ groupId: conv2.chatId, text, replyTo, senderName: myName });
      } else {
        onUserSentManualMessage(conv2.chatId);
        await sendTextMessage({ chatId: conv2.chatId, recipientUid: conv2.peerUid, text, replyTo, senderName: myName });
      }
    } catch (err) {
      showToast(err?.message || 'Failed to send');
      input2.value = text;
    }
  };
  document.getElementById('sendMsgBtn2')?.addEventListener('click', sendSecondaryText);
  document.getElementById('composerInput2')?.addEventListener('keydown', (e) => {
    const enterSends = getWebSettings(currentUser?.uid).enterKeySends !== false;
    if (enterSends && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendSecondaryText();
    }
  });
  document.getElementById('cancelReplyBtn2')?.addEventListener('click', () => {
    appState.secondaryReplyTo = null;
    renderReplyBanner2();
  });

  document.getElementById('micBtn')?.addEventListener('click', startVoiceRecording);
  document.getElementById('cancelVoiceBtn')?.addEventListener('click', () => stopVoiceRecording(false));
  document.getElementById('sendVoiceBtn')?.addEventListener('click', () => stopVoiceRecording(true));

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

  document.getElementById('voiceCallBtn')?.addEventListener('click', () => initiateWebRtcCall(false));
  document.getElementById('videoCallBtn')?.addEventListener('click', () => initiateWebRtcCall(true));
  document.getElementById('peerHeaderProfileTrigger')?.addEventListener('click', () => {
    const c = getActiveConversation();
    if (c?.isGroup) openGroupInfoModal(c.group);
    else openContactInfoModal(c);
  });
  document.getElementById('peerInfoBtn')?.addEventListener('click', () => {
    const c = getActiveConversation();
    if (c?.isGroup) openGroupInfoModal(c.group);
    else openContactInfoModal(c);
  });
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
  document.getElementById('callMiniEndBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    callController?.endCall();
  });
  document.getElementById('callMiniMuteBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    callController?.toggleMute();
  });
  document.getElementById('callMinimizeBtn')?.addEventListener('click', () => {
    callUiState.isMinimized = true;
    callUiState.showFilters = false;
    renderCallOverlay(appState.call);
  });
  document.getElementById('callExpandBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    callUiState.isMinimized = false;
    renderCallOverlay(appState.call);
  });

  const toggleFilterStrip = () => {
    callUiState.showFilters = !callUiState.showFilters;
    renderCallOverlay(appState.call);
  };
  document.getElementById('callFilterBtn')?.addEventListener('click', toggleFilterStrip);
  document.getElementById('callTopFilterBtn')?.addEventListener('click', toggleFilterStrip);
  document.getElementById('callCcBtn')?.addEventListener('click', () => callController?.toggleLiveCaptions());
  document.getElementById('callCcTranslateBtn')?.addEventListener('click', () => callController?.cycleCaptionTranslateMode());

  document.getElementById('callSysPipBtn')?.addEventListener('click', async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return;
      }
      const primaryVideo = callUiState.isSelfExpanded
        ? document.getElementById('callLocalVideo')
        : document.getElementById('callRemoteVideo');
      if (primaryVideo && primaryVideo.readyState >= 1) {
        await primaryVideo.requestPictureInPicture();
      } else {
        showToast('Waiting for video stream to enter PiP');
      }
    } catch (err) {
      showToast(err?.message || 'Picture-in-Picture unavailable');
    }
  });

  attachCallPipInteractions();

  callController?.attachMediaElements({
    localVideoEl: document.getElementById('callLocalVideo'),
    remoteVideoEl: document.getElementById('callRemoteVideo'),
    remoteAudioEl: document.getElementById('callRemoteAudio'),
  });
}

function positionPipInCorner(corner, el, container, pad = 16) {
  if (!el || !container) return;
  const cw = container.clientWidth || window.innerWidth;
  const ch = container.clientHeight || window.innerHeight;
  const ew = el.offsetWidth || 148;
  const eh = el.offsetHeight || 196;
  const isLeft = corner.includes('left');
  const isTop = corner.includes('top');
  const left = isLeft ? pad : Math.max(pad, cw - ew - pad);
  const top = isTop ? pad : Math.max(pad, ch - eh - pad);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;

  const badge = document.getElementById('callPipBadge');
  if (badge && el.parentElement === container) {
    badge.style.left = `${left + 8}px`;
    badge.style.top = `${top + 8}px`;
  }
}

function attachCallPipInteractions() {
  const stage = document.getElementById('callStageEl');
  const remoteVid = document.getElementById('callRemoteVideo');
  const localVid = document.getElementById('callLocalVideo');
  const overlay = document.getElementById('activeCallOverlay');
  const filterStrip = document.getElementById('callFilterStrip');

  if (filterStrip) {
    filterStrip.innerHTML = VIDEO_CALL_FILTERS.map((f) => `
      <button type="button" class="nc-filter-pill" data-filter-id="${f.id}">
        <span class="nc-filter-swatch" style="background:${f.swatch};"></span>
        <span class="nc-filter-label">${escapeHtml(f.name)}</span>
      </button>
    `).join('');
    filterStrip.querySelectorAll('[data-filter-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.filterId || 'normal';
        callController?.setVideoFilter(fid);
        renderCallOverlay(appState.call);
      });
    });
  }

  const wireStageVideo = (vidEl) => {
    if (!vidEl) return;
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;
    let moved = false;

    vidEl.addEventListener('pointerdown', (e) => {
      if (callUiState.isMinimized || !vidEl.classList.contains('nc-video-pip')) return;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      originLeft = parseFloat(vidEl.style.left || '16');
      originTop = parseFloat(vidEl.style.top || '16');
      moved = false;
      vidEl.style.transition = 'none';
      try { vidEl.setPointerCapture(pointerId); } catch { }
    });

    vidEl.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId || !stage || !vidEl.classList.contains('nc-video-pip')) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
      if (!moved) return;
      const maxX = Math.max(8, stage.clientWidth - vidEl.offsetWidth - 8);
      const maxY = Math.max(8, stage.clientHeight - vidEl.offsetHeight - 8);
      const nextLeft = Math.min(maxX, Math.max(8, originLeft + dx));
      const nextTop = Math.min(maxY, Math.max(8, originTop + dy));
      vidEl.style.left = `${nextLeft}px`;
      vidEl.style.top = `${nextTop}px`;
      const badge = document.getElementById('callPipBadge');
      if (badge) {
        badge.style.left = `${nextLeft + 8}px`;
        badge.style.top = `${nextTop + 8}px`;
      }
    });

    const finishDrag = (e) => {
      if (pointerId !== e.pointerId) return;
      vidEl.style.transition = '';
      try { vidEl.releasePointerCapture(pointerId); } catch { }
      pointerId = null;
      if (!vidEl.classList.contains('nc-video-pip') || !stage) return;

      if (!moved) {
        callUiState.isSelfExpanded = !callUiState.isSelfExpanded;
        renderCallOverlay(appState.call);
        return;
      }

      const cx = parseFloat(vidEl.style.left || '0') + vidEl.offsetWidth / 2;
      const cy = parseFloat(vidEl.style.top || '0') + vidEl.offsetHeight / 2;
      const horiz = cx < stage.clientWidth / 2 ? 'left' : 'right';
      const vert = cy < stage.clientHeight / 2 ? 'top' : 'bottom';
      callUiState.pipCorner = `${vert}-${horiz}`;
      positionPipInCorner(callUiState.pipCorner, vidEl, stage);
    };

    vidEl.addEventListener('pointerup', finishDrag);
    vidEl.addEventListener('pointercancel', finishDrag);
  };

  wireStageVideo(remoteVid);
  wireStageVideo(localVid);

  if (overlay) {
    let miniPid = null;
    let miniStartX = 0;
    let miniStartY = 0;
    let miniLeft = 0;
    let miniTop = 0;
    let miniMoved = false;

    overlay.addEventListener('pointerdown', (e) => {
      if (!callUiState.isMinimized) return;
      if (e.target.closest('button')) return;
      miniPid = e.pointerId;
      miniStartX = e.clientX;
      miniStartY = e.clientY;
      miniLeft = parseFloat(overlay.style.left || `${window.innerWidth - overlay.offsetWidth - 20}`);
      miniTop = parseFloat(overlay.style.top || `${window.innerHeight - overlay.offsetHeight - 20}`);
      miniMoved = false;
      overlay.style.transition = 'none';
      try { overlay.setPointerCapture(miniPid); } catch { }
    });

    overlay.addEventListener('pointermove', (e) => {
      if (miniPid !== e.pointerId || !callUiState.isMinimized) return;
      const dx = e.clientX - miniStartX;
      const dy = e.clientY - miniStartY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) miniMoved = true;
      if (!miniMoved) return;
      const maxX = Math.max(12, window.innerWidth - overlay.offsetWidth - 12);
      const maxY = Math.max(12, window.innerHeight - overlay.offsetHeight - 12);
      overlay.style.left = `${Math.min(maxX, Math.max(12, miniLeft + dx))}px`;
      overlay.style.top = `${Math.min(maxY, Math.max(12, miniTop + dy))}px`;
    });

    const endMiniDrag = (e) => {
      if (miniPid !== e.pointerId) return;
      overlay.style.transition = '';
      try { overlay.releasePointerCapture(miniPid); } catch { }
      miniPid = null;
      if (!callUiState.isMinimized) return;

      if (!miniMoved) {
        callUiState.isMinimized = false;
        renderCallOverlay(appState.call);
        return;
      }

      const cx = parseFloat(overlay.style.left || '0') + overlay.offsetWidth / 2;
      const cy = parseFloat(overlay.style.top || '0') + overlay.offsetHeight / 2;
      const horiz = cx < window.innerWidth / 2 ? 'left' : 'right';
      const vert = cy < window.innerHeight / 2 ? 'top' : 'bottom';
      callUiState.miniCorner = `${vert}-${horiz}`;
      const pad = 20;
      overlay.style.left = `${horiz === 'left' ? pad : Math.max(pad, window.innerWidth - overlay.offsetWidth - pad)}px`;
      overlay.style.top = `${vert === 'top' ? pad : Math.max(pad, window.innerHeight - overlay.offsetHeight - pad)}px`;
    };

    overlay.addEventListener('pointerup', endMiniDrag);
    overlay.addEventListener('pointercancel', endMiniDrag);
  }
}

/* ================= MEDIA, VOICE NOTES & WEBRTC CALLING ================= */
async function handleFileUpload(rawFile, forcedType = null, overrideConv = null) {
  const conv = overrideConv || getActiveConversation();
  if (!conv) return;
  const mediaType = forcedType || detectMediaType(rawFile);
  const uploadBar = document.getElementById('uploadBar');
  const uploadLabel = document.getElementById('uploadBarLabel');
  const uploadPct = document.getElementById('uploadBarPct');

  let fileToUpload = rawFile;
  if (mediaType === 'IMAGE') {
    fileToUpload = await compressImageIfNeeded(rawFile);
  }

  const tempId = `opt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const localBlobUrl = (mediaType === 'IMAGE' || mediaType === 'VIDEO') ? URL.createObjectURL(fileToUpload) : '';
  const optimisticItem = {
    id: tempId,
    chatId: conv.chatId,
    senderId: currentUser?.uid,
    type: mediaType,
    text: mediaType === 'IMAGE' ? '📷 Photo' : mediaType === 'VIDEO' ? '🎥 Video' : `📎 ${fileToUpload.name}`,
    fileName: fileToUpload.name,
    fileSizeBytes: fileToUpload.size,
    createdAt: Date.now(),
    localPreviewUrl: localBlobUrl,
    uploadPct: 5,
    isOptimistic: true,
    deletedForEveryone: false,
  };
  if (localBlobUrl) {
    appState.optimisticUploads.push(optimisticItem);
    renderMessages();
  }

  if (uploadBar) uploadBar.style.display = 'flex';
  if (uploadLabel) uploadLabel.textContent = `Uploading ${fileToUpload.name}...`;
  if (uploadPct) uploadPct.textContent = '0%';

  try {
    const myName = userDocProfile?.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Member';
    await sendMediaMessage({
      chatId: conv.chatId,
      recipientUid: conv.peerUid,
      file: fileToUpload,
      mediaType,
      replyTo: appState.replyTo,
      senderName: myName,
      onProgress: (pct) => {
        if (uploadPct) uploadPct.textContent = `${pct}%`;
        optimisticItem.uploadPct = pct;
        const pctNode = document.querySelector(`[data-opt-pct="${tempId}"]`);
        if (pctNode) pctNode.textContent = `${pct}%`;
      },
    });
    appState.replyTo = null;
    renderReplyBanner();
  } catch (err) {
    showToast(err?.message || 'Media upload failed');
  } finally {
    appState.optimisticUploads = appState.optimisticUploads.filter((x) => x.id !== tempId);
    if (localBlobUrl) setTimeout(() => { try { URL.revokeObjectURL(localBlobUrl); } catch {} }, 1500);
    renderMessages();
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
    await handleFileUploadWithVoiceDuration(conv.chatId, conv.peerUid, wavFile, duration);
  } catch (err) {
    showToast(err?.message || 'Failed to encode voice message');
  }
}

async function handleFileUploadWithVoiceDuration(chatId, recipientUid, wavFile, durationSeconds) {
  const uploadBar = document.getElementById('uploadBar');
  const uploadLabel = document.getElementById('uploadBarLabel');
  const uploadPct = document.getElementById('uploadBarPct');
  if (uploadBar) uploadBar.style.display = 'flex';
  if (uploadLabel) uploadLabel.textContent = 'Uploading voice note...';

  try {
    const myName = userDocProfile?.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Member';
    await sendMediaMessage({
      chatId,
      recipientUid,
      file: wavFile,
      mediaType: 'VOICE',
      durationSeconds,
      senderName: myName,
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
    Notification.requestPermission().catch(() => { });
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

/* ================= CHAT LIST & CHAT DETAIL RENDERING ================= */
function getConversationById(chatId) {
  if (!chatId) return null;
  const direct = appState.conversations.find((c) => c.chatId === chatId);
  if (direct) return direct;
  const grp = (appState.groups || []).find((g) => g.id === chatId);
  if (grp) {
    return {
      chatId: grp.id,
      peerUid: grp.id,
      name: grp.name || 'Group',
      email: '',
      photoURL: grp.photoURL || '',
      color: grp.avatarColorHex || '#8B5CF6',
      isSaved: true,
      isOnline: false,
      lastSeen: 0,
      isGroup: true,
      group: grp,
      autoDelete24h: isChatAutoDelete24h(grp.id) || Boolean(grp.autoDelete24h),
    };
  }
  return null;
}

function getActiveConversation() {
  return getConversationById(appState.activeChatId);
}

function renderGroupMentionBar(conv, inputEl) {
  const bar = document.getElementById('groupMentionBar');
  if (!bar) return;
  if (!conv?.isGroup || !inputEl) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  const val = inputEl.value || '';
  const match = val.match(/(?:^|\s)@([a-zA-Z0-9._-]*)$/);
  if (!match) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  const q = match[1].toLowerCase();
  const cands = (conv.group?.members || []).filter(
    (m) => m.uid !== currentUser?.uid && (!q || (m.name || '').toLowerCase().includes(q))
  ).slice(0, 6);
  if (!cands.length) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  bar.style.display = 'flex';
  bar.innerHTML = cands
    .map((m) => `<button type="button" class="nc-voice-chip" data-mention-name="${escapeHtml(m.name)}" style="flex-shrink:0;">@${escapeHtml(m.name)}</button>`)
    .join('');
  bar.querySelectorAll('[data-mention-name]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tag = `@${btn.dataset.mentionName} `;
      inputEl.value = val.replace(/@([a-zA-Z0-9._-]*)$/, tag);
      bar.style.display = 'none';
      bar.innerHTML = '';
      inputEl.focus();
    });
  });
}

function openChatInUi(chatId) {
  if (appState.activeChatId !== chatId) {
    appState.selectedMessageIds.clear();
  }
  store?.ensureMessagesListener?.(chatId);
  store?.setActiveChat(chatId);
  document.getElementById('ncAppShell')?.classList.add('chat-open');

  if (typingUnsub) {
    typingUnsub();
    typingUnsub = null;
  }
  appState.isPeerTyping = false;
  const conv = appState.conversations.find((c) => c.chatId === chatId);
  if (conv && !conv.isGroup) {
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
  let filtered = appState.conversations.filter((c) => {
    if (appState.filter === 'unread' && c.unreadCount <= 0) return false;
    if (appState.filter === 'groups') return false;
    if (!q) return true;
    return (
      (c.name || '').toLowerCase().includes(q) ||
      (c.email || '').toLowerCase().includes(q) ||
      (c.lastMessageText || '').toLowerCase().includes(q)
    );
  });
  if (appState.filter === 'favorites') filtered = filtered.slice(0, 3);

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="nc-empty-state">
        <div class="nc-empty-icon-circle">
          <svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
        </div>
        <h3>${q ? 'No Matching Chats' : 'No Conversations Yet'}</h3>
        <p>${q ? `No conversation matches "${escapeHtml(appState.searchQuery)}".` : 'Start your first decentralized encrypted conversation with a contact.'}</p>
        <button type="button" id="emptyNewChatBtn" class="nc-btn-primary">Start New Chat</button>
      </div>
    `;
    document.getElementById('emptyNewChatBtn')?.addEventListener('click', openNewChatModal);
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
      const cid = item.dataset.chatId;
      if (!cid) return;
      if (appState.splitMode && appState.focusedPane === 2) {
        appState.secondaryChatId = cid;
        store?.ensureMessagesListener?.(cid);
        renderActiveChatShell();
      } else {
        openChatInUi(cid);
      }
    });
  });
}

function updateSplitFocusClasses() {
  const mainEl = document.getElementById('mainPaneEl');
  const p1 = document.getElementById('primaryChatPane');
  const p2 = document.getElementById('secondaryChatPane');
  const focusSecondary = appState.focusedPane === 2;
  if (p1) p1.classList.toggle('nc-pane-focused', !focusSecondary);
  if (p2) p2.classList.toggle('nc-pane-focused', focusSecondary);
  if (mainEl) {
    mainEl.classList.toggle('nc-split-focus-top', !focusSecondary);
    mainEl.classList.toggle('nc-split-focus-bottom', focusSecondary);
  }
}

function renderReplyBanner2() {
  const banner = document.getElementById('replyBanner2');
  if (!banner) return;
  if (!appState.secondaryReplyTo) {
    banner.style.display = 'none';
    return;
  }
  banner.style.display = 'flex';
  document.getElementById('replyBannerSender2').textContent = `Replying to ${appState.secondaryReplyTo.sender}`;
  document.getElementById('replyBannerText2').textContent = appState.secondaryReplyTo.text;
}

function renderSecondaryChatPane() {
  const mainEl = document.getElementById('mainPaneEl');
  const secPane = document.getElementById('secondaryChatPane');
  if (!mainEl || !secPane) return;

  const isSplit = Boolean(appState.splitMode && appState.activeChatId);
  mainEl.classList.toggle('nc-split-active', isSplit);
  secPane.style.display = isSplit ? 'flex' : 'none';
  document.getElementById('splitToggleBtn')?.classList.toggle('active', isSplit);
  updateSplitFocusClasses();
  if (!isSplit) return;

  const selectEl = document.getElementById('secondaryChatSelect');
  const allOptions = [
    ...(appState.conversations || []),
    ...(appState.groups || []).map((g) => ({ chatId: g.id, name: g.name || 'Group' })),
  ];
  if (selectEl) {
    selectEl.innerHTML = allOptions
      .map((c) => `<option value="${escapeHtml(c.chatId)}" ${c.chatId === appState.secondaryChatId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`)
      .join('');
  }
  const conv2 = getConversationById(appState.secondaryChatId) || getActiveConversation();
  if (!conv2) return;
  const av2 = document.getElementById('peerHeaderAvatar2');
  if (av2) {
    av2.style.background = conv2.color || 'var(--nc-purple)';
    av2.innerHTML = conv2.photoURL
      ? `<img src="${escapeHtml(conv2.photoURL)}" alt="${escapeHtml(conv2.name)}">`
      : escapeHtml((conv2.name?.[0] || '2').toUpperCase());
  }
  const ttlBtn2 = document.getElementById('ttl24hBtn2');
  const is24h = isChatAutoDelete24h(conv2.chatId);
  if (ttlBtn2) {
    ttlBtn2.classList.toggle('active', is24h);
    ttlBtn2.textContent = is24h ? '⏱ 24h: ON' : '⏱ 24h: Off';
  }
  const msgs2 = store?.getMessages(conv2.chatId) || [];
  renderMessagesListInto(document.getElementById('messagesArea2'), conv2, msgs2, 2);
}

function renderActiveChatHeader() {
  const conv = getActiveConversation();
  if (!conv) return;
  const avatarEl = document.getElementById('peerHeaderAvatar');
  const nameEl = document.getElementById('peerHeaderName');
  const statusEl = document.getElementById('peerHeaderStatus');
  const saveBtn = document.getElementById('savePeerBtn');

  const voiceCallBtn = document.getElementById('voiceCallBtn');
  const videoCallBtn = document.getElementById('videoCallBtn');
  if (voiceCallBtn) voiceCallBtn.style.display = conv.isGroup ? 'none' : 'inline-flex';
  if (videoCallBtn) videoCallBtn.style.display = conv.isGroup ? 'none' : 'inline-flex';

  const ttlBtn = document.getElementById('ttl24hBtn');
  const is24h = isChatAutoDelete24h(conv.chatId);
  if (ttlBtn) {
    ttlBtn.classList.toggle('active', is24h);
    ttlBtn.textContent = is24h ? '⏱ 24h: ON' : '⏱ 24h: Off';
  }

  if (avatarEl) {
    avatarEl.style.background = conv.color;
    avatarEl.innerHTML =
      (conv.photoURL
        ? `<img src="${escapeHtml(conv.photoURL)}" alt="${escapeHtml(conv.name)}">`
        : escapeHtml((conv.name?.[0] || 'U').toUpperCase())) +
      (!conv.isGroup && conv.isOnline ? '<span class="nc-online-dot"></span>' : '');
  }
  if (nameEl) nameEl.textContent = conv.name;
  if (saveBtn) saveBtn.style.display = (conv.isSaved || conv.isGroup) ? 'none' : 'inline-flex';
  if (statusEl) {
    statusEl.className = 'nc-peer-status';
    if (conv.isGroup) {
      const cnt = (conv.group?.memberIds || []).length;
      statusEl.textContent = conv.group?.onlyAdminsCanSend
        ? `${cnt} members • Only admins can send`
        : `${cnt} members • Tap for group info`;
    } else if (appState.isPeerTyping) {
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

function renderAiTwinBanner(conv) {
  const banner = document.getElementById('aiTwinBanner');
  if (!banner) return;
  if (!conv || conv.isGroup || !currentUser) {
    banner.style.display = 'none';
    banner.innerHTML = '';
    return;
  }
  const ap = getAutoPilotState(currentUser.uid);
  const msgs = store?.messagesMap?.get(conv.chatId) || [];
  const hasTwin = hasAiTwinRepliedInChat(conv.chatId) || msgs.some(
    (m) => m.senderId === currentUser.uid && /^✨\s*(?:Auto-Pilot|AI Twin)/.test(m.text || '')
  );
  const paused = isAiTwinPausedForChat(conv.chatId);
  if (!ap.enabled || (!hasTwin && paused)) {
    banner.style.display = 'none';
    banner.innerHTML = '';
    return;
  }
  banner.style.display = 'flex';
  banner.innerHTML = paused
    ? `<span style="font-size:12px;font-weight:600;color:var(--nc-text-dim);">🙋 You took over • AI Twin paused here</span>
       <button type="button" id="aiTwinBannerActionBtn" class="nc-btn-secondary" style="height:26px;padding:0 10px;font-size:11px;color:var(--nc-purple);">Resume Twin</button>`
    : `<span style="font-size:12px;font-weight:700;color:var(--nc-purple);">✨ AI Twin is replying as you</span>
       <button type="button" id="aiTwinBannerActionBtn" class="nc-btn-secondary" style="height:26px;padding:0 10px;font-size:11px;color:#DC2626;border-color:rgba(220,38,38,0.35);">Take Over</button>`;
  document.getElementById('aiTwinBannerActionBtn')?.addEventListener('click', () => {
    if (paused) {
      resumeAiTwinForChat(conv.chatId);
      showToast('AI Twin resumed for this chat');
    } else {
      pauseAiTwinForChat(conv.chatId);
      showToast('You took over — AI Twin paused here');
    }
    renderAiTwinBanner(conv);
  });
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
  const composerRow = document.getElementById('chatComposerRow');
  const lockedBanner = document.getElementById('composerLockedBanner');
  const isLocked = Boolean(conv.isGroup && conv.group?.onlyAdminsCanSend && !(conv.group?.adminIds || []).includes(currentUser?.uid));
  if (composerRow) composerRow.style.display = isLocked ? 'none' : 'flex';
  if (lockedBanner) lockedBanner.style.display = isLocked ? 'block' : 'none';
  renderActiveChatHeader();
  renderAiTwinBanner(conv);
  renderMessages();
  renderSecondaryChatPane();
}

function getMessageStatusForUi(msg, peerUid, isGroup = false) {
  if (msg.senderId !== currentUser?.uid) return null;
  if (isGroup) return 'SENT';
  if ((msg.readBy || []).includes(peerUid)) return 'READ';
  if ((msg.deliveredTo || []).includes(peerUid)) return 'DELIVERED';
  return 'SENT';
}

function openAlbumLightbox(items, startIdx = 0) {
  if (!Array.isArray(items) || !items.length) return;
  let curIdx = Math.max(0, Math.min(items.length - 1, startIdx));
  const showItem = async (idx) => {
    curIdx = Math.max(0, Math.min(items.length - 1, idx));
    const msg = items[curIdx];
    const url = msg.isOptimistic
      ? msg.localPreviewUrl
      : (resolvedMediaUrls.get(msg.id) || await resolveMediaDownloadUrl(msg.mediaUrl).catch(() => null));
    if (!url) {
      showToast('Unable to load media');
      return;
    }
    if (!msg.isOptimistic) resolvedMediaUrls.set(msg.id, url);
    const sz = msg.fileSizeBytes > 0 ? ` • ${formatFileSize(msg.fileSizeBytes)}` : '';
    const isVid = msg.type === 'VIDEO';
    const defExt = isVid ? 'mp4' : 'jpg';
    const fname = msg.fileName || `netchat_${isVid ? 'video' : 'photo'}_${msg.id}.${defExt}`;
    const counterLabel = items.length > 1 ? ` (${curIdx + 1}/${items.length})` : '';

    openAppModal(`
      <div style="display:flex;flex-direction:column;gap:10px;width:min(88vw,860px);max-width:100%;">
        <div class="nc-lightbox-toolbar" style="margin-bottom:0;">
          <span style="font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml((msg.fileName || (isVid ? 'Video' : 'Photo')) + counterLabel + sz)}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${items.length > 1 ? `<button type="button" id="albPrevBtn" class="nc-lightbox-btn" ${curIdx === 0 ? 'disabled style="opacity:0.4;"' : ''}>◀ Prev</button>` : ''}
            ${items.length > 1 ? `<button type="button" id="albNextBtn" class="nc-lightbox-btn" ${curIdx === items.length - 1 ? 'disabled style="opacity:0.4;"' : ''}>Next ▶</button>` : ''}
            <button type="button" id="albSaveBtn" class="nc-lightbox-btn">Save</button>
            <button type="button" id="albFwdBtn" class="nc-lightbox-btn">Forward</button>
            <button type="button" id="albShareBtn" class="nc-lightbox-btn">Share</button>
            <button type="button" id="closeAppModalBtn" class="nc-lightbox-btn">✕</button>
          </div>
        </div>
        <div id="albMediaWrap" style="background:#000;border-radius:14px;overflow:hidden;display:flex;align-items:center;justify-content:center;min-height:240px;max-height:76vh;position:relative;">
          ${isVid
            ? `<video id="albMediaEl" src="${escapeHtml(url)}" controls playsinline autoplay style="width:100%;max-height:75vh;background:#000;"></video>`
            : `<img id="albMediaEl" src="${escapeHtml(url)}" alt="Photo" style="max-width:100%;max-height:75vh;object-fit:contain;">`
          }
          <div id="albMediaErr" style="display:none;flex-direction:column;align-items:center;gap:10px;padding:24px;color:#fff;text-align:center;">
            <span style="font-size:14px;opacity:0.9;">Unable to load ${isVid ? 'video' : 'photo'}.</span>
            <button type="button" id="albRetryBtn" class="nc-lightbox-btn">Retry</button>
          </div>
        </div>
      </div>
    `);
    const albEl = document.getElementById('albMediaEl');
    const albErr = document.getElementById('albMediaErr');
    if (albEl && albErr) {
      albEl.addEventListener('error', () => {
        if (!msg.isOptimistic) resolvedMediaUrls.delete(msg.id);
        albEl.style.display = 'none';
        albErr.style.display = 'flex';
      });
      document.getElementById('albRetryBtn')?.addEventListener('click', () => {
        if (!msg.isOptimistic) resolvedMediaUrls.delete(msg.id);
        showItem(curIdx);
      });
    }
    document.getElementById('albPrevBtn')?.addEventListener('click', () => { if (curIdx > 0) showItem(curIdx - 1); });
    document.getElementById('albNextBtn')?.addEventListener('click', () => { if (curIdx < items.length - 1) showItem(curIdx + 1); });
    document.getElementById('albSaveBtn')?.addEventListener('click', async () => {
      try {
        showToast(`Saving ${fname}...`);
        await downloadMediaToDevice(url, fname);
        showToast('Saved to downloads');
      } catch (e) { showToast(e?.message || 'Save failed'); }
    });
    document.getElementById('albFwdBtn')?.addEventListener('click', () => {
      closeAppModal();
      openForwardModal(msg);
    });
    document.getElementById('albShareBtn')?.addEventListener('click', () => {
      shareMediaOrMessage({ resolvedUrl: url, filename: fname, mimeType: msg.mimeType || (isVid ? 'video/mp4' : 'image/jpeg') }).catch(() => {});
    });
  };
  showItem(curIdx);
}

function openPhotoLightbox(url, msg) {
  const modal = document.getElementById('webImageModal');
  const img = document.getElementById('webImagePreview');
  const meta = document.getElementById('imgModalMeta');
  if (!modal || !img) return;
  img.onerror = () => {
    if (msg?.id) resolvedMediaUrls.delete(msg.id);
    if (meta) meta.textContent = 'Could not load photo — try reopening or saving';
    showToast('Could not load photo');
  };
  img.src = url;
  const sz = msg?.fileSizeBytes > 0 ? ` • ${formatFileSize(msg.fileSizeBytes)}` : '';
  if (meta) meta.textContent = `${msg?.fileName || 'Photo'}${sz}`;
  const fname = msg?.fileName || `netchat_photo_${msg?.id || Date.now()}.jpg`;
  const dlBtn = document.getElementById('imgModalDownloadBtn');
  if (dlBtn) {
    dlBtn.onclick = () => downloadMediaToDevice(url, fname).catch((e) => showToast(e?.message || 'Download failed'));
  }
  const fwdBtn = document.getElementById('imgModalForwardBtn');
  if (fwdBtn) {
    fwdBtn.onclick = () => {
      modal.style.display = 'none';
      if (msg) openForwardModal(msg);
    };
  }
  const shareBtn = document.getElementById('imgModalShareBtn');
  if (shareBtn) {
    shareBtn.onclick = () => shareMediaOrMessage({ resolvedUrl: url, filename: fname, mimeType: msg?.mimeType || 'image/jpeg' }).catch(() => { });
  }
  modal.style.display = 'flex';
}

function openVideoLightbox(url, msg) {
  const modal = document.getElementById('webVideoModal');
  const player = document.getElementById('webVideoPlayer');
  const meta = document.getElementById('vidModalMeta');
  if (!modal || !player) return;
  player.onerror = () => {
    if (msg?.id) resolvedMediaUrls.delete(msg.id);
    if (meta) meta.textContent = 'Could not load video — try downloading';
    showToast('Unable to stream video');
  };
  player.src = url;
  player.play().catch(() => { });
  const sz = msg?.fileSizeBytes > 0 ? ` • ${formatFileSize(msg.fileSizeBytes)}` : '';
  if (meta) meta.textContent = `${msg?.fileName || 'Video'}${sz}`;
  const fname = msg?.fileName || `netchat_video_${msg?.id || Date.now()}.mp4`;
  const dlBtn = document.getElementById('vidModalDownloadBtn');
  if (dlBtn) {
    dlBtn.onclick = () => {
      showToast('Starting video download...');
      downloadMediaToDevice(url, fname).catch((e) => showToast(e?.message || 'Download failed'));
    };
  }
  const fwdBtn = document.getElementById('vidModalForwardBtn');
  if (fwdBtn) {
    fwdBtn.onclick = () => {
      player.pause();
      modal.style.display = 'none';
      if (msg) openForwardModal(msg);
    };
  }
  const shareBtn = document.getElementById('vidModalShareBtn');
  if (shareBtn) {
    shareBtn.onclick = () => shareMediaOrMessage({ resolvedUrl: url, filename: fname, mimeType: msg?.mimeType || 'video/mp4' }).catch(() => { });
  }
  modal.style.display = 'flex';
}

async function openContactInfoModal(conv) {
  if (!conv) return;
  const fresh = await fetchPeerProfile(conv.peerUid).catch(() => null);
  const displayName = conv.name || fresh?.displayName || conv.email || 'Contact';
  const bio = fresh?.bio || fresh?.statusMessage || conv.bio || 'Available on Netchat';
  const photoURL = fresh?.useInitialsAvatar ? '' : (fresh?.photoURL || conv.photoURL || '');
  const identity = conv.email || conv.peerUid || '';
  const sharedMedia = (appState.messages || []).filter((m) => !m.deletedForEveryone && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(m.type));
  const sharedLinks = (appState.messages || []).filter((m) => !m.deletedForEveryone && /https?:\/\/\S+/i.test(m.text || ''));
  const shareCardText = `📇 Netchat Contact\nName: ${displayName}\nID / Email: ${identity}\nAbout: ${bio}`;

  openAppModal(`
    <div style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;">
      <div id="ciAvatarPreview" class="nc-avatar" style="width:88px;height:88px;font-size:32px;background:${escapeHtml(conv.color || 'var(--nc-purple)')};cursor:${photoURL ? 'pointer' : 'default'};">
        ${photoURL ? `<img src="${escapeHtml(photoURL)}" alt="${escapeHtml(displayName)}">` : escapeHtml((displayName[0] || 'U').toUpperCase())}
      </div>
      <div style="font-size:19px;font-weight:800;color:var(--nc-text);">${escapeHtml(displayName)} ${conv.email ? '<span style="color:#06B6D4;" title="Verified">✓</span>' : ''}</div>
      <div style="font-size:12.5px;color:var(--nc-purple);font-weight:600;">${escapeHtml(identity)}</div>
      <div style="font-size:11.5px;color:${conv.isOnline ? 'var(--nc-green)' : 'var(--nc-text-dim)'};font-weight:600;">
        ${conv.isOnline ? 'Online' : (conv.lastSeen ? `Last seen ${formatTime(conv.lastSeen)}` : 'Offline')}
      </div>
    </div>

    <div style="margin-top:12px;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
      <button type="button" id="ciVoiceCallBtn" class="nc-btn-secondary" style="height:38px;font-size:12px;color:var(--nc-purple);">Audio Call</button>
      <button type="button" id="ciVideoCallBtn" class="nc-btn-secondary" style="height:38px;font-size:12px;color:#06B6D4;">Video Call</button>
      <button type="button" id="ciShareBtn" class="nc-btn-secondary" style="height:38px;font-size:12px;color:#EC4899;">Share Contact</button>
    </div>

    <div style="margin-top:12px;padding:10px 12px;border-radius:12px;background:rgba(139,92,246,0.06);">
      <div style="font-size:10.5px;font-weight:700;letter-spacing:0.6px;color:var(--nc-purple);">ABOUT / BIO</div>
      <div style="font-size:13.5px;font-weight:600;color:var(--nc-text);margin-top:4px;">${escapeHtml(bio)}</div>
    </div>

    <div style="margin-top:10px;padding:10px 12px;border-radius:12px;background:rgba(245,158,11,0.08);display:flex;align-items:center;justify-content:space-between;gap:10px;">
      <div>
        <div style="font-size:12.5px;font-weight:700;color:#9A3412;">⏱ 24-Hour Auto-Delete</div>
        <div style="font-size:11px;color:var(--nc-text-dim);">New messages vanish after 24h (Vault stays safe)</div>
      </div>
      <button type="button" id="ciTtl24hSwitch" class="nc-switch ${isChatAutoDelete24h(conv.chatId) ? 'on' : ''}" aria-pressed="${isChatAutoDelete24h(conv.chatId)}"></button>
    </div>

    <div style="margin-top:10px;padding:10px 12px;border-radius:12px;background:rgba(248,250,252,0.9);border:1px solid rgba(226,232,240,0.8);">
      <div style="font-size:11px;font-weight:700;color:var(--nc-text-dim);">SHARED MEDIA &amp; LINKS (${sharedMedia.length + sharedLinks.length})</div>
      <div style="font-size:12px;color:var(--nc-text-dim);margin-top:4px;">${sharedMedia.length} media file(s), ${sharedLinks.length} link(s)</div>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;gap:8px;">
      <button type="button" id="ciBlockBtn" class="nc-btn-secondary" style="color:var(--nc-error);">Block Contact</button>
      <button type="button" id="closeAppModalBtn" class="nc-btn-primary" style="height:38px;">Close</button>
    </div>
  `);

  document.getElementById('ciTtl24hSwitch')?.addEventListener('click', async () => {
    const next = !isChatAutoDelete24h(conv.chatId);
    await setChatAutoDelete24h(conv.chatId, next);
    showToast(next ? '⏱ 24h Auto-Delete enabled' : '⏱ 24h Auto-Delete disabled');
    renderActiveChatShell();
    openContactInfoModal(conv);
  });
  document.getElementById('ciAvatarPreview')?.addEventListener('click', () => {
    if (photoURL) {
      closeAppModal();
      openPhotoLightbox(photoURL, { fileName: displayName });
    }
  });
  document.getElementById('ciVoiceCallBtn')?.addEventListener('click', () => {
    closeAppModal();
    initiateWebRtcCall(false);
  });
  document.getElementById('ciVideoCallBtn')?.addEventListener('click', () => {
    closeAppModal();
    initiateWebRtcCall(true);
  });
  document.getElementById('ciShareBtn')?.addEventListener('click', () => {
    openForwardModal({ text: shareCardText, type: 'TEXT' });
  });
  document.getElementById('ciBlockBtn')?.addEventListener('click', async () => {
    try {
      await blockUser(conv.peerUid, { email: conv.email || '' });
      closeAppModal();
      showToast(`Blocked ${displayName}`);
    } catch (e) {
      showToast(e?.message || 'Could not block contact');
    }
  });
}

function openGroupInfoModal(group) {
  if (!group) return;
  const g = (appState.groups || []).find((x) => x.id === group.id) || group;
  const myUid = currentUser?.uid || '';
  const isMeAdmin = (g.adminIds || []).includes(myUid);
  const inviteUrl = `https://netchatx.vercel.app/app?join=${encodeURIComponent(g.inviteCode || g.id)}`;

  const membersHtml = (g.members || []).map((m) => {
    const isAdmin = (g.adminIds || []).includes(m.uid) || m.isAdmin;
    const isSelf = m.uid === myUid;
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:12px;background:var(--nc-glass-white);">
        <div style="display:flex;align-items:center;gap:9px;min-width:0;flex:1;">
          <div class="nc-avatar" style="width:36px;height:36px;font-size:13px;background:var(--nc-purple);">
            ${m.photoUrl ? `<img src="${escapeHtml(m.photoUrl)}" alt="${escapeHtml(m.name)}">` : escapeHtml((m.name?.[0] || 'M').toUpperCase())}
          </div>
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:13px;color:var(--nc-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${escapeHtml(isSelf ? `${m.name} (You)` : m.name)}
              ${isAdmin ? '<span style="margin-left:6px;padding:2px 6px;border-radius:99px;font-size:10px;background:rgba(16,185,129,0.16);color:#059669;">Admin</span>' : ''}
            </div>
            ${m.email ? `<div style="font-size:11px;color:var(--nc-text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.email)}</div>` : ''}
          </div>
        </div>
        <div style="display:flex;gap:4px;flex-shrink:0;">
          ${!isSelf ? `<button type="button" class="nc-btn-secondary grp-msg-member" data-uid="${escapeHtml(m.uid)}" style="padding:4px 8px;font-size:11px;">Message</button>` : ''}
          ${isMeAdmin && !isSelf ? `<button type="button" class="nc-btn-secondary grp-toggle-admin" data-uid="${escapeHtml(m.uid)}" data-make="${isAdmin ? '0' : '1'}" style="padding:4px 8px;font-size:11px;">${isAdmin ? 'Dismiss' : 'Admin'}</button>` : ''}
          ${isMeAdmin && !isSelf ? `<button type="button" class="nc-btn-secondary grp-remove-member" data-uid="${escapeHtml(m.uid)}" style="padding:4px 8px;font-size:11px;color:var(--nc-error);">Remove</button>` : ''}
        </div>
      </div>`;
  }).join('');

  openAppModal(`
    <div style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;">
      <label style="cursor:${isMeAdmin ? 'pointer' : 'default'};">
        <div class="nc-avatar" style="width:80px;height:80px;font-size:30px;background:${escapeHtml(g.avatarColorHex || 'var(--nc-purple)')};">
          ${g.photoURL ? `<img src="${escapeHtml(g.photoURL)}" alt="${escapeHtml(g.name)}">` : escapeHtml((g.name?.[0] || 'G').toUpperCase())}
        </div>
        ${isMeAdmin ? '<div style="font-size:11px;font-weight:700;color:var(--nc-purple);margin-top:4px;">Change Photo</div><input type="file" id="giPhotoInput" accept="image/*" style="display:none;">' : ''}
      </label>
      <div style="font-size:18px;font-weight:800;color:var(--nc-text);">${escapeHtml(g.name)}</div>
      <div style="font-size:12px;color:var(--nc-text-dim);">Group • ${(g.memberIds || []).length} members</div>
      ${g.description ? `<div style="font-size:12.5px;color:var(--nc-text);background:rgba(139,92,246,0.06);padding:8px 12px;border-radius:10px;width:100%;">${escapeHtml(g.description)}</div>` : ''}
    </div>

    ${isMeAdmin ? `
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button type="button" id="giEditInfoBtn" class="nc-btn-secondary" style="flex:1;height:36px;font-size:12px;">Edit Name &amp; Desc</button>
        <button type="button" id="giAddMemberBtn" class="nc-btn-secondary" style="flex:1;height:36px;font-size:12px;">+ Add Members</button>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;padding:10px 12px;border-radius:12px;background:var(--nc-glass-white);">
        <div>
          <div style="font-size:13px;font-weight:700;color:var(--nc-text);">Only Admins Can Send</div>
          <div style="font-size:11px;color:var(--nc-text-dim);">Restrict normal members from messaging</div>
        </div>
        <button type="button" id="giAdminsOnlySwitch" class="nc-switch ${g.onlyAdminsCanSend ? 'on' : ''}" aria-pressed="${Boolean(g.onlyAdminsCanSend)}"></button>
      </div>` : ''}

    <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;padding:10px 12px;border-radius:12px;background:rgba(139,92,246,0.06);gap:8px;">
      <div style="min-width:0;flex:1;">
        <div style="font-size:11.5px;font-weight:700;color:var(--nc-purple);">INVITE VIA LINK</div>
        <div style="font-size:11px;color:var(--nc-text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(inviteUrl)}</div>
      </div>
      <button type="button" id="giCopyInviteBtn" class="nc-btn-primary" style="height:32px;padding:0 12px;font-size:12px;">Copy Link</button>
    </div>

    <div style="font-size:11px;font-weight:700;color:var(--nc-text-muted);margin:12px 0 6px;">MEMBERS (${(g.members || []).length})</div>
    <div style="max-height:190px;overflow:auto;display:flex;flex-direction:column;gap:6px;">${membersHtml}</div>

    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;gap:8px;">
      <button type="button" id="giExitBtn" class="nc-btn-secondary" style="color:var(--nc-error);">Exit Group</button>
      <button type="button" id="closeAppModalBtn" class="nc-btn-primary" style="height:38px;">Close</button>
    </div>
  `);

  document.getElementById('giPhotoInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await updateGroupInfo(g.id, { photoFile: file });
      showToast('Group photo updated');
      openGroupInfoModal((appState.groups || []).find((x) => x.id === g.id) || g);
    } catch (err) { showToast(err?.message || 'Could not update photo'); }
  });
  document.getElementById('giEditInfoBtn')?.addEventListener('click', async () => {
    const nextName = window.prompt('Group name:', g.name || '')?.trim();
    if (!nextName) return;
    const nextDesc = window.prompt('Group description:', g.description || '') ?? g.description;
    try {
      await updateGroupInfo(g.id, { name: nextName, description: nextDesc });
      showToast('Group info updated');
      closeAppModal();
    } catch (err) { showToast(err?.message || 'Update failed'); }
  });
  document.getElementById('giAddMemberBtn')?.addEventListener('click', () => {
    const existingSet = new Set(g.memberIds || []);
    const candidates = (appState.conversations || []).filter((c) => c.peerUid && !existingSet.has(c.peerUid));
    if (!candidates.length) {
      showToast('All contacts are already in this group');
      return;
    }
    openAppModal(`
      <h3>Add Members to ${escapeHtml(g.name)}</h3>
      <div style="max-height:240px;overflow:auto;display:flex;flex-direction:column;gap:6px;margin:10px 0 14px;">
        ${candidates.map((c) => `
          <label style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:12px;background:var(--nc-glass-white);cursor:pointer;">
            <input type="checkbox" class="gi-add-cb" value="${escapeHtml(c.peerUid)}" style="width:17px;height:17px;accent-color:var(--nc-purple);">
            <span style="font-weight:700;font-size:13.5px;">${escapeHtml(c.name)}</span>
          </label>`).join('')}
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button type="button" id="giAddBackBtn" class="nc-btn-secondary">Back</button>
        <button type="button" id="giConfirmAddBtn" class="nc-btn-primary" style="height:38px;">Add</button>
      </div>
    `);
    document.getElementById('giAddBackBtn')?.addEventListener('click', () => openGroupInfoModal(g));
    document.getElementById('giConfirmAddBtn')?.addEventListener('click', async () => {
      const uids = new Set(Array.from(document.querySelectorAll('.gi-add-cb:checked')).map((el) => el.value));
      const picked = candidates.filter((c) => uids.has(c.peerUid));
      if (!picked.length) return;
      try {
        await addGroupMembers(g, picked);
        showToast(`Added ${picked.length} member(s)`);
        openGroupInfoModal((appState.groups || []).find((x) => x.id === g.id) || g);
      } catch (err) { showToast(err?.message || 'Could not add members'); }
    });
  });
  document.getElementById('giAdminsOnlySwitch')?.addEventListener('click', async () => {
    try {
      await setGroupOnlyAdminsCanSend(g.id, !g.onlyAdminsCanSend);
      showToast(!g.onlyAdminsCanSend ? 'Only admins can send messages' : 'Everyone can send messages');
      openGroupInfoModal({ ...g, onlyAdminsCanSend: !g.onlyAdminsCanSend });
    } catch (err) { showToast(err?.message || 'Update failed'); }
  });
  document.getElementById('giCopyInviteBtn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      showToast('Invite link copied!');
    } catch { showToast(inviteUrl); }
  });
  document.querySelectorAll('.grp-msg-member').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = (g.members || []).find((x) => x.uid === btn.dataset.uid);
      if (!m) return;
      closeAppModal();
      store?.openPeerChat({ uid: m.uid, displayName: m.name, email: m.email, photoURL: m.photoUrl });
      switchTab('chats');
      openChatInUi(store.activeChatId);
    });
  });
  document.querySelectorAll('.grp-toggle-admin').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await setGroupMemberAdmin(g, btn.dataset.uid, btn.dataset.make === '1');
        showToast(btn.dataset.make === '1' ? 'Promoted to Admin' : 'Dismissed as Admin');
        closeAppModal();
      } catch (err) { showToast(err?.message || 'Failed'); }
    });
  });
  document.querySelectorAll('.grp-remove-member').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm('Remove this member from the group?')) return;
      try {
        await removeGroupMember(g, btn.dataset.uid);
        showToast('Member removed');
        closeAppModal();
      } catch (err) { showToast(err?.message || 'Failed'); }
    });
  });
  document.getElementById('giExitBtn')?.addEventListener('click', async () => {
    if (!window.confirm(`Exit "${g.name}"?`)) return;
    try {
      await removeGroupMember(g, myUid);
      closeAppModal();
      document.getElementById('ncAppShell')?.classList.remove('chat-open');
      store?.setActiveChat(null);
      showToast(`Left "${g.name}"`);
    } catch (err) { showToast(err?.message || 'Could not exit group'); }
  });
}

function openForwardModal(msg) {
  const convs = appState.conversations || [];
  if (convs.length === 0) {
    showToast('No contacts available to forward to');
    return;
  }
  const selectedIds = new Set();
  openAppModal(`
    <h3>Forward Message</h3>
    <p style="font-size:12.5px;color:var(--nc-text-dim);margin-bottom:10px;">Select one or more chats to forward instantly.</p>
    <div id="fwdContactList" style="max-height:280px;overflow:auto;display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
      ${convs
      .map(
        (c) => `
        <label style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:12px;background:var(--nc-glass-white);cursor:pointer;">
          <input type="checkbox" class="fwd-cb" value="${escapeHtml(c.chatId)}" style="width:17px;height:17px;accent-color:var(--nc-purple);">
          <div style="flex:1;min-width:0;">
            <div style="font-weight:700;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.name)}</div>
            <div style="font-size:11.5px;color:var(--nc-text-dim);">${escapeHtml(c.email || '')}</div>
          </div>
        </label>`
      )
      .join('')}
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;">
      <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
      <button type="button" id="confirmForwardBtn" class="nc-btn-primary" style="height:38px;">Forward (0)</button>
    </div>
  `);
  const confirmBtn = document.getElementById('confirmForwardBtn');
  document.querySelectorAll('.fwd-cb').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) selectedIds.add(cb.value);
      else selectedIds.delete(cb.value);
      if (confirmBtn) confirmBtn.textContent = `Forward (${selectedIds.size})`;
    });
  });
  confirmBtn?.addEventListener('click', async () => {
    if (selectedIds.size === 0) return;
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Forwarding...';
    const targets = convs.filter((c) => selectedIds.has(c.chatId));
    try {
      await Promise.all(targets.map((targetConv) => forwardChatMessage({ sourceMsg: msg, targetConv })));
      closeAppModal();
      showToast(`Forwarded to ${targets.length} chat(s)`);
    } catch (err) {
      showToast(err?.message || 'Forward failed');
      confirmBtn.disabled = false;
      confirmBtn.textContent = `Forward (${selectedIds.size})`;
    }
  });
}

function hydrateMediaNode(container, msg) {
  if (msg.isOptimistic && msg.localPreviewUrl) {
    if (msg.type === 'VIDEO') {
      container.innerHTML = `
        <div class="nc-video-bubble-wrap" style="position:relative;border-radius:14px;overflow:hidden;background:#0F172A;min-width:220px;">
          <video src="${escapeHtml(msg.localPreviewUrl)}" muted playsInline preload="metadata" style="width:100%;max-height:240px;display:block;border-radius:14px;object-fit:cover;"></video>
          <div class="nc-upload-overlay">
            <div class="nc-spinner" style="width:24px;height:24px;border-color:rgba(255,255,255,0.3);border-top-color:#fff;"></div>
            <span data-opt-pct="${escapeHtml(msg.id)}">${Math.round(msg.uploadPct || 0)}%</span>
          </div>
        </div>`;
    } else {
      container.innerHTML = `
        <div style="position:relative;border-radius:14px;overflow:hidden;">
          <img src="${escapeHtml(msg.localPreviewUrl)}" class="nc-media-img" alt="Uploading photo">
          <div class="nc-upload-overlay">
            <div class="nc-spinner" style="width:24px;height:24px;border-color:rgba(255,255,255,0.3);border-top-color:#fff;"></div>
            <span data-opt-pct="${escapeHtml(msg.id)}">${Math.round(msg.uploadPct || 0)}%</span>
          </div>
        </div>`;
    }
    return;
  }
  if (!msg.mediaUrl || msg.deletedForEveryone) return;
  const cached = resolvedMediaUrls.get(msg.id);

  const renderRetry = (label = 'Tap to retry media') => {
    container.innerHTML = `
      <div class="nc-media-placeholder">
        <span>${escapeHtml(label)}</span>
        <button type="button" class="nc-btn-secondary" style="padding:4px 12px; font-size:11.5px;">Retry</button>
      </div>
    `;
    container.querySelector('button')?.addEventListener('click', () => {
      resolvedMediaUrls.delete(msg.id);
      hydrateMediaNode(container, msg);
    });
  };

  const attach = (url) => {
    if (!url) {
      renderRetry('Media URL unavailable');
      return;
    }
    if (msg.type === 'IMAGE') {
      container.innerHTML = `<img src="${escapeHtml(url)}" class="nc-media-img" alt="Photo" loading="lazy">`;
      const imgEl = container.querySelector('img');
      imgEl?.addEventListener('click', () => openPhotoLightbox(url, msg));
      imgEl?.addEventListener('error', () => renderRetry('Could not load photo'));
    } else if (msg.type === 'VIDEO') {
      const sizeStr = msg.fileSizeBytes > 0 ? formatFileSize(msg.fileSizeBytes) : '';
      const extStr = (msg.fileName || '').split('.').pop()?.toUpperCase();
      const metaLabel = [sizeStr, extStr && extStr.length <= 5 ? extStr : 'MP4'].filter(Boolean).join(' • ');
      const durLabel = msg.audioDurationSeconds > 0 ? formatDuration(msg.audioDurationSeconds) : 'Video';
      const posterHint = msg.thumbnailUrl ? resolvedMediaUrls.get(`${msg.id}_thumb`) || '' : '';
      container.innerHTML = `
        <div class="nc-video-bubble-wrap" style="position:relative;border-radius:14px;overflow:hidden;background:#0F172A;min-width:220px;">
          <video class="nc-chat-video-player" controls playsInline preload="metadata" ${posterHint ? `poster="${escapeHtml(posterHint)}"` : ''} src="${escapeHtml(url)}" style="width:100%;max-height:260px;display:block;border-radius:14px;background:#0F172A;"></video>
          <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;background:rgba(15,23,42,0.82);color:#fff;font-size:11px;">
            <span>${escapeHtml(durLabel)}${metaLabel ? ` • ${escapeHtml(metaLabel)}` : ''}</span>
            <button type="button" class="nc-video-expand-btn" style="background:transparent;border:none;color:#C4B5FD;font-size:11px;font-weight:700;cursor:pointer;">Fullscreen ↗</button>
          </div>
        </div>
      `;
      const videoEl = container.querySelector('.nc-chat-video-player');
      if (msg.thumbnailUrl && videoEl && !posterHint) {
        const thumbCacheKey = `${msg.id}_thumb`;
        resolveMediaDownloadUrl(msg.thumbnailUrl)
          .then((tUrl) => {
            if (tUrl) {
              resolvedMediaUrls.set(thumbCacheKey, tUrl);
              videoEl.setAttribute('poster', tUrl);
            }
          })
          .catch(() => { });
      }
      container.querySelector('.nc-video-expand-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openVideoLightbox(url, msg);
      });
    } else if (msg.type === 'VOICE') {
      container.innerHTML = `<div class="nc-voice-box"><audio src="${escapeHtml(url)}" controls preload="metadata"></audio></div>`;
    } else if (msg.type === 'DOCUMENT') {
      const fname = msg.fileName || 'Document';
      const fsize = formatFileSize(msg.fileSizeBytes);
      const ext = (fname.split('.').pop() || 'FILE').toUpperCase().slice(0, 4);
      const isPdf = ext === 'PDF' || (msg.mimeType || '').includes('pdf');
      const badgeColor = isPdf ? '#EF4444' : ext.startsWith('DOC') ? '#2563EB' : ext.startsWith('XLS') ? '#10B981' : '#8B5CF6';
      container.innerHTML = `
        <div class="nc-doc-card" style="flex-direction:column;align-items:stretch;">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="nc-doc-type-badge" style="background:${badgeColor};">${escapeHtml(ext)}</div>
            <div class="nc-doc-meta">
              <div class="nc-doc-name">${escapeHtml(fname)}</div>
              <div class="nc-doc-size">${escapeHtml([fsize, ext].filter(Boolean).join(' • ') || 'Document')}</div>
            </div>
          </div>
          <div class="nc-doc-actions">
            <a href="${escapeHtml(url)}" target="_blank" rel="noopener" class="nc-btn-secondary" style="padding:4px 10px;font-size:11.5px;flex:1;text-align:center;">Open</a>
            <button type="button" class="nc-btn-secondary nc-doc-dl-btn" style="padding:4px 10px;font-size:11.5px;flex:1;">Download</button>
          </div>
        </div>
      `;
      container.querySelector('.nc-doc-dl-btn')?.addEventListener('click', () => {
        showToast(`Downloading ${fname}...`);
        downloadMediaToDevice(url, fname).catch((e) => showToast(e?.message || 'Download failed'));
      });
    }
  };

  if (cached) {
    attach(cached);
    return;
  }

  // For chunked/large VIDEO bubbles, immediately show rich thumbnail + play card before resolving video download URL on click
  if (msg.type === 'VIDEO' && !cached) {
    container.innerHTML = `<div class="nc-media-placeholder"><div class="nc-spinner" style="width:22px; height:22px;"></div><span>Preparing video...</span></div>`;
  } else {
    container.innerHTML = `<div class="nc-media-placeholder"><div class="nc-spinner" style="width:22px; height:22px;"></div><span>Loading ${escapeHtml(msg.type.toLowerCase())}...</span></div>`;
  }

  resolveMediaDownloadUrl(msg.mediaUrl)
    .then((url) => {
      if (url) {
        resolvedMediaUrls.set(msg.id, url);
        attach(url);
      } else {
        renderRetry('Media not found');
      }
    })
    .catch(() => renderRetry('Unable to load media'));
}

function buildWebTimelineEntries(msgs = []) {
  const entries = [];
  let i = 0;
  while (i < msgs.length) {
    const first = msgs[i];
    const eligible = !first.deletedForEveryone && (first.type === 'IMAGE' || first.type === 'VIDEO');
    if (!eligible) {
      entries.push({ kind: 'single', msg: first, timestamp: first.createdAt });
      i++;
      continue;
    }
    const group = [first];
    const senderKey = first.senderId || '__self';
    const firstDay = formatDateLabel(first.createdAt);
    let j = i + 1;
    while (j < msgs.length) {
      const next = msgs[j];
      const nextEligible = !next.deletedForEveryone && (next.type === 'IMAGE' || next.type === 'VIDEO');
      const withinWindow = Math.abs((next.createdAt || 0) - (group[group.length - 1].createdAt || 0)) <= 30000;
      if (nextEligible && (next.senderId || '__self') === senderKey && formatDateLabel(next.createdAt) === firstDay && withinWindow) {
        group.push(next);
        j++;
      } else {
        break;
      }
    }
    if (group.length >= 2) {
      entries.push({ kind: 'album', items: group, timestamp: group[0].createdAt });
    } else {
      entries.push({ kind: 'single', msg: first, timestamp: first.createdAt });
    }
    i = j;
  }
  return entries;
}

function renderChatSelectionBar(conv, combinedMsgs) {
  const bar = document.getElementById('chatSelectionBar');
  if (!bar) return;
  const selIds = appState.selectedMessageIds;
  if (!conv || !selIds || selIds.size === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  const selectedMsgs = combinedMsgs.filter((m) => selIds.has(m.id) && !m.isOptimistic);
  const savable = selectedMsgs.filter((m) => !m.deletedForEveryone && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(m.type));
  bar.style.display = 'flex';
  bar.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;">
      <button type="button" id="selExitBtn" class="nc-icon-btn" style="width:30px;height:30px;" title="Cancel">✕</button>
      <strong style="font-size:13.5px;color:var(--nc-purple);">Selected (${selIds.size})</strong>
    </div>
    <div style="display:flex;align-items:center;gap:6px;">
      <button type="button" id="selAllBtn" class="nc-btn-secondary" style="height:30px;padding:0 10px;font-size:12px;">${selIds.size === combinedMsgs.filter((m) => !m.isOptimistic).length ? 'Clear' : 'Select All'}</button>
      ${savable.length ? `<button type="button" id="selSaveBtn" class="nc-btn-secondary" style="height:30px;padding:0 10px;font-size:12px;color:var(--nc-purple);">Save (${savable.length})</button>` : ''}
      <button type="button" id="selDeleteBtn" class="nc-btn-secondary" style="height:30px;padding:0 10px;font-size:12px;color:var(--nc-error);border-color:rgba(239,68,68,0.35);">Delete</button>
    </div>
  `;
  document.getElementById('selExitBtn')?.addEventListener('click', () => {
    appState.selectedMessageIds.clear();
    renderMessages();
  });
  document.getElementById('selAllBtn')?.addEventListener('click', () => {
    const selectable = combinedMsgs.filter((m) => !m.isOptimistic).map((m) => m.id);
    if (selIds.size === selectable.length) appState.selectedMessageIds.clear();
    else appState.selectedMessageIds = new Set(selectable);
    renderMessages();
  });
  document.getElementById('selSaveBtn')?.addEventListener('click', async () => {
    let savedCount = 0;
    for (const m of savable) {
      try {
        const u = resolvedMediaUrls.get(m.id) || await resolveMediaDownloadUrl(m.mediaUrl);
        if (u) {
          resolvedMediaUrls.set(m.id, u);
          const ext = m.type === 'VIDEO' ? 'mp4' : m.type === 'IMAGE' ? 'jpg' : 'pdf';
          await downloadMediaToDevice(u, m.fileName || `netchat_${m.id}.${ext}`);
          savedCount++;
        }
      } catch {}
    }
    appState.selectedMessageIds.clear();
    renderMessages();
    showToast(savedCount > 0 ? `Saved ${savedCount} file(s)` : 'Could not save selected media');
  });
  document.getElementById('selDeleteBtn')?.addEventListener('click', () => {
    const allOutActive = selectedMsgs.length > 0 && selectedMsgs.every((m) => m.senderId === currentUser?.uid && !m.deletedForEveryone);
    openAppModal(`
      <h3>Delete ${selectedMsgs.length} ${selectedMsgs.length === 1 ? 'message' : 'messages'}?</h3>
      <p style="font-size:13px;color:var(--nc-text-dim);margin-bottom:14px;">${allOutActive ? 'Delete for everyone in this chat or only hide on this device.' : 'Selected messages will be removed on this device.'}</p>
      <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
        <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
        <button type="button" id="bulkDelMeBtn" class="nc-btn-secondary">Delete for me</button>
        ${allOutActive ? '<button type="button" id="bulkDelEveryoneBtn" class="nc-btn-primary" style="background:var(--nc-error);height:38px;">Delete for everyone</button>' : ''}
      </div>
    `);
    document.getElementById('bulkDelMeBtn')?.addEventListener('click', () => {
      selectedMsgs.forEach((m) => store?.hideMessageForMe(m.id));
      appState.selectedMessageIds.clear();
      closeAppModal();
      renderMessages();
      showToast(`${selectedMsgs.length} hidden for me`);
    });
    document.getElementById('bulkDelEveryoneBtn')?.addEventListener('click', async () => {
      try {
        await bulkDeleteMessagesForEveryone(conv.chatId, selectedMsgs.map((m) => m.id));
        appState.selectedMessageIds.clear();
        closeAppModal();
        renderMessages();
        showToast(`Deleted ${selectedMsgs.length} message(s) for everyone`);
      } catch (err) {
        showToast(err?.message || 'Bulk delete failed');
      }
    });
  });
}

function renderMessages() {
  renderMessagesListInto(document.getElementById('messagesArea'), getActiveConversation(), appState.messages, 1);
}

function renderMessagesListInto(area, conv, msgs, paneNum = 1) {
  if (!area || !conv) return;

  const activeOpts = (appState.optimisticUploads || []).filter((o) => o.chatId === conv.chatId);
  const combinedMsgs = activeOpts.length ? [...msgs, ...activeOpts] : msgs;
  const allMediaInChat = combinedMsgs.filter((m) => !m.deletedForEveryone && (m.type === 'IMAGE' || m.type === 'VIDEO'));

  if (paneNum === 1) {
    renderChatSelectionBar(conv, combinedMsgs);
  }
  const selectionMode = paneNum === 1 && appState.selectedMessageIds.size > 0;
  const selSig = paneNum === 1 ? [...appState.selectedMessageIds].sort().join(',') : '';

  const wasNearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 140;

  const fingerprint = combinedMsgs
    .map((m) => `${m.id}:${m.text}:${m.mediaUrl || ''}:${m.uploadPct || 0}:${m.edited}:${m.deletedForEveryone}:${m.expiresAt || 0}:${getMessageStatusForUi(m, conv.peerUid, conv.isGroup)}`)
    .join('|') + `|SEL:${selSig}`;
  if (area.dataset.fingerprint === fingerprint && area.dataset.chatId === conv.chatId) {
    return;
  }

  const prevChatId = area.dataset.chatId;
  area.dataset.fingerprint = fingerprint;
  area.dataset.chatId = conv.chatId;

  if (combinedMsgs.length === 0) {
    area.innerHTML = `<div class="nc-date-sep">Say hello to ${escapeHtml(conv.name)}!</div>`;
    return;
  }

  const senderPalette = ['#8B5CF6', '#06B6D4', '#EC4899', '#10B981', '#F59E0B', '#3B82F6'];
  const getSenderColor = (uid = '') => {
    let h = 0;
    for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) | 0;
    return senderPalette[Math.abs(h) % senderPalette.length];
  };

  const existingNodes = new Map();
  if (prevChatId === conv.chatId && !selectionMode && !selSig) {
    area.querySelectorAll('.nc-msg-row[data-msg-id]').forEach((node) => {
      existingNodes.set(node.dataset.msgId, node);
    });
  }

  const frag = document.createDocumentFragment();
  let lastDateLabel = '';
  const timelineEntries = buildWebTimelineEntries(combinedMsgs);

  const toggleSelect = (id) => {
    if (!id || String(id).startsWith('opt_')) return;
    if (appState.selectedMessageIds.has(id)) appState.selectedMessageIds.delete(id);
    else appState.selectedMessageIds.add(id);
    renderMessages();
  };

  for (const entry of timelineEntries) {
    const dateLabel = formatDateLabel(entry.timestamp);
    if (dateLabel !== lastDateLabel) {
      lastDateLabel = dateLabel;
      const sep = document.createElement('div');
      sep.className = 'nc-date-sep';
      sep.textContent = dateLabel;
      frag.appendChild(sep);
    }

    if (entry.kind === 'album') {
      const items = entry.items;
      const first = items[0];
      const isOut = first.senderId === currentUser?.uid;
      const row = document.createElement('div');
      const albumAllSel = items.every((m) => appState.selectedMessageIds.has(m.id));
      row.className = `nc-msg-row ${isOut ? 'out' : 'in'} ${albumAllSel ? 'selected' : ''}`;
      const memberProf = conv.isGroup ? (conv.group?.members || []).find((m) => m.uid === first.senderId) : null;
      const effSenderName = first.senderName || memberProf?.name || (conv.isGroup ? 'Member' : conv.name);
      const effAvatarUrl = conv.isGroup ? (memberProf?.photoUrl || '') : conv.photoURL;
      const incomingAvatarHtml = !isOut
        ? `<div class="nc-msg-avatar" style="background:${escapeHtml(conv.isGroup ? getSenderColor(first.senderId) : (conv.color || 'var(--nc-purple)'))};">${effAvatarUrl
          ? `<img src="${escapeHtml(effAvatarUrl)}" alt="${escapeHtml(effSenderName)}">`
          : escapeHtml((effSenderName?.[0] || 'U').toUpperCase())
        }</div>`
        : '';
      const clsCols = items.length === 2 ? 'cols-2' : items.length === 3 ? 'cols-3' : 'cols-4';
      const visibleItems = items.slice(0, 4);
      const extraCount = Math.max(0, items.length - 4);
      const lastItem = items[items.length - 1];
      const status = getMessageStatusForUi(lastItem, conv.peerUid, conv.isGroup);
      const tickHtml = isOut && status ? `<span class="${status === 'READ' ? 'nc-tick-read' : ''}">${status === 'SENT' ? '✓' : '✓✓'}</span>` : '';

      row.innerHTML = `
        <div class="nc-msg-bubble-wrap" style="align-items:center;">
          ${selectionMode ? `<button type="button" class="nc-select-check ${albumAllSel ? 'checked' : ''}" data-alb-chk="1">${albumAllSel ? '✓' : ''}</button>` : ''}
          ${incomingAvatarHtml}
          <div class="nc-bubble" style="padding:6px;">
            ${conv.isGroup && !isOut ? `<div style="font-size:11.5px;font-weight:700;color:${getSenderColor(first.senderId)};margin:0 4px 4px;">${escapeHtml(effSenderName)}</div>` : ''}
            <div class="nc-media-album ${clsCols}">
              ${visibleItems.map((m, idx) => {
                const isSel = appState.selectedMessageIds.has(m.id);
                const moreBadge = idx === 3 && extraCount > 0 ? `<div class="nc-album-more-overlay">+${extraCount}</div>` : '';
                const checkPill = selectionMode ? `<div class="nc-album-tile-check ${isSel ? 'checked' : ''}">${isSel ? '✓' : ''}</div>` : '';
                return `<div class="nc-album-tile ${isSel ? 'selected' : ''}" data-tile-idx="${idx}">${checkPill}<div class="nc-album-media-slot" style="width:100%;height:100%;"></div>${moreBadge}</div>`;
              }).join('')}
            </div>
            <div class="nc-msg-footer" style="padding:2px 4px 0;">
              <span>${items.length} items • ${formatTime(lastItem.createdAt)}</span>
              ${tickHtml}
            </div>
          </div>
        </div>
      `;
      row.querySelector('[data-alb-chk]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        items.forEach((m) => {
          if (albumAllSel) appState.selectedMessageIds.delete(m.id);
          else appState.selectedMessageIds.add(m.id);
        });
        renderMessages();
      });

      visibleItems.forEach((m, idx) => {
        const tileEl = row.querySelector(`[data-tile-idx="${idx}"]`);
        const slot = tileEl?.querySelector('.nc-album-media-slot');
        if (slot) {
          if (m.isOptimistic && m.localPreviewUrl) {
            slot.innerHTML = m.type === 'VIDEO'
              ? `<video src="${escapeHtml(m.localPreviewUrl)}" muted playsInline style="width:100%;height:100%;object-fit:cover;"></video><div class="nc-upload-overlay"><span data-opt-pct="${escapeHtml(m.id)}">${Math.round(m.uploadPct || 0)}%</span></div>`
              : `<img src="${escapeHtml(m.localPreviewUrl)}" alt="Photo"><div class="nc-upload-overlay"><span data-opt-pct="${escapeHtml(m.id)}">${Math.round(m.uploadPct || 0)}%</span></div>`;
          } else {
            const mediaSrcToLoad = m.type === 'VIDEO' ? (m.thumbnailUrl || m.mediaUrl) : m.mediaUrl;
            const cachedUrl = resolvedMediaUrls.get(m.type === 'VIDEO' && m.thumbnailUrl ? `${m.id}_thumb` : m.id);
            const paintTile = (u) => {
              slot.innerHTML = `<img src="${escapeHtml(u || '')}" alt="Media" loading="lazy">${m.type === 'VIDEO' && !(idx === 3 && extraCount > 0) ? '<div class="nc-video-play-pill" style="width:34px;height:34px;font-size:13px;">▶</div>' : ''}`;
            };
            if (cachedUrl) paintTile(cachedUrl);
            else {
              slot.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;">${m.type === 'VIDEO' ? '▶ Video' : '...'}</div>`;
              if (mediaSrcToLoad) {
                resolveMediaDownloadUrl(mediaSrcToLoad).then((u) => {
                  if (u) {
                    resolvedMediaUrls.set(m.type === 'VIDEO' && m.thumbnailUrl ? `${m.id}_thumb` : m.id, u);
                    paintTile(u);
                  }
                }).catch(() => {});
              }
            }
          }
        }
        let holdTimer = null;
        tileEl?.addEventListener('pointerdown', () => {
          holdTimer = setTimeout(() => { holdTimer = null; toggleSelect(m.id); }, 480);
        });
        tileEl?.addEventListener('pointerup', () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } });
        tileEl?.addEventListener('pointerleave', () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } });
        tileEl?.addEventListener('click', () => {
          if (selectionMode) {
            toggleSelect(m.id);
          } else {
            const targetIdx = allMediaInChat.findIndex((x) => x.id === m.id);
            openAlbumLightbox(allMediaInChat, targetIdx >= 0 ? targetIdx : 0);
          }
        });
      });

      frag.appendChild(row);
      continue;
    }

    const msg = entry.msg;
    const isOut = msg.senderId === currentUser?.uid;
    const status = getMessageStatusForUi(msg, conv.peerUid, conv.isGroup);
    const sig = `${msg.text}|${msg.mediaUrl || ''}|${msg.uploadPct || 0}|${msg.edited}|${msg.deletedForEveryone}|${status}|${selSig}`;
    const existing = existingNodes.get(msg.id);

    if (existing && existing.dataset.sig === sig) {
      frag.appendChild(existing);
      continue;
    }

    const isSelected = appState.selectedMessageIds.has(msg.id);
    const row = document.createElement('div');
    row.className = `nc-msg-row ${isOut ? 'out' : 'in'} ${isSelected ? 'selected' : ''}`;
    row.dataset.msgId = msg.id;
    row.dataset.sig = sig;

    const replyHtml =
      msg.replyTo && !msg.deletedForEveryone
        ? `<div class="nc-reply-quote"><strong>${escapeHtml(msg.replyTo.sender || 'Reply')}</strong><span>${escapeHtml(msg.replyTo.text || '')}</span></div>`
        : '';

    const tickHtml =
      isOut && status ? `<span class="${status === 'READ' ? 'nc-tick-read' : ''}">${status === 'SENT' ? '✓' : '✓✓'}</span>` : '';

    const memberProf = conv.isGroup ? (conv.group?.members || []).find((m) => m.uid === msg.senderId) : null;
    const effSenderName = msg.senderName || memberProf?.name || (conv.isGroup ? 'Member' : conv.name);
    const effAvatarUrl = conv.isGroup ? (memberProf?.photoUrl || '') : conv.photoURL;
    const senderHeaderHtml = conv.isGroup && !isOut && !msg.deletedForEveryone
      ? `<div style="font-size:11.5px;font-weight:700;color:${getSenderColor(msg.senderId)};margin-bottom:2px;">${escapeHtml(effSenderName)}</div>`
      : '';

    const incomingAvatarHtml = !isOut
      ? `<div class="nc-msg-avatar" style="background:${escapeHtml(conv.isGroup ? getSenderColor(msg.senderId) : (conv.color || 'var(--nc-purple)'))};">${effAvatarUrl
        ? `<img src="${escapeHtml(effAvatarUrl)}" alt="${escapeHtml(effSenderName)}">`
        : escapeHtml((effSenderName?.[0] || 'U').toUpperCase())
      }</div>`
      : '';

    const showTextLine = msg.deletedForEveryone || msg.type === 'TEXT' || (!msg.mediaUrl && !msg.localPreviewUrl);
    const rawMsgText = String(msg.text || '');
    const isAutoPilotMsg = !msg.deletedForEveryone && /^✨\s*Auto-Pilot\s*[•:\-]/i.test(rawMsgText);
    const displayMsgText = isAutoPilotMsg ? rawMsgText.replace(/^✨\s*Auto-Pilot\s*[•:\-]\s*/i, '') : rawMsgText;
    const autoPilotBadgeHtml = isAutoPilotMsg ? '<div class="nc-autopilot-badge">✨ Auto-Pilot</div>' : '';
    const isSavableSingle = !msg.deletedForEveryone && !msg.isOptimistic && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(msg.type);
    row.innerHTML = `
      <div class="nc-msg-bubble-wrap" style="align-items:center;">
        ${selectionMode ? `<button type="button" class="nc-select-check ${isSelected ? 'checked' : ''}" data-act="toggle-sel">${isSelected ? '✓' : ''}</button>` : ''}
        ${incomingAvatarHtml}
        <div class="nc-bubble ${msg.deletedForEveryone ? 'deleted' : ''}">
          ${senderHeaderHtml}
          ${autoPilotBadgeHtml}
          ${replyHtml}
          <div class="nc-media-slot"></div>
          ${showTextLine ? `<div>${escapeHtml(displayMsgText)}</div>` : ''}
          <div class="nc-msg-footer">
            ${msg.expiresAt > 0 && !msg.deletedForEveryone ? '<span title="24h Auto-Delete">⏱ 24h</span>' : ''}
            ${msg.edited && !msg.deletedForEveryone ? '<span>edited</span>' : ''}
            <span>${formatTime(msg.createdAt)}</span>
            ${tickHtml}
          </div>
        </div>
      </div>
      ${!msg.deletedForEveryone && !msg.isOptimistic && !selectionMode
        ? `<div class="nc-msg-actions">
               <button type="button" class="nc-msg-action-btn" data-act="select">Select</button>
               <button type="button" class="nc-msg-action-btn" data-act="reply">Reply</button>
               ${isSavableSingle ? '<button type="button" class="nc-msg-action-btn" data-act="save">Save</button>' : ''}
               <button type="button" class="nc-msg-action-btn" data-act="forward">Forward</button>
               <button type="button" class="nc-msg-action-btn" data-act="share">Share</button>
               ${isOut && msg.type === 'TEXT' ? '<button type="button" class="nc-msg-action-btn" data-act="edit">Edit</button>' : ''}
               ${isOut ? '<button type="button" class="nc-msg-action-btn" data-act="delete">Delete</button>' : ''}
             </div>`
        : ''
      }
    `;

    if ((msg.mediaUrl || msg.localPreviewUrl) && !msg.deletedForEveryone) {
      hydrateMediaNode(row.querySelector('.nc-media-slot'), msg);
    }

    if (paneNum === 1 && !msg.isOptimistic) {
      let rowHoldTimer = null;
      row.addEventListener('pointerdown', (ev) => {
        if (ev.target?.closest('button, a, video, audio')) return;
        rowHoldTimer = setTimeout(() => { rowHoldTimer = null; toggleSelect(msg.id); }, 480);
      });
      row.addEventListener('pointerup', () => { if (rowHoldTimer) { clearTimeout(rowHoldTimer); rowHoldTimer = null; } });
      row.addEventListener('pointerleave', () => { if (rowHoldTimer) { clearTimeout(rowHoldTimer); rowHoldTimer = null; } });
      if (selectionMode) {
        row.addEventListener('click', (ev) => {
          ev.stopPropagation();
          toggleSelect(msg.id);
        });
      }
    }

    row.querySelector('[data-act="toggle-sel"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSelect(msg.id);
    });
    row.querySelector('[data-act="select"]')?.addEventListener('click', () => {
      toggleSelect(msg.id);
    });
    row.querySelector('[data-act="save"]')?.addEventListener('click', async () => {
      try {
        const u = resolvedMediaUrls.get(msg.id) || await resolveMediaDownloadUrl(msg.mediaUrl);
        if (!u) return showToast('Media URL unavailable');
        resolvedMediaUrls.set(msg.id, u);
        const ext = msg.type === 'VIDEO' ? 'mp4' : msg.type === 'IMAGE' ? 'jpg' : 'pdf';
        await downloadMediaToDevice(u, msg.fileName || `netchat_${msg.id}.${ext}`);
        showToast('Saved to downloads');
      } catch (e) { showToast(e?.message || 'Save failed'); }
    });

    row.querySelector('[data-act="reply"]')?.addEventListener('click', () => {
      const rep = {
        id: msg.id,
        text: msg.text,
        sender: isOut ? 'You' : conv.name,
      };
      if (paneNum === 2) {
        appState.secondaryReplyTo = rep;
        renderReplyBanner2();
        document.getElementById('composerInput2')?.focus();
      } else {
        appState.replyTo = rep;
        renderReplyBanner();
        document.getElementById('composerInput')?.focus();
      }
    });

    row.querySelector('[data-act="forward"]')?.addEventListener('click', () => {
      openForwardModal(msg);
    });

    row.querySelector('[data-act="share"]')?.addEventListener('click', async () => {
      try {
        const resolvedUrl = msg.mediaUrl
          ? (resolvedMediaUrls.get(msg.id) || await resolveMediaDownloadUrl(msg.mediaUrl))
          : null;
        const res = await shareMediaOrMessage({
          resolvedUrl,
          filename: msg.fileName || `netchat_${msg.id}`,
          mimeType: msg.mimeType || undefined,
          text: msg.type === 'TEXT' ? msg.text : undefined,
        });
        if (res.method === 'copied') showToast('Message copied to clipboard');
        else if (res.method === 'downloaded') showToast('Saved file for sharing');
      } catch (err) {
        showToast(err?.message || 'Unable to share message');
      }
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

/* ================= VOICE ASSISTANT UI PILL & ORB ================= */
function updateVoiceOrbState() {
  const orb = document.getElementById('voiceMicOrbBtn');
  if (!orb) return;
  const s = getWebSettings(currentUser?.uid);
  const mode = voiceController?.mode || 'IDLE';
  const listening = mode === 'COMMAND' || mode === 'DISAMBIG' || mode === 'VOICE_NOTE' || mode === 'INCOMING_CALL';
  orb.classList.toggle('listening', listening);
  orb.classList.toggle('wake-ready', !listening && Boolean(s.voiceWakeWordEnabled));
}

function renderVoiceAssistantPill(vState) {
  updateVoiceOrbState();
  const pill = document.getElementById('voiceAssistantPill');
  if (!pill) return;
  if (!vState?.isVisible) {
    pill.style.display = 'none';
    pill.innerHTML = '';
    return;
  }

  const isActivelyListening = ['COMMAND', 'DISAMBIG', 'AWAITING_BODY', 'VOICE_NOTE', 'INCOMING_CALL'].includes(vState.mode);
  const eqHtml = isActivelyListening
    ? '<span style="font-size:10.5px;font-weight:700;padding:3px 8px;border-radius:999px;background:rgba(139,92,246,0.14);color:var(--nc-purple);white-space:nowrap;">Listening... Keep Talking</span><div class="nc-voice-eq"><span></span><span></span><span></span><span></span><span></span></div>'
    : '';
  const candidatesHtml = Array.isArray(vState.candidates) && vState.candidates.length
    ? `<div class="nc-voice-candidates">
        ${vState.candidates
      .map((c, idx) => `<button type="button" class="nc-voice-chip" data-voice-pick="${idx}">${escapeHtml(c.name || c.email || 'Contact')}</button>`)
      .join('')}
       </div>`
    : '';

  pill.style.display = 'flex';
  pill.innerHTML = `
    <div class="nc-voice-pill-top">
      <div class="nc-voice-orb wake-ready" style="width:38px;height:38px;cursor:default;">
        <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
        </svg>
      </div>
      <div style="flex:1;min-width:0;">
        <div style="font-size:14px;font-weight:700;color:var(--nc-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(vState.actionTitle || 'Hey Netchat')}</div>
        ${vState.actionSubtitle ? `<div style="font-size:12px;font-weight:600;color:var(--nc-purple);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(vState.actionSubtitle)}</div>` : ''}
      </div>
      ${eqHtml}
      <button type="button" id="voicePillCancelBtn" class="nc-btn-secondary" style="height:30px;padding:0 10px;font-size:12px;color:var(--nc-error);">✕ Close</button>
    </div>
    ${vState.transcript ? `<div class="nc-voice-transcript">"${escapeHtml(vState.transcript)}"</div>` : ''}
    ${vState.memoryAction?.chatId ? `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
        <span style="font-size:11.5px;color:var(--nc-text-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(vState.memoryAction.contactName || 'Chat')}: ${escapeHtml(vState.memoryAction.snippet || '')}</span>
        <button type="button" id="voiceJumpMemoryBtn" class="nc-voice-chip" style="background:var(--nc-grad-primary);color:#fff;border:none;flex-shrink:0;">Jump to Message</button>
      </div>
    ` : ''}
    ${vState.draftPreview ? `
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">
        <textarea id="voiceDraftPreviewInput" class="nc-input" rows="7" style="width:100%;font-family:inherit;font-size:12.5px;line-height:1.45;padding:10px;resize:vertical;">${escapeHtml(vState.draftPreview.draftText || '')}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
          <button type="button" id="voiceDraftDiscardBtn" class="nc-btn-secondary" style="height:32px;padding:0 12px;font-size:12px;">Discard</button>
          <button type="button" id="voiceDraftSendTextBtn" class="${vState.draftPreview.asPdf ? 'nc-btn-secondary' : 'nc-btn-primary'}" style="height:32px;padding:0 13px;font-size:12px;">Send as Text</button>
          <button type="button" id="voiceDraftSendPdfBtn" class="${vState.draftPreview.asPdf ? 'nc-btn-primary' : 'nc-btn-secondary'}" style="height:32px;padding:0 13px;font-size:12px;">Send as PDF</button>
        </div>
      </div>
    ` : ''}
    ${candidatesHtml}
  `;

  document.getElementById('voicePillCancelBtn')?.addEventListener('click', () => voiceController?.cancel());
  document.getElementById('voiceDraftDiscardBtn')?.addEventListener('click', () => voiceController?.cancel());
  document.getElementById('voiceDraftSendTextBtn')?.addEventListener('click', async () => {
    const edited = document.getElementById('voiceDraftPreviewInput')?.value ?? vState.draftPreview?.draftText;
    await voiceController?.confirmDraftSend(edited);
  });
  document.getElementById('voiceDraftSendPdfBtn')?.addEventListener('click', async () => {
    const edited = document.getElementById('voiceDraftPreviewInput')?.value ?? vState.draftPreview?.draftText;
    await voiceController?.confirmDraftSendAsPdf(edited);
  });
  document.getElementById('voiceJumpMemoryBtn')?.addEventListener('click', () => {
    const act = vState.memoryAction;
    if (!act?.chatId) return;
    switchTab('chats');
    openChatInUi(act.chatId);
    setTimeout(() => {
      if (!act.messageId) return;
      const targetRow = document.querySelector(`.nc-msg-row[data-msg-id="${CSS.escape(act.messageId)}"]`);
      if (targetRow) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetRow.classList.add('nc-highlight-flash');
        setTimeout(() => targetRow.classList.remove('nc-highlight-flash'), 2400);
      }
    }, 260);
  });
  pill.querySelectorAll('[data-voice-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.voicePick);
      const chosen = vState.candidates?.[idx];
      if (chosen) voiceController?.pickCandidate(chosen);
    });
  });
}

/* ================= CALL OVERLAY RENDERING ================= */
function renderCallOverlay(callState) {
  appState.call = callState;
  if (callState.notice) showToast(callState.notice);

  const s = callState.session;
  if (s && s.callId && s.callId !== lastLoggedCallId && (callState.state === 'OUTGOING_RINGING' || callState.state === 'INCOMING_RINGING')) {
    lastLoggedCallId = s.callId;
    const isOutgoing = s.callerUid === currentUser?.uid;
    appState.callLogs.unshift({
      id: s.callId,
      peerUid: isOutgoing ? s.receiverUid : s.callerUid,
      peerName: isOutgoing ? (s.receiverName || s.receiverEmail || 'Contact') : (s.callerName || s.callerEmail || 'Contact'),
      isVideo: Boolean(s.isVideo),
      isOutgoing,
      isMissed: false,
      at: Date.now(),
    });
    saveUserCalls();
    if (appState.activeTab === 'calls') renderActiveTabPane();
  }

  const incomingModal = document.getElementById('incomingCallModal');
  const activeOverlay = document.getElementById('activeCallOverlay');
  if (!incomingModal || !activeOverlay) return;

  if (callState.state === 'INCOMING_RINGING' && s) {
    incomingModal.style.display = 'flex';
    activeOverlay.style.display = 'none';
    document.getElementById('incomingCallAvatar').textContent = (s.callerName?.[0] || 'C').toUpperCase();
    document.getElementById('incomingCallName').textContent = s.callerName;
    document.getElementById('incomingCallSubtitle').textContent = s.isVideo ? 'Incoming Video Call...' : 'Incoming Voice Call...';
    if (s.callId && lastAnnouncedIncomingCallId !== s.callId) {
      lastAnnouncedIncomingCallId = s.callId;
      voiceController?.onIncomingCallRinging(
        s.callerName || s.callerEmail || 'Netchat Contact',
        Boolean(s.isVideo),
        callController?.tonePlayer
      );
    }
    return;
  }

  if (lastAnnouncedIncomingCallId) {
    lastAnnouncedIncomingCallId = null;
    voiceController?.onIncomingCallEnded();
  }
  incomingModal.style.display = 'none';
  if (callState.state === 'IDLE' || !s) {
    voiceController?.onActiveCallEnded();
    activeOverlay.style.display = 'none';
    activeOverlay.classList.remove('minimized', 'audio-only');
    activeOverlay.style.left = '';
    activeOverlay.style.top = '';
    callUiState.isMinimized = false;
    callUiState.isSelfExpanded = false;
    callUiState.showFilters = false;
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => { });
    }
    return;
  }

  activeOverlay.style.display = 'flex';
  voiceController?.onActiveCallState(callState.state);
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

  const miniNameEl = document.getElementById('callMiniName');
  const miniTimeEl = document.getElementById('callMiniTime');
  if (miniNameEl) miniNameEl.textContent = peerName;
  if (miniTimeEl) miniTimeEl.textContent = statusText;

  activeOverlay.classList.toggle('minimized', callUiState.isMinimized);
  activeOverlay.classList.toggle('audio-only', !s.isVideo);
  if (callUiState.isMinimized) {
    const pad = 20;
    const isLeft = callUiState.miniCorner.includes('left');
    const isTop = callUiState.miniCorner.includes('top');
    const w = activeOverlay.offsetWidth || (s.isVideo ? 224 : 264);
    const h = activeOverlay.offsetHeight || (s.isVideo ? 304 : 92);
    activeOverlay.style.left = `${isLeft ? pad : Math.max(pad, window.innerWidth - w - pad)}px`;
    activeOverlay.style.top = `${isTop ? pad : Math.max(pad, window.innerHeight - h - pad)}px`;
  } else {
    activeOverlay.style.left = '';
    activeOverlay.style.top = '';
  }

  const remoteVidEl = document.getElementById('callRemoteVideo');
  const localVidEl = document.getElementById('callLocalVideo');
  const primaryBadge = document.getElementById('callPrimaryBadge');
  const pipBadge = document.getElementById('callPipBadge');
  const stageEl = document.getElementById('callStageEl');

  const showRemoteVideo = Boolean(s.isVideo && callState.hasRemoteVideo);
  const showLocalVideo = Boolean(s.isVideo && !callState.isVideoOff);
  const swapSelf = Boolean(s.isVideo && callUiState.isSelfExpanded && showLocalVideo);

  if (remoteVidEl && localVidEl) {
    remoteVidEl.classList.toggle('nc-video-primary', !swapSelf);
    remoteVidEl.classList.toggle('nc-video-pip', swapSelf);
    localVidEl.classList.toggle('nc-video-primary', swapSelf);
    localVidEl.classList.toggle('nc-video-pip', !swapSelf);

    remoteVidEl.style.display = showRemoteVideo ? 'block' : 'none';
    localVidEl.style.display = (!callUiState.isMinimized || swapSelf) && showLocalVideo ? 'block' : 'none';
    if (callUiState.isMinimized && showRemoteVideo && !swapSelf) {
      remoteVidEl.style.display = 'block';
    }
    if (remoteVidEl.style.display === 'block' && remoteVidEl.srcObject && remoteVidEl.paused) {
      remoteVidEl.play?.().catch(() => { });
    }
    if (localVidEl.style.display === 'block' && localVidEl.srcObject && localVidEl.paused) {
      localVidEl.play?.().catch(() => { });
    }

    const activePipEl = swapSelf ? (showRemoteVideo ? remoteVidEl : null) : (showLocalVideo ? localVidEl : null);
    if (!callUiState.isMinimized && activePipEl && stageEl) {
      requestAnimationFrame(() => positionPipInCorner(callUiState.pipCorner, activePipEl, stageEl));
    }
    if (primaryBadge) {
      const showPrimaryBadge = !callUiState.isMinimized && s.isVideo && (swapSelf ? showLocalVideo : showRemoteVideo);
      primaryBadge.style.display = showPrimaryBadge ? 'inline-flex' : 'none';
      const activeFilterObj = VIDEO_CALL_FILTERS.find((f) => f.id === (callState.filterId || 'normal'));
      primaryBadge.textContent = swapSelf
        ? (activeFilterObj && activeFilterObj.id !== 'normal' ? `You • ${activeFilterObj.name}` : 'You')
        : peerName;
    }
    if (pipBadge) {
      pipBadge.style.display = !callUiState.isMinimized && Boolean(activePipEl) ? 'inline-flex' : 'none';
      pipBadge.textContent = swapSelf ? peerName : 'You';
    }
  }

  const showingAnyPrimaryVideo = (swapSelf && showLocalVideo) || (!swapSelf && showRemoteVideo);
  document.getElementById('callAvatarFallback').style.display = showingAnyPrimaryVideo ? 'none' : 'flex';
  document.getElementById('callVideoBtn').style.display = s.isVideo ? 'inline-flex' : 'none';

  const canSysPip = Boolean(s.isVideo && 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled);
  const sysPipBtn = document.getElementById('callSysPipBtn');
  if (sysPipBtn) sysPipBtn.style.display = canSysPip ? 'inline-flex' : 'none';

  const filterBtn = document.getElementById('callFilterBtn');
  const topFilterBtn = document.getElementById('callTopFilterBtn');
  const filterStrip = document.getElementById('callFilterStrip');
  const activeFilterId = callState.filterId || 'normal';
  const activeFilterObj = VIDEO_CALL_FILTERS.find((f) => f.id === activeFilterId) || VIDEO_CALL_FILTERS[0];
  if (filterBtn) {
    filterBtn.style.display = s.isVideo ? 'inline-flex' : 'none';
    filterBtn.classList.toggle('active', callUiState.showFilters || activeFilterId !== 'normal');
  }
  if (topFilterBtn) {
    topFilterBtn.style.display = s.isVideo ? 'inline-flex' : 'none';
    topFilterBtn.classList.toggle('active', callUiState.showFilters || activeFilterId !== 'normal');
    const lbl = document.getElementById('callTopFilterLabel');
    if (lbl) lbl.textContent = activeFilterId !== 'normal' ? activeFilterObj.name : 'Filters';
  }
  if (filterStrip) {
    filterStrip.style.display = !callUiState.isMinimized && s.isVideo && callUiState.showFilters ? 'flex' : 'none';
    filterStrip.querySelectorAll('[data-filter-id]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filterId === activeFilterId);
    });
  }

  document.getElementById('activeCallCenterHint').textContent = s.isVideo ? 'Connecting video stream...' : 'Encrypted WebRTC P2P Audio';

  document.getElementById('callMuteBtn')?.classList.toggle('active', callState.isMuted);
  document.getElementById('callMiniMuteBtn')?.classList.toggle('active', callState.isMuted);
  document.getElementById('callVideoBtn')?.classList.toggle('active', callState.isVideoOff);

  const ccBtn = document.getElementById('callCcBtn');
  const ccTrBtn = document.getElementById('callCcTranslateBtn');
  const ccTrLbl = document.getElementById('callCcTranslateLabel');
  const subBar = document.getElementById('callLiveSubtitleBar');
  const subOrig = document.getElementById('callLiveSubtitleOriginal');
  const subTrans = document.getElementById('callLiveSubtitleTranslated');
  if (ccBtn) ccBtn.classList.toggle('active', Boolean(callState.captionsEnabled));
  if (ccTrBtn) ccTrBtn.classList.toggle('active', callState.captionTranslateMode && callState.captionTranslateMode !== 'off');
  if (ccTrLbl) {
    ccTrLbl.textContent = callState.captionTranslateMode === 'hi'
      ? '→ Hindi'
      : callState.captionTranslateMode === 'en'
        ? '→ English'
        : 'Translate: Off';
  }
  if (subBar) {
    const showSub = !callUiState.isMinimized && Boolean(callState.captionsEnabled);
    subBar.style.display = showSub ? 'flex' : 'none';
    if (subOrig) {
      subOrig.textContent = callState.liveCaptionOriginal || 'Listening for speech (Live CC)...';
    }
    if (subTrans) {
      subTrans.style.display = callState.captionTranslateMode !== 'off' && callState.liveCaptionTranslated ? 'block' : 'none';
      subTrans.textContent = callState.liveCaptionTranslated || '';
    }
  }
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

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && appState.selectedMessageIds.size > 0) {
    appState.selectedMessageIds.clear();
    renderMessages();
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
    voiceController?.cancel();
    voiceController = null;
    if (typingUnsub) {
      typingUnsub();
      typingUnsub = null;
    }

    currentUser = user;
    if (!user) {
      profileDocUnsub?.();
      profileDocUnsub = null;
      groupsUnsub?.();
      groupsUnsub = null;
      userDocProfile = null;
      appState = {
        activeTab: 'chats',
        conversations: [],
        activeChatId: null,
        messages: [],
        filter: 'all',
        searchQuery: '',
        callsFilter: 'all',
        callLogs: [],
        groupsFilter: 'all',
        groupsSearch: '',
        groups: [],
        statusUpdates: [],
        isBridgeActive: false,
        isPeerTyping: false,
        replyTo: null,
        uploadProgress: null,
        call: { state: 'IDLE', session: null, isMuted: false, isVideoOff: false, durationSec: 0, hasRemoteVideo: false },
      };
      renderAuthView();
      return;
    }

    await syncCurrentUserRegistration(user);
    prewarmIceServers().catch(() => {});
    userDocProfile = await getCurrentUserProfile();
    profileDocUnsub?.();
    profileDocUnsub = observeCurrentUserProfile(user.uid, (nextProf) => {
      if (!nextProf) return;
      userDocProfile = nextProf;
      const railBox = document.getElementById('railAvatarBox');
      if (railBox) {
        const effPhoto = nextProf.useInitialsAvatar ? '' : (nextProf.photoURL || '');
        const disp = nextProf.displayName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'N';
        railBox.innerHTML = effPhoto
          ? `<img src="${escapeHtml(effPhoto)}" alt="${escapeHtml(disp)}">`
          : escapeHtml((disp[0] || 'N').toUpperCase());
      }
    });
    loadUserLocalState(user.uid);
    const loadedSettings = getWebSettings(user.uid);
    applyThemeAndFont(loadedSettings);

    if (loadedSettings.appLockPin) {
      const unlockScreen = () => {
        openAppModal(`
          <h3>Unlock Netchat</h3>
          <p>Enter your 4-digit App Lock PIN to continue.</p>
          <input type="password" id="unlockPinInput" class="nc-modal-input" maxlength="6" inputmode="numeric" placeholder="PIN">
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" id="unlockConfirmBtn" class="nc-btn-primary" style="height:40px;">Unlock</button>
          </div>
        `);
        document.getElementById('closeAppModalBtn')?.remove();
        document.getElementById('unlockConfirmBtn')?.addEventListener('click', () => {
          const val = document.getElementById('unlockPinInput')?.value?.trim();
          if (val === loadedSettings.appLockPin) {
            closeAppModal();
            showToast('Unlocked');
          } else {
            showToast('Incorrect PIN');
          }
        });
      };
      setTimeout(unlockScreen, 250);
    }

    callController = new WebRtcCallController(user.uid, renderCallOverlay);
    callController.startListeningForIncomingCalls();

    voiceController = new WebVoiceAssistantController({
      getIdToken: () => currentUser?.getIdToken?.() || Promise.resolve(null),
      getSettings: () => getWebSettings(currentUser?.uid),
      getSenderProfile: () => ({
        displayName: userDocProfile?.displayName || currentUser?.displayName || '',
        email: currentUser?.email || '',
      }),
      getConversations: () => appState.conversations || [],
      getOpenChat: () => {
        const c = getActiveConversation();
        return c ? { uid: c.peerUid || c.chatId || '', name: c.name || c.email || 'Contact' } : null;
      },
      getRecentMessages: () => {
        const c = getActiveConversation();
        if (c && store?.getMessages) {
          const msgs = store.getMessages(c.chatId) || [];
          if (msgs.length) {
            return msgs.slice(-8).map((m) => ({
              sender: m.senderUid === currentUser?.uid ? `You (to ${c.name || 'Peer'})` : (c.name || 'Peer'),
              text: m.deletedForEveryone ? 'Deleted' : (m.text || m.fileName || '[Media]'),
            }));
          }
        }
        return (appState.conversations || []).slice(0, 6).map((conv) => ({
          sender: conv.name || 'Contact',
          text: `${conv.unreadCount > 0 ? `(${conv.unreadCount} unread) ` : ''}${conv.lastMessageText || ''}`,
        }));
      },
      onDeleteLastMessage: async (targetConv, opts = {}) => {
        const forEveryone = Boolean(opts?.forEveryone);
        const dir = opts?.targetDirection || 'ANY';
        const resolvedConv = targetConv || getActiveConversation();
        const convList = resolvedConv ? [resolvedConv] : [...(appState.conversations || [])];
        for (const conv of convList) {
          const allMsgs = (store?.getMessages?.(conv.chatId) || []).filter((m) => !m.deletedForEveryone);
          if (!allMsgs.length) continue;
          let picked = null;
          if (forEveryone) {
            const outMsgs = allMsgs.filter((m) => m.senderId === currentUser?.uid);
            picked = outMsgs[outMsgs.length - 1] || null;
          } else if (dir === 'INCOMING') {
            const inMsgs = allMsgs.filter((m) => m.senderId !== currentUser?.uid);
            picked = inMsgs[inMsgs.length - 1] || allMsgs[allMsgs.length - 1];
          } else if (dir === 'OUTGOING') {
            const outMsgs = allMsgs.filter((m) => m.senderId === currentUser?.uid);
            picked = outMsgs[outMsgs.length - 1] || allMsgs[allMsgs.length - 1];
          } else {
            picked = allMsgs[allMsgs.length - 1];
          }
          if (picked?.id) {
            if (forEveryone) {
              await deleteMessageForEveryone(conv.chatId, picked.id);
            } else {
              store?.hideMessageForMe(picked.id);
            }
            return { ok: true, forEveryone, name: conv.name || conv.email || 'Contact', text: picked.text || '' };
          }
        }
        return { ok: false };
      },
      onSendText: async (conv, text) => {
        await sendTextMessage({
          chatId: conv.chatId,
          recipientUid: conv.peerUid,
          text,
        });
      },
      onSendPdfDraft: async (conv, text, title, fileName) => {
        const pdfFile = await buildPdfFromText({ title, bodyText: text, fileName });
        await handleFileUpload(pdfFile, 'DOCUMENT', conv);
        showToast(`📄 Sent ${pdfFile.name} & archived in Vault`);
      },
      onSendVoiceNote: async (conv, blob, durationSec) => {
        const wavFile = await convertAudioBlobToWav(blob);
        await handleFileUploadWithVoiceDuration(conv.peerUid, wavFile, durationSec);
      },
      onStartCall: async (conv, isVideo) => {
        await callController?.startOutgoingCall({
          peerUid: conv.peerUid,
          peerName: conv.name,
          peerEmail: conv.email,
          isVideo,
        });
      },
      onAcceptCall: () => callController?.acceptIncomingCall(),
      onRejectCall: () => callController?.rejectIncomingCall(),
      onReadUnread: () => {
        const unread = (appState.conversations || []).filter((c) => c.unreadCount > 0);
        if (!unread.length) return 'You have no unread messages';
        const lines = unread.slice(0, 4).map((c) => `${c.name} sent ${c.lastMessageText || 'a message'}`);
        return `You have ${unread.length} unread chats. ${lines.join('. ')}`;
      },
      onReadContactLast: (conv) => {
        const name = conv.name || conv.email || 'Contact';
        return conv.lastMessageText ? `Last message from ${name}: ${conv.lastMessageText}` : `No recent message from ${name}`;
      },
      onReplyLatest: (bodyText) => {
        const target = [...(appState.conversations || [])].sort((a, b) => (b.lastMessageTimestamp || 0) - (a.lastMessageTimestamp || 0))[0];
        if (!target) return 'No recent contact found';
        sendTextMessage({ chatId: target.chatId, recipientUid: target.peerUid, text: bodyText }).catch(() => { });
        return `Replying to ${target.name || 'Contact'}`;
      },
      onNavigate: (dest, conv) => {
        if (dest === 'OPEN_CHAT' && conv) {
          switchTab('chats');
          openChatInUi(conv.chatId);
          return `Opening chat with ${conv.name || 'Contact'}`;
        }
        if (dest === 'SETTINGS' || dest === 'VOICE_SETTINGS' || dest === 'PRIVACY_SETTINGS') {
          switchTab('profile');
          return dest === 'PRIVACY_SETTINGS'
            ? 'Privacy settings khol di hai'
            : dest === 'VOICE_SETTINGS'
              ? 'Voice Assistant settings khol di hai'
              : 'Settings khol di hai';
        }
        if (dest === 'PROFILE' || dest === 'PROFILE_DP') {
          switchTab('profile');
          return 'Profile aur DP settings khol di hai';
        }
        if (dest === 'ARCHIVED_CHATS') {
          appState.filter = 'all';
          switchTab('chats');
          return 'Archived chats khol di hai';
        }
        if (dest === 'STARRED_MESSAGES') {
          appState.filter = 'favorites';
          switchTab('chats');
          return 'Favorites aur starred messages khol di hai';
        }
        if (dest === 'CALLS') {
          switchTab('calls');
          return 'Opening calls';
        }
        if (dest === 'UPDATES') {
          switchTab('nearby');
          return 'Opening updates';
        }
        if (dest === 'GO_BACK') {
          document.getElementById('ncAppShell')?.classList.remove('chat-open');
          store?.setActiveChat(null);
          return 'Going back';
        }
        appState.filter = dest === 'CHATS_UNREAD' ? 'unread' : dest === 'CHATS_GROUPS' ? 'groups' : dest === 'CHATS_FAVORITES' ? 'favorites' : 'all';
        switchTab('chats');
        return `Showing ${appState.filter} chats`;
      },
      onUpdateSetting: (action) => {
        const uid = currentUser?.uid;
        if (action === 'THEME_DARK') { saveWebSettings(uid, { theme: 'Dark Glass' }); return 'Dark theme enabled'; }
        if (action === 'THEME_PASTEL') { saveWebSettings(uid, { theme: 'Pastel Glass' }); return 'Pastel Glass theme enabled'; }
        if (action === 'THEME_LAVENDER') { saveWebSettings(uid, { theme: 'Soft Lavender' }); return 'Soft Lavender theme enabled'; }
        if (action === 'THEME_MINT') { saveWebSettings(uid, { theme: 'Mint Breeze' }); return 'Mint Breeze theme enabled'; }
        if (action === 'READ_RECEIPTS_OFF') { saveWebSettings(uid, { readReceipts: false }); return 'Blue ticks turned off'; }
        if (action === 'READ_RECEIPTS_ON') { saveWebSettings(uid, { readReceipts: true }); return 'Blue ticks turned on'; }
        if (action === 'WAKE_WORD_OFF') { saveWebSettings(uid, { voiceWakeWordEnabled: false }); return 'Hey Netchat turned off'; }
        if (action === 'WAKE_WORD_ON') { saveWebSettings(uid, { voiceWakeWordEnabled: true }); return 'Hey Netchat turned on'; }
        if (action === 'ANNOUNCE_CALLER_ON') { saveWebSettings(uid, { announceIncomingCaller: true }); return 'Caller announcement enabled'; }
        if (action === 'ANNOUNCE_CALLER_OFF') { saveWebSettings(uid, { announceIncomingCaller: false }); return 'Caller announcement disabled'; }
        if (action === 'CALL_VOICE_ON') { saveWebSettings(uid, { voiceCallAnswerEnabled: true }); return 'Call voice controls enabled'; }
        if (action === 'CALL_VOICE_OFF') { saveWebSettings(uid, { voiceCallAnswerEnabled: false }); return 'Call voice controls disabled'; }
        if (action === 'LAST_SEEN_EVERYONE') { saveWebSettings(uid, { lastSeenVisibility: 'Everyone' }); return 'Last seen set to Everyone'; }
        if (action === 'LAST_SEEN_CONTACTS') { saveWebSettings(uid, { lastSeenVisibility: 'My Contacts' }); return 'Last seen set to My Contacts'; }
        if (action === 'LAST_SEEN_NOBODY') { saveWebSettings(uid, { lastSeenVisibility: 'Nobody' }); return 'Last seen hidden'; }
        if (action === 'SMART_BAR_ON') { saveWebSettings(uid, { chatSmartBarEnabled: true }); return 'Chat Smart Bar enabled'; }
        if (action === 'SMART_BAR_OFF') { saveWebSettings(uid, { chatSmartBarEnabled: false }); return 'Chat Smart Bar disabled'; }
        if (action === 'AUTO_PILOT_ON') { activateAutoPilot(uid, {}); return 'AI Auto-Pilot enabled'; }
        if (action === 'AUTO_PILOT_OFF') { disableAutoPilot(uid); return 'AI Auto-Pilot disabled'; }
        return 'Setting updated';
      },
      onSetAutoPilot: ({ enabled, durationMinutes, status }) => {
        const uid = currentUser?.uid;
        if (!uid) return;
        if (enabled) activateAutoPilot(uid, { status, durationMinutes });
        else disableAutoPilot(uid);
        if (appState.activeTab === 'profile') renderActiveTabPane();
      },
      getMemorySnippets: () => {
        const snippets = [];
        const convById = new Map((appState.conversations || []).map((c) => [c.chatId, c]));
        for (const [chatId, msgs] of (store?.messagesMap?.entries() || [])) {
          const conv = convById.get(chatId);
          const contactName = conv?.name || 'Contact';
          for (const m of msgs.slice(-18)) {
            if (!m.text || m.deletedForEveryone || m.type !== 'TEXT') continue;
            snippets.push({
              messageId: m.id,
              chatId,
              contactName,
              senderName: m.senderId === currentUser?.uid ? `You (to ${contactName})` : contactName,
              formattedTime: formatTime(m.createdAt),
              timestamp: m.createdAt,
              isUnread: m.senderId !== currentUser?.uid && !(m.readBy || []).includes(currentUser?.uid),
              text: m.text.slice(0, 260),
            });
          }
        }
        snippets.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        return snippets.slice(0, 50);
      },
      onCallControl: (action) => {
        if (!callController || callController.state === 'IDLE') return 'No active call right now';
        if (action === 'MUTE_ON' && !callController.isMuted) { callController.toggleMute(); return 'Microphone muted'; }
        if (action === 'MUTE_OFF' && callController.isMuted) { callController.toggleMute(); return 'Microphone unmuted'; }
        if (action === 'CAMERA_OFF' && !callController.isVideoOff) { callController.toggleVideo(); return 'Camera turned off'; }
        if (action === 'CAMERA_ON' && callController.isVideoOff) { callController.toggleVideo(); return 'Camera turned on'; }
        if (action === 'END_CALL') { callController.endCall(); return 'Call cut kar diya hai'; }
        return 'Applied call control';
      },
      onUiChange: renderVoiceAssistantPill,
    });

    renderWorkspaceSkeleton();
    voiceController.refreshPassiveWake();
    updateVoiceOrbState();

    store = new NetchatWebStore(
      user.uid,
      (next) => {
        appState.conversations = next.conversations;
        appState.activeChatId = next.activeChatId;
        appState.messages = next.messages;
        if (appState.activeTab === 'chats') {
          renderChatList();
        }
        renderActiveChatShell();
      },
      async (incomingMsg) => {
        if (!currentUser || !incomingMsg?.text) return;
        if (/^✨\s*(?:Auto-Pilot|AI Twin)/i.test(incomingMsg.text)) return;
        if (document.visibilityState === 'visible' && appState.activeChatId === incomingMsg.chatId) return;
        if (isAiTwinPausedForChat(incomingMsg.chatId)) return;
        const ap = getAutoPilotState(currentUser.uid);
        if (!ap.enabled) return;
        const msgKey = incomingMsg.id || `${incomingMsg.chatId}_${incomingMsg.timestamp || Date.now()}`;
        if (handledAutoPilotMsgIds.has(msgKey)) return;
        handledAutoPilotMsgIds.add(msgKey);
        if (handledAutoPilotMsgIds.size > 300) {
          const first = handledAutoPilotMsgIds.values().next().value;
          handledAutoPilotMsgIds.delete(first);
        }

        const conv = (appState.conversations || []).find((c) => c.peerUid === incomingMsg.senderId || c.chatId === incomingMsg.chatId);
        const senderName = conv?.name || incomingMsg.senderEmail?.split('@')[0] || 'Friend';
        const myName = userDocProfile?.displayName || currentUser.displayName || currentUser.email?.split('@')[0] || 'User';
        const allMsgs = store?.messagesMap?.get(incomingMsg.chatId) || [];
        const contactPersona = learnContactPersona(incomingMsg.chatId, currentUser.uid, allMsgs);
        const safetyCheck = inspectWebSafetyTrigger(incomingMsg.text);
        const threadMsgs = allMsgs
          .filter((m) => !m.deletedForEveryone && m.text)
          .slice(-10)
          .map((m) => ({
            sender: m.senderId === currentUser.uid ? myName : senderName,
            text: String(m.text).slice(0, 180),
          }));

        try {
          let replyText = '';
          let summaryTask = '';
          let priority = safetyCheck.vipAlert ? 'HIGH' : 'MEDIUM';
          let suggestedAction = 'Reply';
          let isVipAlert = safetyCheck.vipAlert;
          let vipReason = safetyCheck.vipReason;
          let respectUsed = contactPersona.respectLevel || 'NEUTRAL';
          let suggestedReplies = [];

          if (safetyCheck.vipAlert) {
            replyText = buildWebSafeDeflection(safetyCheck, contactPersona, senderName);
            summaryTask = safetyCheck.isPayment
              ? `⚠️ Payment/sensitive request from ${senderName}`
              : `⚠️ Photo/file request from ${senderName}`;
            suggestedReplies = safetyCheck.isPayment
              ? ['Main khud dekh ke abhi batata hoon', 'Abhi call kar raha hoon']
              : ['Abhi bhej raha hoon', 'Free hoke share karta hoon'];
          } else {
            const token = await currentUser.getIdToken();
            const bodyStr = JSON.stringify({
              userName: myName,
              statusReason: ap.status,
              incomingSenderName: senderName,
              incomingMessage: incomingMsg.text.slice(0, 360),
              conversationThread: threadMsgs,
              contactPersona,
            });
            for (const ep of [
              'https://netchat-media-api.netchat-media-api.workers.dev/v1/ai/auto-pilot',
              '/api/netchat-media/v1/ai/auto-pilot',
            ]) {
              try {
                const r = await fetch(ep, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: bodyStr,
                });
                if (r.ok) {
                  const j = await r.json();
                  if (j?.replyText) {
                    replyText = j.replyText;
                    summaryTask = j.summaryTask || '';
                    priority = j.priority || 'MEDIUM';
                    suggestedAction = j.suggestedAction || 'Reply';
                    if (j.vipAlert) {
                      isVipAlert = true;
                      vipReason = j.vipReason || 'OUTPUT_SAFETY_BLOCK';
                    }
                    respectUsed = j.respectUsed || respectUsed;
                    suggestedReplies = Array.isArray(j.suggestedReplies) ? j.suggestedReplies : [];
                    break;
                  }
                }
              } catch { }
            }
          }

          replyText = enforceWebTextOnlyReply(replyText, contactPersona, senderName);
          if (isVipAlert) {
            const vipMsg = vipReason === 'MEDIA_REQUEST'
              ? `${senderName} ne photo / file maanga hai — Approve ya Reply karein`
              : `${senderName} ne paise / OTP maange hain — Approve ya Reply karein`;
            showToast(`⚠️ VIP Alert: ${vipMsg}`);
            if ('Notification' in window && Notification.permission === 'granted') {
              try { new Notification(`⚠️ AI Twin VIP Alert • ${senderName}`, { body: vipMsg }); } catch { }
            }
          }

          await sendTextMessage({
            chatId: incomingMsg.chatId,
            recipientUid: incomingMsg.senderId,
            text: `✨ Auto-Pilot • ${replyText}`,
            senderName: myName,
          });
          recordAiTwinReplyInChat(incomingMsg.chatId);
          appendAutoPilotLog(currentUser.uid, {
            chatId: incomingMsg.chatId,
            senderName,
            incomingPreview: incomingMsg.text.slice(0, 80),
            replySent: replyText,
            summaryTask: summaryTask || incomingMsg.text.slice(0, 80),
            priority,
            suggestedAction,
            respectUsed,
            isVipAlert,
            vipReason,
            suggestedReplies,
          });
          if (!isVipAlert) showToast(`✨ AI Twin replied to ${senderName}`);
          if (appState.activeChatId === incomingMsg.chatId) {
            renderAiTwinBanner(getActiveConversation());
          }
        } catch (err) {
          console.warn('[AI Twin] Auto-reply failed:', err?.message || err);
        }
      },
      (docMsg) => {
        if (!currentUser || !docMsg?.id) return;
        const conv = getConversationById(docMsg.chatId);
        indexVaultDocument(currentUser.uid, {
          messageId: docMsg.id,
          chatId: docMsg.chatId,
          chatName: conv?.name || docMsg.senderName || 'Chat',
          senderName: docMsg.senderId === currentUser.uid ? 'You' : (docMsg.senderName || conv?.name || 'Contact'),
          fileName: docMsg.fileName || 'Document.pdf',
          mimeType: docMsg.mimeType || 'application/pdf',
          fileSizeBytes: docMsg.fileSizeBytes || 0,
          mediaUrl: docMsg.mediaUrl || '',
          createdAt: docMsg.createdAt || Date.now(),
          isOutgoing: docMsg.senderId === currentUser.uid,
          sourceType: String(docMsg.mimeType || '').includes('pdf') ? 'PDF_DOC' : 'CHAT_DOC',
        }).catch(() => { });
      }
    );
    store.start();

    appState.vaultItems = loadCachedVaultItems(user.uid);
    vaultUnsub?.();
    vaultUnsub = observeVaultItems(user.uid, (nextVault) => {
      appState.vaultItems = nextVault;
      if (appState.activeTab === 'outbox') renderActiveTabPane();
    });

    clearInterval(expirySweepTimer);
    expirySweepTimer = setInterval(() => {
      store?.purgeExpiredLocalMessages?.();
    }, 60_000);

    appState.groups = loadCachedGroups(user.uid);
    groupsUnsub?.();
    groupsUnsub = observeUserGroups(user.uid, (nextGroups) => {
      appState.groups = nextGroups;
      nextGroups.forEach((g) => store?.ensureMessagesListener?.(g.id));
      if (appState.activeTab === 'groups') renderActiveTabPane();
      if (appState.activeChatId?.startsWith('grp_')) renderActiveChatShell();
    });

    const joinParam = new URLSearchParams(window.location.search).get('join');
    if (joinParam) {
      const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
      window.history.replaceState({}, '', cleanUrl);
      const myName = userDocProfile?.displayName || user.displayName || user.email?.split('@')[0] || 'Member';
      joinGroupByInviteCode(joinParam, myName)
        .then((joinedId) => {
          store?.ensureMessagesListener?.(joinedId);
          switchTab('groups');
          openChatInUi(joinedId);
          showToast('Joined group via invite link!');
        })
        .catch((err) => showToast(err?.message || 'Invite link expired'));
    }
  });
})();
