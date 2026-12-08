import {
  getWebSettings,
  saveWebSettings,
  applyThemeAndFont,
  sendTestWebNotification,
  estimateWebStorageBytes,
  checkLiveLatestRelease,
  getAutoPilotState,
  activateAutoPilot,
  disableAutoPilot,
  getAutoPilotLogs,
  clearAutoPilotLogs,
} from './settingsService.js';
import {
  applyPrivacyVisibility,
  updateCurrentUserProfile,
  updateCurrentUserPhoto,
} from './firebaseClient.js';
import {
  uploadProfileAvatar,
  clearMediaDownloadCache,
  formatFileSize,
} from './mediaService.js';
import {
  listBlockedPeerUsers,
  unblockPeerUser,
} from './chatService.js';

function esc(str = '') {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function renderFullSettingsTab(host, ctx) {
  const {
    currentUser,
    userDocProfile,
    appState,
    resolvedMediaUrls,
    store,
    openAppModal,
    closeAppModal,
    showToast,
    switchTab,
    onProfileUpdated,
    onClearAllChats,
    onSignOut,
  } = ctx;

  const uid = currentUser?.uid || 'guest';
  let settings = getWebSettings(uid);
  applyThemeAndFont(settings);

  const email = currentUser?.email || '';
  const fallbackName = email ? email.split('@')[0].replace(/^\w/, (c) => c.toUpperCase()) : 'Netchat Node';
  const displayName = userDocProfile?.displayName || currentUser?.displayName || fallbackName;
  const handle = userDocProfile?.handle || (email ? `@${email.split('@')[0]}` : '@node');
  const statusMsg = userDocProfile?.statusMessage || 'Offline mesh ready';
  const hasExplicitPhoto = userDocProfile && Object.prototype.hasOwnProperty.call(userDocProfile, 'photoURL');
  let currentPhotoUrl = userDocProfile?.useInitialsAvatar
    ? ''
    : (hasExplicitPhoto ? (userDocProfile.photoURL || '') : (currentUser?.photoURL || ''));
  const fingerprint = userDocProfile?.identityFingerprint || `fp_${uid.slice(0, 16)}`;

  const storageStats = estimateWebStorageBytes(resolvedMediaUrls);
  const storageSizeText = formatFileSize(storageStats.totalBytes) || '0.1 MB';

  const CATEGORY_TITLES = {
    hub: 'Settings & Profile',
    account_privacy: 'Account & Privacy',
    chats_appearance: 'Chats & Appearance',
    auto_pilot: 'AI Auto-Pilot',
    voice_ai: 'Hey Netchat Voice AI',
    notifications_sounds: 'Notifications & Sounds',
    updates_about: 'Updates & About',
  };
  let activeCategory = ctx.initialCategory || 'hub';

  const renderMainSettings = () => {
    settings = getWebSettings(uid);
    const avatarHtml = currentPhotoUrl
      ? `<img src="${esc(currentPhotoUrl)}" alt="${esc(displayName)}">`
      : esc((displayName[0] || 'N').toUpperCase());

    const ap = getAutoPilotState(uid);
    const logs = getAutoPilotLogs(uid);
    const remLabel = ap.enabled
      ? (ap.untilMs > 0
        ? `Active • ${(() => {
            const m = Math.max(1, Math.ceil((ap.untilMs - Date.now()) / 60000));
            return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m left`;
          })()}`
        : 'Active • Until turned off')
      : 'Off • Say "1 ghante ke liye auto-reply laga do"';
    const durLabel =
      ap.durationMinutes === 30 ? '30 mins'
        : ap.durationMinutes === 120 ? '2 hours'
          : ap.durationMinutes === 240 ? '4 hours'
            : ap.durationMinutes === 0 ? 'Until turned off'
              : '1 hour';

    let bodyHtml = '';
    if (activeCategory === 'hub') {
      bodyHtml = `
        <!-- 1. PROFILE HEADER & EDITING -->
        <div id="profileHeaderCard" class="nc-glass-card nc-settings-profile-card">
          <div class="nc-profile-avatar-wrap" id="avatarUploadTrigger" style="width:62px;height:62px;margin:0;flex-shrink:0;cursor:pointer;" title="Change Profile Photo">
            <div class="nc-profile-avatar" style="width:62px;height:62px;font-size:22px;">${avatarHtml}</div>
            <div class="nc-profile-cam-badge" style="width:22px;height:22px;">
              <svg width="11" height="11" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z"/><path d="M9 2L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9z"/>
              </svg>
            </div>
          </div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:16.5px;font-weight:700;color:var(--nc-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(displayName)}</div>
            <div style="font-size:12.5px;color:var(--nc-purple);font-weight:600;">${esc(handle)}</div>
            <div style="font-size:12px;color:var(--nc-text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;">${esc(statusMsg)}</div>
            <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;">
              <button type="button" id="changeAvatarBtn" class="nc-btn-secondary" style="height:26px;padding:0 10px;font-size:11px;">${currentPhotoUrl ? 'Change Photo' : 'Add Photo'}</button>
              ${currentPhotoUrl ? '<button type="button" id="removeAvatarBtn" class="nc-btn-secondary" style="height:26px;padding:0 10px;font-size:11px;color:var(--nc-error);">Remove Photo</button>' : ''}
            </div>
          </div>
          <button type="button" id="editProfileInlineBtn" class="nc-header-icon-btn" style="color:var(--nc-purple);" title="Edit Name &amp; About">
            <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
            </svg>
          </button>
        </div>

        <input type="file" id="avatarPickerInput" accept="image/*" style="display:none;" />

        <!-- Identity Quick Card -->
        <div class="nc-glass-card" style="padding:12px 14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <div class="nc-field-label">VERIFIED GMAIL</div>
              <div style="font-size:12.5px;font-weight:600;color:var(--nc-text);">${esc(email || 'Not linked')}</div>
            </div>
            ${currentUser?.emailVerified ? '<span class="nc-verified-pill">✓ Verified</span>' : ''}
          </div>
          <div class="nc-field-divider" style="margin:8px 0;"></div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div style="min-width:0;flex:1;">
              <div class="nc-field-label">NODE / USER ID</div>
              <div style="font-family:var(--nc-mono);font-size:11px;color:var(--nc-text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(uid)}</div>
            </div>
            <button type="button" id="copyUidBtn" class="nc-btn-secondary" style="height:28px;padding:0 10px;font-size:11.5px;">Copy</button>
          </div>
        </div>

        <!-- WHATSAPP-STYLE 6 CATEGORY HUB -->
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">CATEGORIES</div>
          ${renderNavRow('cat_account_privacy', 'Account &amp; Privacy', 'Last seen, profile photo, app lock, blocked contacts', '›')}
          ${renderNavRow('cat_chats_appearance', 'Chats &amp; Appearance', `${esc(settings.theme)}, ${esc(settings.fontSize)} text, smart bar`, '›')}
          ${renderNavRow('cat_auto_pilot', 'AI Auto-Pilot', ap.enabled ? remLabel : (logs.length ? `${logs.length} summary card(s) in briefing` : 'Smart busy replies &amp; return briefing'), ap.enabled ? 'ON' : '›')}
          ${renderNavRow('cat_voice_ai', 'Hey Netchat Voice AI', settings.voiceWakeWordEnabled ? `Hands-free active • ${esc(settings.voiceAssistantLanguage)}` : 'Voice commands, caller announce &amp; call pick-up', '›')}
          ${renderNavRow('cat_notifications_sounds', 'Notifications &amp; Sounds', 'Tones, alerts, call ringtone, storage &amp; auto-download', '›')}
          ${renderNavRow('cat_updates_about', 'Updates &amp; About', 'Installed v2.7.1 • Check latest APK &amp; fingerprint', '›')}
        </div>

        <button type="button" id="profileLogoutBtn" class="nc-btn-logout">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" viewBox="0 0 24 24">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
          </svg>
          <span>Log Out</span>
        </button>
      `;
    } else if (activeCategory === 'account_privacy') {
      bodyHtml = `
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">ACCOUNT &amp; PRIVACY</div>
          ${renderSelectRow('lastSeenSelect', 'Last Seen &amp; Online', 'Controls broadcast of online status', ['Everyone', 'My Contacts', 'Nobody'], settings.lastSeenVisibility)}
          ${renderSelectRow('photoVisSelect', 'Profile Photo Visibility', 'Who can see your avatar', ['Everyone', 'My Contacts', 'Nobody'], settings.profilePhotoVisibility)}
          ${renderToggleRow('readReceiptsToggle', 'Read Receipts (Blue Ticks)', 'Send read confirmations in 1-to-1 chats', settings.readReceipts)}
          ${renderNavRow('blockedContactsBtn', 'Blocked Contacts', 'View &amp; unblock restricted contacts', `${store?.blockedUids?.size || 0} blocked`)}
          ${renderNavRow('appLockBtn', 'App Lock (PIN)', settings.appLockPin ? 'Enabled • 4-digit PIN required on open' : 'Tap to set a 4-digit unlock PIN', settings.appLockPin ? 'ON' : 'OFF')}
        </div>
      `;
    } else if (activeCategory === 'chats_appearance') {
      bodyHtml = `
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">CHATS &amp; APPEARANCE</div>
          ${renderSelectRow('themeSelect', 'Theme &amp; Wallpaper', 'Live background &amp; glass palette', ['Pastel Glass', 'Soft Lavender', 'Mint Breeze', 'Dark Glass'], settings.theme)}
          ${renderSelectRow('fontSizeSelect', 'Chat Font Size', 'Scales message bubble text size', ['Small', 'Medium', 'Large'], settings.fontSize)}
          ${renderToggleRow('enterSendsToggle', 'Enter Key Sends Message', 'Press Enter to send (Shift+Enter newline)', settings.enterKeySends)}
          ${renderToggleRow('mediaVisToggle', 'Media Visibility', 'Show received media previews in gallery', settings.mediaVisibility)}
          ${renderToggleRow('chatSmartBarToggle', 'Chat Smart Bar', 'Quick AI translation &amp; smart actions inside chats', settings.chatSmartBarEnabled)}
          ${renderNavRow('exportChatsBtn', 'Export Chat History', 'Download all conversations as JSON or TXT', 'Export')}
          ${renderNavRow('clearChatsBtn', 'Clear All Chats', 'Hide all chat messages locally without deleting account', 'Clear', true)}
        </div>
      `;
    } else if (activeCategory === 'auto_pilot') {
      const logsHtml = logs.length === 0
        ? '<div style="font-size:12px;color:var(--nc-text-muted);padding:4px 0;">No auto-replies sent yet.</div>'
        : logs.slice(0, 6).map((l) => `
          <div style="font-size:12px;padding:8px 10px;border-radius:10px;background:rgba(139,92,246,0.06);margin-top:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span style="font-weight:700;color:var(--nc-text);">✨ ${esc(l.senderName || 'Peer')}</span>
              <span style="font-size:10.5px;color:var(--nc-text-dim);">${esc(l.formattedTime || '')} • ${esc(l.priority || 'MEDIUM')}</span>
            </div>
            ${l.summaryTask ? `<div style="color:var(--nc-text);font-weight:600;margin-top:2px;">${esc(l.summaryTask)}</div>` : ''}
            <div style="color:var(--nc-purple);margin-top:2px;">Replied: "${esc(l.replySent || '')}"</div>
          </div>
        `).join('');
      bodyHtml = `
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">AI TWIN (PERSONAL DIGITAL CLONE)</div>
          ${renderToggleRow('autoPilotToggle', 'AI Twin Auto-Pilot (Per-Contact Tone)', remLabel, ap.enabled)}
          <div style="padding:8px 16px 12px;display:flex;flex-direction:column;gap:8px;border-top:1px solid rgba(15,23,42,0.05);">
            <label style="font-size:12px;font-weight:600;color:var(--nc-text-dim);">Your Current Status (used by AI for contextual replies)</label>
            <div style="display:flex;gap:8px;">
              <input id="autoPilotStatusInput" type="text" class="nc-input" value="${esc(ap.status)}" placeholder="e.g. Main class mein hoon" style="height:36px;font-size:13px;flex:1;">
              <button type="button" id="autoPilotSaveStatusBtn" class="nc-btn-secondary" style="height:36px;padding:0 12px;font-size:12px;">Save</button>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${['Main class mein hoon', 'Driving right now', 'In a meeting', 'Busy, will reply soon'].map((p) => `<button type="button" class="nc-voice-chip ap-preset-chip" data-ap-preset="${esc(p)}" style="font-size:11px;padding:4px 10px;">${esc(p)}</button>`).join('')}
            </div>
          </div>
          ${renderSelectRow('autoPilotDurationSelect', 'Auto-Pilot Duration', 'Conversational follow-ups with thread context', ['30 mins', '1 hour', '2 hours', '4 hours', 'Until turned off'], durLabel)}
          ${ctx.onOpenAutoPilotBriefing ? renderNavRow('viewApBriefingBtn', 'Open Return Briefing Sheet', logs.length ? `Review ${logs.length} summarized chat(s) with Reply & Call` : 'No unhandled items yet', 'Open') : ''}
          <div style="padding:10px 16px 12px;border-top:1px solid rgba(15,23,42,0.05);">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span style="font-size:12.5px;font-weight:700;color:var(--nc-text);">Auto-Pilot Summary (${logs.length})</span>
              ${logs.length > 0 ? '<button type="button" id="clearAutoPilotLogsBtn" class="nc-btn-secondary" style="height:26px;padding:0 10px;font-size:11px;">Clear</button>' : ''}
            </div>
            ${logsHtml}
          </div>
        </div>
      `;
    } else if (activeCategory === 'voice_ai') {
      bodyHtml = `
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">HEY NETCHAT VOICE AI</div>
          ${renderToggleRow('voiceWakeToggle', 'Hands-Free Wake Word ("Hey Netchat")', 'Active while Netchat is open — pauses when media plays', settings.voiceWakeWordEnabled)}
          ${renderToggleRow('announceCallerToggle', 'Announce Incoming Caller Name', 'Speak caller\'s name out loud when a Netchat call rings', settings.announceIncomingCaller)}
          ${renderToggleRow('voiceCallAnswerToggle', 'Voice Call Pick-Up &amp; Cut', 'Say "Pick up" / "Call uthao" or "Cut karo" while ringing', settings.voiceCallAnswerEnabled)}
          ${renderSelectRow('voiceLangSelect', 'Assistant Language', 'Hindi, Hinglish &amp; English recognition language', ['Auto Bilingual (Hindi + English)', 'Hindi (hi-IN)', 'English (en-IN)'], settings.voiceAssistantLanguage)}
        </div>
      `;
    } else if (activeCategory === 'notifications_sounds') {
      bodyHtml = `
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">NOTIFICATIONS &amp; CALLS</div>
          ${renderToggleRow('convTonesToggle', 'Conversation Tones', 'Play subtle chime on send and receive', settings.conversationTones)}
          ${renderToggleRow('msgNotifToggle', 'Message Notifications', 'Desktop &amp; browser alerts for new messages', settings.messageNotifications)}
          ${renderSelectRow('vibrateSelect', 'Vibrate Pattern', 'Notification haptic preference', ['Default', 'Off', 'Short', 'Long'], settings.vibrate)}
          ${renderToggleRow('headsUpToggle', 'High-Priority Heads-Up Popup', 'Pop banner above active view', settings.headsUpPopup)}
          ${renderToggleRow('callRingtoneToggle', 'Call Ringtone &amp; Vibration', 'Ring on incoming voice/video calls', settings.callRingtone)}
          ${renderToggleRow('lowDataCallsToggle', 'Low Data Usage for Calls', 'Caps WebRTC audio/video bitrate (250 kbps)', settings.lowDataCalls)}
          ${renderNavRow('testPushBtn', 'Notification Troubleshooter', 'Send an instant test alert &amp; check browser permission', 'Test Now')}
        </div>
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">STORAGE, DATA &amp; NETWORK</div>
          ${renderNavRow('clearCacheBtn', 'Storage Usage Manager', `Media URLs &amp; local cache (~${storageSizeText})`, 'Clear Cache')}
          ${renderNavRow('autoDlMobileBtn', 'When Using Mobile Data', summarizeAutoDl(settings.autoDownloadMobile), 'Configure')}
          ${renderNavRow('autoDlWifiBtn', 'When Connected on Wi-Fi', summarizeAutoDl(settings.autoDownloadWifi), 'Configure')}
          ${renderNavRow('outboxShortcutBtn', 'Offline Outbox &amp; Mesh Status', `Connected via Cloud • ${appState.isBridgeActive ? 'Bridge Active' : 'Direct Mesh Ready'}`, 'Open')}
        </div>
      `;
    } else if (activeCategory === 'updates_about') {
      bodyHtml = `
        <div class="nc-glass-card nc-settings-group">
          <div class="nc-settings-sec-title">UPDATES &amp; ABOUT</div>
          ${renderNavRow('checkUpdatesBtn', 'Check for Updates', 'Installed Web/Desktop v2.9.0 • Tap to check latest APK &amp; release', 'Check')}
          <div class="nc-settings-row" style="cursor:default;">
            <div style="flex:1;">
              <div class="nc-settings-row-title">Encryption &amp; Identity Fingerprint</div>
              <div class="nc-settings-row-sub" style="font-family:var(--nc-mono);font-size:11px;word-break:break-all;">${esc(fingerprint)}</div>
            </div>
          </div>
        </div>
      `;
    }

    host.innerHTML = `
      <div class="nc-screen-stack">
        <div class="nc-screen-header">
          <div class="nc-screen-header-left">
            <button type="button" id="settingsBackBtn" class="nc-header-icon-btn" title="Back">
              <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                <polyline points="15 18 9 12 15 6"/><line x1="9" y1="12" x2="21" y2="12"/>
              </svg>
            </button>
            <h2>${esc(CATEGORY_TITLES[activeCategory] || 'Settings & Profile')}</h2>
          </div>
          <span class="nc-verified-pill">v2.9.0</span>
        </div>

        <div class="nc-scroll-body" style="padding-bottom:28px;">
          ${bodyHtml}
        </div>
      </div>
    `;

    wireEvents();
  };

  function renderToggleRow(id, title, sub, checked) {
    return `
      <div class="nc-settings-row">
        <div style="flex:1;min-width:0;">
          <div class="nc-settings-row-title">${title}</div>
          <div class="nc-settings-row-sub">${sub}</div>
        </div>
        <button type="button" id="${id}" class="nc-switch ${checked ? 'on' : ''}" aria-pressed="${checked}"></button>
      </div>
    `;
  }

  function renderSelectRow(id, title, sub, options, current) {
    return `
      <div class="nc-settings-row">
        <div style="flex:1;min-width:0;">
          <div class="nc-settings-row-title">${title}</div>
          <div class="nc-settings-row-sub">${sub}</div>
        </div>
        <select id="${id}" class="nc-settings-select">
          ${options.map((o) => `<option value="${esc(o)}" ${o === current ? 'selected' : ''}>${esc(o)}</option>`).join('')}
        </select>
      </div>
    `;
  }

  function renderNavRow(id, title, sub, badge, danger = false) {
    return `
      <button type="button" id="${id}" class="nc-settings-row nc-settings-row-btn">
        <div style="flex:1;min-width:0;text-align:left;">
          <div class="nc-settings-row-title" ${danger ? 'style="color:var(--nc-error);"' : ''}>${title}</div>
          <div class="nc-settings-row-sub">${sub}</div>
        </div>
        <span class="nc-settings-badge" ${danger ? 'style="background:rgba(239,68,68,0.12);color:var(--nc-error);"' : ''}>${badge}</span>
      </button>
    `;
  }

  function summarizeAutoDl(cfg) {
    const enabled = [];
    if (cfg.photos) enabled.push('Photos');
    if (cfg.videos) enabled.push('Videos');
    if (cfg.audio) enabled.push('Audio');
    if (cfg.documents) enabled.push('Docs');
    return enabled.length ? enabled.join(', ') : 'No media auto-download';
  }

  function wireEvents() {
    document.getElementById('settingsBackBtn')?.addEventListener('click', () => {
      if (activeCategory !== 'hub') {
        activeCategory = 'hub';
        renderMainSettings();
      } else {
        switchTab('chats');
      }
    });

    ['account_privacy', 'chats_appearance', 'auto_pilot', 'voice_ai', 'notifications_sounds', 'updates_about'].forEach((cat) => {
      document.getElementById(`cat_${cat}`)?.addEventListener('click', () => {
        activeCategory = cat;
        renderMainSettings();
      });
    });

    document.getElementById('copyUidBtn')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(uid);
        showToast('User ID copied');
      } catch {
        showToast(uid);
      }
    });

    const avatarInput = document.getElementById('avatarPickerInput');
    document.getElementById('avatarUploadTrigger')?.addEventListener('click', () => avatarInput?.click());
    document.getElementById('changeAvatarBtn')?.addEventListener('click', () => avatarInput?.click());
    document.getElementById('removeAvatarBtn')?.addEventListener('click', async () => {
      showToast('Removing profile photo...');
      try {
        await updateCurrentUserPhoto('', true);
        currentPhotoUrl = '';
        onProfileUpdated({ photoURL: '', useInitialsAvatar: true });
        showToast('Profile photo removed');
        renderMainSettings();
      } catch (err) {
        showToast(err?.message || 'Failed removing profile photo');
      }
    });
    avatarInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      showToast('Uploading profile photo...');
      try {
        const avatarUrl = await uploadProfileAvatar(file);
        const hidePublic = getWebSettings(uid).profilePhotoVisibility === 'Nobody';
        await updateCurrentUserPhoto(avatarUrl, hidePublic);
        currentPhotoUrl = avatarUrl;
        onProfileUpdated({ photoURL: avatarUrl, useInitialsAvatar: false });
        showToast('Profile photo updated');
        renderMainSettings();
      } catch (err) {
        showToast(err?.message || 'Failed uploading profile photo');
      }
    });

    document.getElementById('editProfileInlineBtn')?.addEventListener('click', () => {
      openAppModal(`
        <h3>Edit Profile</h3>
        <input type="text" id="editNameInput" class="nc-modal-input" value="${esc(displayName)}" maxlength="60" placeholder="Display Name">
        <input type="text" id="editStatusInput" class="nc-modal-input" value="${esc(statusMsg)}" maxlength="140" placeholder="About / Status message">
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
          <button type="button" id="saveProfileModalBtn" class="nc-btn-primary" style="height:40px;">Save</button>
        </div>
      `);
      document.getElementById('saveProfileModalBtn')?.addEventListener('click', async () => {
        const n = document.getElementById('editNameInput')?.value?.trim();
        const s = document.getElementById('editStatusInput')?.value?.trim();
        if (!n) return;
        try {
          const updated = await updateCurrentUserProfile(n, s);
          onProfileUpdated(updated);
          closeAppModal();
          showToast('Profile updated');
          renderFullSettingsTab(host, ctx);
        } catch (err) {
          showToast(err?.message || 'Failed updating profile');
        }
      });
    });

    // Privacy selects & toggles
    document.getElementById('lastSeenSelect')?.addEventListener('change', async (e) => {
      const val = e.target.value;
      saveWebSettings(uid, { lastSeenVisibility: val });
      await applyPrivacyVisibility({ lastSeenVisibility: val, ownPhotoUrl: currentPhotoUrl });
      showToast(`Last Seen & Online set to ${val}`);
    });

    document.getElementById('photoVisSelect')?.addEventListener('change', async (e) => {
      const val = e.target.value;
      saveWebSettings(uid, { profilePhotoVisibility: val });
      await applyPrivacyVisibility({ profilePhotoVisibility: val, ownPhotoUrl: currentPhotoUrl });
      showToast(`Profile Photo visibility set to ${val}`);
    });

    const wireToggle = (elId, key, label) => {
      document.getElementById(elId)?.addEventListener('click', () => {
        const cur = getWebSettings(uid);
        const nextVal = !cur[key];
        saveWebSettings(uid, { [key]: nextVal });
        renderMainSettings();
        showToast(`${label} ${nextVal ? 'enabled' : 'disabled'}`);
      });
    };

    wireToggle('readReceiptsToggle', 'readReceipts', 'Read Receipts');
    wireToggle('enterSendsToggle', 'enterKeySends', 'Enter Key Sends');
    wireToggle('mediaVisToggle', 'mediaVisibility', 'Media Visibility');
    wireToggle('chatSmartBarToggle', 'chatSmartBarEnabled', 'Chat Smart Bar');
    wireToggle('convTonesToggle', 'conversationTones', 'Conversation Tones');
    wireToggle('msgNotifToggle', 'messageNotifications', 'Message Notifications');
    wireToggle('headsUpToggle', 'headsUpPopup', 'Heads-Up Popups');
    wireToggle('callRingtoneToggle', 'callRingtone', 'Call Ringtone');
    wireToggle('lowDataCallsToggle', 'lowDataCalls', 'Low Data Call Mode');

    const wireVoiceToggle = (elId, key, label) => {
      document.getElementById(elId)?.addEventListener('click', () => {
        const cur = getWebSettings(uid);
        const nextVal = !cur[key];
        saveWebSettings(uid, { [key]: nextVal });
        ctx.onVoiceSettingsChanged?.();
        renderMainSettings();
        showToast(`${label} ${nextVal ? 'enabled' : 'disabled'}`);
      });
    };
    wireVoiceToggle('voiceWakeToggle', 'voiceWakeWordEnabled', 'Hey Netchat Wake Word');
    wireVoiceToggle('announceCallerToggle', 'announceIncomingCaller', 'Incoming Caller Announcer');
    wireVoiceToggle('voiceCallAnswerToggle', 'voiceCallAnswerEnabled', 'Voice Call Pick-Up & Cut');

    const mapDurationLabelToMin = (lbl) => lbl === '30 mins' ? 30 : lbl === '2 hours' ? 120 : lbl === '4 hours' ? 240 : lbl === 'Until turned off' ? 0 : 60;
    document.getElementById('autoPilotToggle')?.addEventListener('click', () => {
      const curAp = getAutoPilotState(uid);
      if (curAp.enabled) {
        disableAutoPilot(uid);
        showToast('AI Smart Auto-Pilot disabled');
      } else {
        const statusInput = document.getElementById('autoPilotStatusInput')?.value || curAp.status;
        activateAutoPilot(uid, { status: statusInput, durationMinutes: curAp.durationMinutes });
        showToast('AI Smart Auto-Pilot activated');
      }
      renderMainSettings();
    });
    document.getElementById('autoPilotSaveStatusBtn')?.addEventListener('click', () => {
      const val = document.getElementById('autoPilotStatusInput')?.value?.trim();
      if (!val) return;
      saveWebSettings(uid, { autoPilotStatus: val });
      showToast('Auto-Pilot status saved');
    });
    document.querySelectorAll('.ap-preset-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.apPreset || '';
        const inp = document.getElementById('autoPilotStatusInput');
        if (inp) inp.value = val;
        saveWebSettings(uid, { autoPilotStatus: val });
        showToast(`Status set: ${val}`);
      });
    });
    document.getElementById('autoPilotDurationSelect')?.addEventListener('change', (e) => {
      const mins = mapDurationLabelToMin(e.target.value);
      const curAp = getAutoPilotState(uid);
      if (curAp.enabled) {
        activateAutoPilot(uid, { status: curAp.status, durationMinutes: mins });
      } else {
        saveWebSettings(uid, { autoPilotDurationMinutes: mins });
      }
      renderMainSettings();
      showToast(`Auto-Pilot duration: ${e.target.value}`);
    });
    document.getElementById('clearAutoPilotLogsBtn')?.addEventListener('click', () => {
      clearAutoPilotLogs(uid);
      renderMainSettings();
      showToast('Auto-Pilot summary cleared');
    });
    document.getElementById('viewApBriefingBtn')?.addEventListener('click', () => {
      ctx.onOpenAutoPilotBriefing?.();
    });

    document.getElementById('voiceLangSelect')?.addEventListener('change', (e) => {
      const val = e.target.value;
      saveWebSettings(uid, { voiceAssistantLanguage: val });
      ctx.onVoiceSettingsChanged?.();
      showToast(`Assistant language set to ${val}`);
    });

    document.getElementById('themeSelect')?.addEventListener('change', (e) => {
      const val = e.target.value;
      saveWebSettings(uid, { theme: val });
      showToast(`Theme switched to ${val}`);
    });

    document.getElementById('fontSizeSelect')?.addEventListener('change', (e) => {
      const val = e.target.value;
      saveWebSettings(uid, { fontSize: val });
      showToast(`Font size set to ${val}`);
    });

    document.getElementById('vibrateSelect')?.addEventListener('change', (e) => {
      const val = e.target.value;
      saveWebSettings(uid, { vibrate: val });
      showToast(`Vibrate pattern set to ${val}`);
    });

    // Blocked contacts modal
    document.getElementById('blockedContactsBtn')?.addEventListener('click', async () => {
      const blocked = await listBlockedPeerUsers(uid).catch(() => []);
      const listHtml = blocked.length === 0
        ? '<p style="font-size:13px;color:var(--nc-text-dim);">No blocked contacts.</p>'
        : blocked.map((b) => `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid rgba(0,0,0,0.06);">
              <div>
                <div style="font-size:13px;font-weight:600;">${esc(b.email || b.uid)}</div>
                <div style="font-size:11px;color:var(--nc-text-muted);font-family:var(--nc-mono);">${esc(b.uid)}</div>
              </div>
              <button type="button" class="nc-btn-secondary unblock-peer-btn" data-uid="${esc(b.uid)}" style="height:30px;padding:0 12px;font-size:12px;">Unblock</button>
            </div>
          `).join('');
      openAppModal(`
        <h3>Blocked Contacts</h3>
        <div style="max-height:260px;overflow-y:auto;margin-bottom:12px;">${listHtml}</div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="button" id="closeAppModalBtn" class="nc-btn-primary" style="height:38px;">Close</button>
        </div>
      `);
      document.querySelectorAll('.unblock-peer-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const targetUid = btn.dataset.uid;
          await unblockPeerUser(uid, targetUid);
          btn.closest('div')?.remove();
          showToast('Contact unblocked');
          renderMainSettings();
        });
      });
    });

    // App Lock PIN modal
    document.getElementById('appLockBtn')?.addEventListener('click', () => {
      const curPin = getWebSettings(uid).appLockPin;
      openAppModal(`
        <h3>App Lock (4-Digit PIN)</h3>
        <p>${curPin ? 'Enter a new 4-digit PIN or tap Disable to turn off App Lock.' : 'Set a 4-digit PIN required whenever Netchat opens.'}</p>
        <input type="password" id="pinLockInput" class="nc-modal-input" maxlength="6" inputmode="numeric" placeholder="Enter 4-6 digit PIN" value="${esc(curPin)}">
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          ${curPin ? '<button type="button" id="disablePinBtn" class="nc-btn-secondary" style="color:var(--nc-error);">Disable Lock</button>' : ''}
          <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
          <button type="button" id="savePinBtn" class="nc-btn-primary" style="height:40px;">Save PIN</button>
        </div>
      `);
      document.getElementById('disablePinBtn')?.addEventListener('click', () => {
        saveWebSettings(uid, { appLockPin: '' });
        closeAppModal();
        renderMainSettings();
        showToast('App Lock disabled');
      });
      document.getElementById('savePinBtn')?.addEventListener('click', () => {
        const pin = document.getElementById('pinLockInput')?.value?.trim() || '';
        if (pin.length < 4) {
          showToast('Enter at least 4 digits');
          return;
        }
        saveWebSettings(uid, { appLockPin: pin });
        closeAppModal();
        renderMainSettings();
        showToast('App Lock PIN enabled');
      });
    });

    // Export chat history
    document.getElementById('exportChatsBtn')?.addEventListener('click', () => {
      openAppModal(`
        <h3>Export Chat History</h3>
        <p>Choose a format to download all loaded conversations to your computer.</p>
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
          <button type="button" id="exportTxtBtn" class="nc-btn-secondary">TXT</button>
          <button type="button" id="exportJsonBtn" class="nc-btn-primary" style="height:40px;">JSON</button>
        </div>
      `);
      const buildExport = () => {
        const out = [];
        for (const conv of appState.conversations) {
          out.push({
            chatId: conv.chatId,
            contact: conv.name,
            email: conv.email,
            messages: store?.getMessages(conv.chatId) || [],
          });
        }
        return out;
      };
      document.getElementById('exportJsonBtn')?.addEventListener('click', () => {
        downloadTextFile('netchat-chats-export.json', JSON.stringify(buildExport(), null, 2), 'application/json');
        closeAppModal();
        showToast('Exported netchat-chats-export.json');
      });
      document.getElementById('exportTxtBtn')?.addEventListener('click', () => {
        const lines = buildExport().flatMap((c) => [
          `=== ${c.contact} (${c.email || c.chatId}) ===`,
          ...c.messages.map((m) => `[${new Date(m.createdAt).toLocaleString()}] ${m.senderId === uid ? 'You' : c.contact}: ${m.text}`),
          '',
        ]);
        downloadTextFile('netchat-chats-export.txt', lines.join('\n'), 'text/plain');
        closeAppModal();
        showToast('Exported netchat-chats-export.txt');
      });
    });

    // Clear all chats
    document.getElementById('clearChatsBtn')?.addEventListener('click', () => {
      openAppModal(`
        <h3>Clear All Chats?</h3>
        <p>This hides all existing messages in your local workspace without deleting your Netchat account.</p>
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
          <button type="button" id="confirmClearChatsBtn" class="nc-btn-primary" style="height:40px;background:var(--nc-error);box-shadow:none;">Clear All</button>
        </div>
      `);
      document.getElementById('confirmClearChatsBtn')?.addEventListener('click', () => {
        closeAppModal();
        onClearAllChats();
      });
    });

    // Test Notification
    document.getElementById('testPushBtn')?.addEventListener('click', async () => {
      const res = await sendTestWebNotification();
      showToast(res.ok ? 'Test notification dispatched!' : res.reason);
    });

    // Clear Media Cache
    document.getElementById('clearCacheBtn')?.addEventListener('click', () => {
      clearMediaDownloadCache();
      resolvedMediaUrls.clear();
      renderMainSettings();
      showToast('Media cache cleared without deleting chats');
    });

    // Auto-download modal helper
    const openAutoDlModal = (modeKey, title) => {
      const cur = getWebSettings(uid)[modeKey];
      openAppModal(`
        <h3>${title}</h3>
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
          ${['photos', 'videos', 'audio', 'documents'].map((f) => `
            <label style="display:flex;align-items:center;justify-content:space-between;font-size:13.5px;font-weight:600;">
              <span style="text-transform:capitalize;">${f}</span>
              <input type="checkbox" class="autodl-cb" data-field="${f}" ${cur[f] ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--nc-purple);">
            </label>
          `).join('')}
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
          <button type="button" id="saveAutoDlBtn" class="nc-btn-primary" style="height:38px;">Save</button>
        </div>
      `);
      document.getElementById('saveAutoDlBtn')?.addEventListener('click', () => {
        const nextCfg = {};
        document.querySelectorAll('.autodl-cb').forEach((cb) => {
          nextCfg[cb.dataset.field] = cb.checked;
        });
        saveWebSettings(uid, { [modeKey]: nextCfg });
        closeAppModal();
        renderMainSettings();
        showToast('Auto-download settings saved');
      });
    };

    document.getElementById('autoDlMobileBtn')?.addEventListener('click', () => openAutoDlModal('autoDownloadMobile', 'Mobile Data Auto-Download'));
    document.getElementById('autoDlWifiBtn')?.addEventListener('click', () => openAutoDlModal('autoDownloadWifi', 'Wi-Fi Auto-Download'));
    document.getElementById('outboxShortcutBtn')?.addEventListener('click', () => switchTab('outbox'));

    // Check for Updates
    document.getElementById('checkUpdatesBtn')?.addEventListener('click', async () => {
      showToast('Checking https://netchatx.vercel.app/version.json...');
      try {
        const info = await checkLiveLatestRelease();
        openAppModal(`
          <h3>${info.hasNewerApk ? `Update Available (v${esc(info.remoteVersionName)})` : 'Netchat is Up to Date'}</h3>
          <p style="font-size:12.5px;color:var(--nc-text-dim);white-space:pre-line;">
            Installed: v${esc(info.currentVersionName)} (Build ${info.currentVersionCode})
            Latest Android Release: v${esc(info.remoteVersionName)} (Build ${info.remoteVersionCode})

            ${esc(info.releaseNotes)}
          </p>
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:12px;">
            <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Close</button>
            <a href="${esc(info.apkUrl)}" target="_blank" class="nc-btn-primary" style="height:38px;display:inline-flex;align-items:center;padding:0 16px;">Download APK</a>
          </div>
        `);
      } catch (err) {
        showToast(err?.message || 'Failed checking updates');
      }
    });

    // Log Out
    document.getElementById('profileLogoutBtn')?.addEventListener('click', () => {
      openAppModal(`
        <h3>Log Out of Netchat?</h3>
        <p>Are you sure you want to log out? You will need to sign in with your Google account again.</p>
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
          <button type="button" id="confirmLogoutBtn" class="nc-btn-primary" style="height:38px;background:#EF4444;box-shadow:none;">Log Out</button>
        </div>
      `);
      document.getElementById('confirmLogoutBtn')?.addEventListener('click', async () => {
        closeAppModal();
        await onSignOut();
      });
    });
  }

  renderMainSettings();
}
