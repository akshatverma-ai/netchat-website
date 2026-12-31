import {
  collection,
  doc,
  addDoc,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  onSnapshot,
  Timestamp,
} from 'firebase/firestore';
import { auth, db } from './firebaseClient.js';
import { notifyIncomingCall, notifyCallEnded } from './notifyService.js';
import { getWebSettings } from './settingsService.js';

export const VIDEO_CALL_FILTERS = [
  { id: 'normal', name: 'Normal', swatch: '#CBD5E1', cssFilter: 'none', overlayTint: '' },
  { id: 'soft_glow', name: 'Soft Glow', swatch: '#FDE68A', cssFilter: 'brightness(1.1) contrast(0.95) saturate(1.1)', overlayTint: 'rgba(255, 228, 196, 0.08)' },
  { id: 'golden_hour', name: 'Golden Hour', swatch: '#F59E0B', cssFilter: 'brightness(1.06) contrast(1.05) saturate(1.22) sepia(0.24)', overlayTint: 'rgba(245, 158, 11, 0.12)' },
  { id: 'cool_breeze', name: 'Cool Breeze', swatch: '#38BDF8', cssFilter: 'brightness(1.05) contrast(1.06) saturate(1.06) hue-rotate(8deg)', overlayTint: 'rgba(56, 189, 248, 0.10)' },
  { id: 'studio_light', name: 'Studio Light', swatch: '#E2E8F0', cssFilter: 'brightness(1.12) contrast(1.12) saturate(1.08)', overlayTint: '' },
  { id: 'rose_tint', name: 'Rose Tint', swatch: '#F472B6', cssFilter: 'brightness(1.07) contrast(0.97) saturate(1.08)', overlayTint: 'rgba(244, 114, 182, 0.13)' },
  { id: 'vintage_film', name: 'Vintage Film', swatch: '#D97706', cssFilter: 'brightness(1.04) contrast(0.88) saturate(0.82) sepia(0.35)', overlayTint: 'rgba(217, 119, 6, 0.09)' },
  { id: 'noir_bw', name: 'Noir B&W', swatch: '#334155', cssFilter: 'grayscale(1) contrast(1.28) brightness(1.03)', overlayTint: '' },
];

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
  { urls: 'stun:stun4.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const ICE_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedIceResult = null;
let cachedIceFetchedAt = 0;

function sanitizeIceServersList(list = []) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || !item.urls) continue;
    const rawUrls = Array.isArray(item.urls) ? item.urls : [item.urls];
    const cleanUrls = rawUrls
      .map((u) => String(u || '').trim())
      .filter((u) => u && !u.toLowerCase().includes('openrelay.metered.ca'));
    if (cleanUrls.length === 0) continue;
    const key = `${cleanUrls.join(',')}|${item.username || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = { urls: cleanUrls.length === 1 ? cleanUrls[0] : cleanUrls };
    if (item.username) entry.username = item.username;
    if (item.credential) entry.credential = item.credential;
    out.push(entry);
  }
  return out.length > 0 ? out : DEFAULT_ICE_SERVERS;
}

async function fetchWithShortTimeout(url, options = {}, timeoutMs = 1800) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchIceServers(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedIceResult && now - cachedIceFetchedAt < ICE_CACHE_TTL_MS) {
    return cachedIceResult;
  }

  const combined = [...DEFAULT_ICE_SERVERS];
  try {
    const token = await auth.currentUser?.getIdToken?.();
    if (token) {
      const endpoints = [
        'https://netchat-media-api.netchat-media-api.workers.dev/v1/rtc/ice-servers',
        '/api/netchat-media/v1/rtc/ice-servers',
      ];
      for (const ep of endpoints) {
        try {
          const res = await fetchWithShortTimeout(
            ep,
            { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
            1800
          );
          if (res?.ok) {
            const payload = await res.json();
            if (Array.isArray(payload?.iceServers) && payload.iceServers.length > 0) {
              combined.push(...payload.iceServers);
              break;
            }
          }
        } catch {
          // Try proxy fallback
        }
      }
    }
  } catch {
    // Fallback below
  }

  try {
    const snap = await getDoc(doc(db, 'app_config', 'webrtc'));
    if (snap.exists()) {
      const custom = snap.data()?.iceServers;
      if (Array.isArray(custom) && custom.length > 0) {
        combined.push(...custom);
      }
    }
  } catch {
    // Ignore Firestore config read failure
  }

  const sanitized = sanitizeIceServersList(combined);
  cachedIceResult = sanitized;
  cachedIceFetchedAt = Date.now();
  return sanitized;
}

export async function prewarmIceServers() {
  try {
    return await fetchIceServers(false);
  } catch {
    return DEFAULT_ICE_SERVERS;
  }
}

class WebTonePlayer {
  constructor() {
    this.ctx = null;
    this.intervalId = null;
  }

  playPattern(freqs, onMs, gapMs) {
    this.stop();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
      const triggerTone = () => {
        if (!this.ctx || this.ctx.state === 'closed') return;
        const now = this.ctx.currentTime;
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.06, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + onMs / 1000);
        gain.connect(this.ctx.destination);

        freqs.forEach((f) => {
          const osc = this.ctx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(f, now);
          osc.connect(gain);
          osc.start(now);
          osc.stop(now + onMs / 1000);
        });
      };
      triggerTone();
      this.intervalId = setInterval(triggerTone, onMs + gapMs);
    } catch {
      // Autoplay policy may mute until user gesture
    }
  }

  startIncomingRing() {
    this.playPattern([523.25, 659.25], 420, 1100);
  }

  startRingback() {
    this.playPattern([440, 480], 700, 1800);
  }

  pauseTemporarily(durationMs = 3500) {
    if (!this.ctx && !this.intervalId) return;
    this.stop();
    setTimeout(() => {
      // Caller controller decides if still ringing via resume if needed
    }, durationMs);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

/**
 * Web-to-Mobile and Web-to-Web WebRTC Calling Controller
 * Strictly follows Android's /calls/{callId} + callerCandidates / receiverCandidates schema.
 */
export class WebRtcCallController {
  constructor(uid, onCallStateChanged) {
    this.uid = uid;
    this.onCallStateChanged = onCallStateChanged;

    this.state = 'IDLE'; // IDLE | OUTGOING_RINGING | INCOMING_RINGING | CONNECTING | CONNECTED
    this.session = null;
    this.isCaller = false;
    this.isMuted = false;
    this.isVideoOff = false;
    this.callDurationSec = 0;

    this.pc = null;
    this.rawCameraStream = null;
    this.localStream = null;
    this.remoteStream = null;
    this.localVideoEl = null;
    this.remoteVideoEl = null;
    this.remoteAudioEl = null;
    this.filterId = 'normal';
    this.filterCanvas = null;
    this.filterSourceVideo = null;
    this.filterStream = null;
    this.filterRafId = null;

    this.remoteDescSet = false;
    this.queuedIceCandidates = [];
    this.seenCandidates = new Set();

    this.incomingListener = null;
    this.callDocListener = null;
    this.remoteIceListener = null;
    this.durationTimer = null;
    this.ringTimeout = null;
    this.iceRestartTimer = null;
    this.iceFailureGraceTimer = null;
    this.iceRestartAttempts = 0;
    this.tonePlayer = new WebTonePlayer();

    // Live Call Captioning & Real-Time Translation
    this.captionsEnabled = false;
    this.captionTranslateMode = 'off'; // 'off' | 'hi' | 'en'
    this.liveCaptionOriginal = '';
    this.liveCaptionTranslated = '';
    this.captionRecognition = null;
    this.captionTranslateTimer = null;
    this.lastTranslatedSource = '';
  }

  bindVideoElement(el, stream, isLocal) {
    if (!el) return;
    el.autoplay = true;
    el.playsInline = true;
    el.setAttribute?.('playsinline', 'true');
    el.setAttribute?.('autoplay', 'true');
    if (isLocal) {
      el.muted = true;
      el.setAttribute?.('muted', 'true');
    }
    if (stream && el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      el.play?.().catch(() => {});
    }
  }

  attachMediaElements({ localVideoEl, remoteVideoEl, remoteAudioEl }) {
    this.localVideoEl = localVideoEl || null;
    this.remoteVideoEl = remoteVideoEl || null;
    this.remoteAudioEl = remoteAudioEl || null;

    if (this.localVideoEl && this.localStream) {
      this.bindVideoElement(this.localVideoEl, this.localStream, true);
    }
    if (this.remoteVideoEl && this.remoteStream) {
      this.bindVideoElement(this.remoteVideoEl, this.remoteStream, false);
    }
    if (this.remoteAudioEl && this.remoteStream) {
      this.remoteAudioEl.srcObject = this.remoteStream;
      this.remoteAudioEl.play?.().catch(() => {});
    }
  }

  startListeningForIncomingCalls() {
    this.stopListeningForIncomingCalls();
    const q = query(
      collection(db, 'calls'),
      where('receiverUid', '==', this.uid),
      where('status', '==', 'ringing')
    );

    this.incomingListener = onSnapshot(
      q,
      (snapshot) => {
        const now = Date.now();
        snapshot.forEach((d) => {
          const data = d.data() || {};
          const callId = data.callId || d.id;
          const createdMs = data.createdAt?.toMillis?.() || now;
          if (now - createdMs > 90_000) return;

          if (this.state === 'IDLE') {
            this.handleIncomingSession({
              callId,
              callerUid: data.callerUid,
              callerName: data.callerName || data.callerEmail || 'Netchat Contact',
              callerEmail: data.callerEmail || '',
              receiverUid: data.receiverUid,
              receiverName: data.receiverName || '',
              receiverEmail: data.receiverEmail || '',
              callType: data.callType || 'voice',
              isVideo: (data.callType || '').toLowerCase() === 'video',
              status: data.status,
              offerSdp: data.offer?.sdp || null,
            });
          } else if (this.session?.callId !== callId) {
            updateDoc(doc(db, 'calls', callId), {
              status: 'busy',
              endedAt: Timestamp.now(),
              updatedAt: Timestamp.now(),
            }).catch(() => {});
          }
        });
      },
      (err) => console.warn('[NetchatCall] Incoming call listener notice:', err?.message)
    );
  }

  stopListeningForIncomingCalls() {
    if (this.incomingListener) {
      this.incomingListener();
      this.incomingListener = null;
    }
  }

  handleIncomingSession(session) {
    this.isCaller = false;
    this.session = session;
    this.state = 'INCOMING_RINGING';
    this.isMuted = false;
    this.isVideoOff = false;
    this.callDurationSec = 0;
    const settings = getWebSettings(this.uid);
    if (settings.callRingtone !== false) {
      this.tonePlayer.startIncomingRing();
    }
    if (settings.messageNotifications !== false) {
      this.showBrowserCallNotification(session);
    }
    this.startRingingTimeout(false);
    this.listenToCallDoc(session.callId);
    this.emit();
  }

  showBrowserCallNotification(session) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(`${session.isVideo ? 'Incoming Video Call' : 'Incoming Voice Call'}`, {
        body: `${session.callerName} is calling on Netchat`,
        icon: '/icons/icon-192.png',
        tag: session.callId,
        requireInteraction: true,
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Ignore notification errors
    }
  }

  async startOutgoingCall({ peerUid, peerName, peerEmail, isVideo }) {
    const user = auth.currentUser;
    if (!user) throw new Error('Please sign in to place calls.');
    if (this.state !== 'IDLE') throw new Error('A call is already in progress.');
    if (!peerUid || peerUid === user.uid) throw new Error('Invalid recipient.');

    const callId = `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = Timestamp.now();

    this.isCaller = true;
    this.isMuted = false;
    this.isVideoOff = false;
    this.callDurationSec = 0;
    this.session = {
      callId,
      callerUid: user.uid,
      callerName: (user.displayName || user.email?.split('@')[0] || 'Netchat User').slice(0, 60),
      callerEmail: (user.email || '').slice(0, 128),
      receiverUid: peerUid,
      receiverName: (peerName || peerEmail || 'Contact').slice(0, 60),
      receiverEmail: (peerEmail || '').slice(0, 128),
      callType: isVideo ? 'video' : 'voice',
      isVideo: Boolean(isVideo),
      status: 'ringing',
      offerSdp: null,
    };
    this.state = 'OUTGOING_RINGING';
    this.tonePlayer.startRingback();
    this.emit();

    try {
      // 1. Write /calls/{callId} strictly matching firestore.rules
      await setDoc(doc(db, 'calls', callId), {
        callId,
        callerUid: this.session.callerUid,
        callerName: this.session.callerName,
        callerEmail: this.session.callerEmail,
        receiverUid: this.session.receiverUid,
        receiverName: this.session.receiverName,
        receiverEmail: this.session.receiverEmail,
        callType: this.session.callType,
        status: 'ringing',
        createdAt: now,
        updatedAt: now,
      });

      notifyIncomingCall({ callId }).catch(() => {});

      // 2. Capture local media & create PeerConnection BEFORE createOffer()
      await this.initPeerConnection(Boolean(isVideo));

      const offer = await this.pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: Boolean(isVideo),
      });
      await this.pc.setLocalDescription(offer);

      await updateDoc(doc(db, 'calls', callId), {
        offer: { type: 'offer', sdp: offer.sdp },
        updatedAt: Timestamp.now(),
      });

      this.listenToCallDoc(callId);
      this.listenToRemoteIce(callId);
      this.startRingingTimeout(true);
    } catch (err) {
      console.error('[NetchatCall] Failed starting outgoing call:', err);
      await this.endCall();
      throw err;
    }
  }

  async acceptIncomingCall() {
    if (this.state !== 'INCOMING_RINGING' || !this.session) return;
    const session = this.session;

    this.cancelRingingTimeout();
    this.tonePlayer.stop();
    this.state = 'CONNECTING';
    this.emit();

    try {
      await this.initPeerConnection(session.isVideo);
      this.listenToCallDoc(session.callId);
      this.listenToRemoteIce(session.callId);

      if (session.offerSdp) {
        await this.applyOfferAndSendAnswer(session.callId, session.offerSdp, session.isVideo);
      }
    } catch (err) {
      console.error('[NetchatCall] Failed accepting incoming call:', err);
      await this.endCall();
      throw err;
    }
  }

  async applyOfferAndSendAnswer(callId, offerSdp, isVideo) {
    if (!this.pc || this.remoteDescSet) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerSdp }));
    this.remoteDescSet = true;
    await this.drainQueuedIce();

    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);

    await updateDoc(doc(db, 'calls', callId), {
      answer: { type: 'answer', sdp: answer.sdp },
      status: 'connecting',
      updatedAt: Timestamp.now(),
    });
  }

  async initPeerConnection(isVideo) {
    this.closeMediaAndPc();
    this.remoteDescSet = false;
    this.queuedIceCandidates = [];
    this.seenCandidates.clear();

    const mediaPromise = (async () => {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: isVideo
            ? {
                width: { ideal: 1280 },
                height: { ideal: 720 },
                frameRate: { ideal: 30, max: 30 },
                facingMode: 'user',
              }
            : false,
        });
      } catch (err) {
        if (!isVideo) throw err;
        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
          });
        } catch {
          // Fallback to audio-only capture if laptop lacks webcam or camera permission denied
          this.isVideoOff = true;
          return await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false,
          });
        }
      }
    })();

    const [cameraStream, iceServers] = await Promise.all([mediaPromise, fetchIceServers()]);
    this.rawCameraStream = cameraStream;
    this.localStream = new MediaStream(this.rawCameraStream.getTracks());

    if (this.localVideoEl && this.localStream) {
      this.bindVideoElement(this.localVideoEl, this.localStream, true);
    }

    this.pc = new RTCPeerConnection({
      iceServers,
      iceCandidatePoolSize: 6,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });
    this.remoteStream = new MediaStream();

    // Add local tracks BEFORE createOffer / createAnswer
    this.localStream.getTracks().forEach((track) => {
      this.pc.addTrack(track, this.localStream);
    });
    this.applyAdaptiveBitrateProfile();

    this.pc.onicecandidate = (event) => {
      if (!event.candidate || !this.session?.callId) return;
      const subcol = this.isCaller ? 'callerCandidates' : 'receiverCandidates';
      addDoc(collection(db, 'calls', this.session.callId, subcol), {
        sdpMid: event.candidate.sdpMid || '',
        sdpMLineIndex: event.candidate.sdpMLineIndex ?? 0,
        candidate: event.candidate.candidate.slice(0, 16384),
        timestamp: Timestamp.now(),
      }).catch((e) => console.warn('[NetchatCall] ICE send note:', e?.message));
    };

    this.pc.ontrack = (event) => {
      const streams = event.streams || [];
      if (streams[0]) {
        streams[0].getTracks().forEach((t) => {
          if (!this.remoteStream.getTracks().some((existing) => existing.id === t.id)) {
            this.remoteStream.addTrack(t);
          }
        });
      } else if (event.track) {
        if (!this.remoteStream.getTracks().some((existing) => existing.id === event.track.id)) {
          this.remoteStream.addTrack(event.track);
        }
      }

      if (event.track) {
        event.track.onunmute = () => {
          if (this.remoteVideoEl) {
            this.bindVideoElement(this.remoteVideoEl, this.remoteStream, false);
          }
          this.emit();
        };
      }

      if (this.remoteVideoEl) {
        this.bindVideoElement(this.remoteVideoEl, this.remoteStream, false);
      }
      if (this.remoteAudioEl) {
        this.remoteAudioEl.srcObject = this.remoteStream;
        this.remoteAudioEl.play?.().catch(() => {});
      }
      this.emit();
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc?.connectionState;
      console.info('[NetchatCall] PeerConnection state:', state);
      if (state === 'connected') {
        clearTimeout(this.iceRestartTimer);
        clearTimeout(this.iceFailureGraceTimer);
        this.iceRestartAttempts = 0;
        this.onConnected();
      } else if (state === 'disconnected') {
        clearTimeout(this.iceRestartTimer);
        this.iceRestartTimer = setTimeout(() => {
          if (this.pc?.connectionState === 'disconnected' && this.iceRestartAttempts < 2) {
            this.iceRestartAttempts += 1;
            console.warn('[NetchatCall] Attempting ICE restart after disconnect...');
            try {
              this.pc.restartIce?.();
            } catch {}
          }
        }, 2500);
      } else if (state === 'failed') {
        clearTimeout(this.iceRestartTimer);
        if (this.iceRestartAttempts < 2 && this.pc?.restartIce) {
          this.iceRestartAttempts += 1;
          console.warn('[NetchatCall] PeerConnection failed; attempting ICE restart retry', this.iceRestartAttempts);
          try {
            this.pc.restartIce();
          } catch {}
          clearTimeout(this.iceFailureGraceTimer);
          this.iceFailureGraceTimer = setTimeout(() => {
            if (this.pc?.connectionState === 'failed' && this.state === 'CONNECTED') {
              this.endCall();
            }
          }, 5000);
        } else if (this.state === 'CONNECTED') {
          this.endCall();
        }
      } else if (state === 'closed') {
        clearTimeout(this.iceRestartTimer);
        clearTimeout(this.iceFailureGraceTimer);
        if (this.state === 'CONNECTED') {
          this.endCall();
        }
      }
    };
  }

  onConnected() {
    this.cancelRingingTimeout();
    this.tonePlayer.stop();
    if (this.state !== 'CONNECTED') {
      this.state = 'CONNECTED';
      this.startDurationTimer();
      this.applyAdaptiveBitrateProfile();
      if (this.session?.callId) {
        updateDoc(doc(db, 'calls', this.session.callId), {
          status: 'active',
          updatedAt: Timestamp.now(),
        }).catch(() => {});
      }
      this.emit();
    }
  }

  applyAdaptiveBitrateProfile() {
    if (!this.pc) return;
    const settings = getWebSettings(this.uid);
    const lowData = Boolean(settings.lowDataCalls);
    try {
      for (const sender of this.pc.getSenders()) {
        if (!sender.track) continue;
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        if (sender.track.kind === 'video') {
          params.degradationPreference = 'balanced';
          params.encodings.forEach((enc) => {
            enc.maxBitrate = lowData ? 250_000 : 1_800_000;
            enc.maxFramerate = lowData ? 20 : 30;
          });
        } else {
          params.encodings.forEach((enc) => {
            enc.maxBitrate = lowData ? 24_000 : 48_000;
          });
        }
        sender.setParameters(params).catch(() => {});
      }
    } catch {
      // Ignore unsupported bitrate control in older browsers
    }
  }

  applyLowDataBitrateIfEnabled() {
    this.applyAdaptiveBitrateProfile();
  }

  listenToCallDoc(callId) {
    if (this.callDocListener) {
      this.callDocListener();
      this.callDocListener = null;
    }

    this.callDocListener = onSnapshot(doc(db, 'calls', callId), async (snap) => {
      if (!snap.exists()) return;
      const data = snap.data() || {};
      if (!this.session) return;

      this.session.status = data.status || this.session.status;
      if (data.offer?.sdp) this.session.offerSdp = data.offer.sdp;
      if (data.answer?.sdp) this.session.answerSdp = data.answer.sdp;

      if (data.status === 'ringing' && !this.isCaller && this.state === 'CONNECTING' && data.offer?.sdp && !this.remoteDescSet) {
        try {
          await this.applyOfferAndSendAnswer(callId, data.offer.sdp, this.session.isVideo);
        } catch (err) {
          console.error('[NetchatCall] Late offer answer error:', err);
          await this.endCall();
        }
      } else if (data.status === 'connecting' && this.isCaller) {
        this.tonePlayer.stop();
        this.cancelRingingTimeout();
        if (this.state === 'OUTGOING_RINGING') {
          this.state = 'CONNECTING';
          this.emit();
        }
        if (data.answer?.sdp && this.pc && !this.remoteDescSet) {
          try {
            await this.pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: data.answer.sdp }));
            this.remoteDescSet = true;
            await this.drainQueuedIce();
          } catch (err) {
            console.error('[NetchatCall] Error setting remote answer:', err);
          }
        }
      } else if (data.status === 'active') {
        this.tonePlayer.stop();
        if (this.state !== 'CONNECTED') {
          this.state = 'CONNECTED';
          this.cancelRingingTimeout();
          this.startDurationTimer();
          this.emit();
        }
      } else if (data.status === 'rejected' || data.status === 'busy' || data.status === 'ended') {
        this.cleanup(data.status === 'rejected' ? 'Call declined' : data.status === 'busy' ? 'Contact is busy' : 'Call ended');
      }
    });
  }

  listenToRemoteIce(callId) {
    if (this.remoteIceListener) {
      this.remoteIceListener();
      this.remoteIceListener = null;
    }
    const remoteCol = this.isCaller ? 'receiverCandidates' : 'callerCandidates';
    this.remoteIceListener = onSnapshot(collection(db, 'calls', callId, remoteCol), (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type !== 'added') return;
        const data = change.doc.data() || {};
        if (!data.candidate) return;
        const key = `${data.sdpMid || ''}_${data.sdpMLineIndex ?? 0}_${data.candidate}`;
        if (this.seenCandidates.has(key)) return;
        this.seenCandidates.add(key);

        const candidate = new RTCIceCandidate({
          sdpMid: data.sdpMid || '',
          sdpMLineIndex: data.sdpMLineIndex ?? 0,
          candidate: data.candidate,
        });

        if (this.remoteDescSet && this.pc) {
          this.pc.addIceCandidate(candidate).catch((e) => console.warn('[NetchatCall] addIceCandidate note:', e?.message));
        } else {
          this.queuedIceCandidates.push(candidate);
        }
      });
    });
  }

  async drainQueuedIce() {
    const pending = [...this.queuedIceCandidates];
    this.queuedIceCandidates = [];
    for (const c of pending) {
      try {
        await this.pc?.addIceCandidate(c);
      } catch (e) {
        console.warn('[NetchatCall] Queued ICE candidate notice:', e?.message);
      }
    }
  }

  async rejectIncomingCall() {
    const callId = this.session?.callId;
    this.cleanup();
    if (callId) {
      await updateDoc(doc(db, 'calls', callId), {
        status: 'rejected',
        endedAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      }).catch(() => {});
      notifyCallEnded({ callId }).catch(() => {});
    }
  }

  async endCall() {
    if (this.state === 'INCOMING_RINGING') {
      await this.rejectIncomingCall();
      return;
    }
    const callId = this.session?.callId;
    this.cleanup();
    if (callId) {
      await updateDoc(doc(db, 'calls', callId), {
        status: 'ended',
        endedAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      }).catch(() => {});
      notifyCallEnded({ callId }).catch(() => {});
    }
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
    this.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = !this.isMuted;
    });
    this.emit();
  }

  toggleVideo() {
    this.isVideoOff = !this.isVideoOff;
    this.rawCameraStream?.getVideoTracks().forEach((t) => {
      t.enabled = !this.isVideoOff;
    });
    this.localStream?.getVideoTracks().forEach((t) => {
      t.enabled = !this.isVideoOff;
    });
    this.emit();
  }

  stopFilterPipeline() {
    if (this.filterRafId) {
      cancelAnimationFrame(this.filterRafId);
      this.filterRafId = null;
    }
    if (this.filterStream) {
      this.filterStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
      this.filterStream = null;
    }
    if (this.filterSourceVideo) {
      try {
        this.filterSourceVideo.pause();
        this.filterSourceVideo.srcObject = null;
      } catch {}
      this.filterSourceVideo = null;
    }
    this.filterCanvas = null;
  }

  async setVideoFilter(nextFilterId) {
    const preset = VIDEO_CALL_FILTERS.find((f) => f.id === nextFilterId) || VIDEO_CALL_FILTERS[0];
    this.filterId = preset.id;

    const rawVideoTrack = this.rawCameraStream?.getVideoTracks()?.[0];
    if (!rawVideoTrack) {
      this.emit();
      return;
    }

    if (preset.id === 'normal') {
      this.stopFilterPipeline();
      rawVideoTrack.enabled = !this.isVideoOff;
      await this.replaceOutgoingVideoTrack(rawVideoTrack);
      this.emit();
      return;
    }

    try {
      this.stopFilterPipeline();
      const srcVideo = document.createElement('video');
      srcVideo.muted = true;
      srcVideo.playsInline = true;
      srcVideo.autoplay = true;
      srcVideo.srcObject = new MediaStream([rawVideoTrack]);
      await srcVideo.play().catch(() => {});

      const settings = rawVideoTrack.getSettings?.() || {};
      const width = settings.width || srcVideo.videoWidth || 640;
      const height = settings.height || srcVideo.videoHeight || 480;

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });

      this.filterSourceVideo = srcVideo;
      this.filterCanvas = canvas;

      let lastDrawMs = 0;
      const drawFrame = (ts) => {
        if (!this.filterCanvas || this.filterId === 'normal') return;
        if (ts - lastDrawMs >= 32) {
          lastDrawMs = ts;
          const active = VIDEO_CALL_FILTERS.find((f) => f.id === this.filterId) || preset;
          if (srcVideo.readyState >= 2 && ctx) {
            if (canvas.width !== (srcVideo.videoWidth || width) && srcVideo.videoWidth > 0) {
              canvas.width = srcVideo.videoWidth;
              canvas.height = srcVideo.videoHeight;
            }
            ctx.save();
            ctx.filter = active.cssFilter || 'none';
            ctx.drawImage(srcVideo, 0, 0, canvas.width, canvas.height);
            ctx.filter = 'none';
            if (active.overlayTint) {
              ctx.fillStyle = active.overlayTint;
              ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
            ctx.restore();
          }
        }
        this.filterRafId = requestAnimationFrame(drawFrame);
      };
      this.filterRafId = requestAnimationFrame(drawFrame);

      this.filterStream = canvas.captureStream(30);
      const outTrack = this.filterStream.getVideoTracks()[0];
      if (outTrack) {
        outTrack.enabled = !this.isVideoOff;
        await this.replaceOutgoingVideoTrack(outTrack);
      }
    } catch (err) {
      console.warn('[NetchatCall] Filter activation error:', err?.message);
    }
    this.emit();
  }

  async replaceOutgoingVideoTrack(newVideoTrack) {
    const audioTracks = this.rawCameraStream?.getAudioTracks() || [];
    this.localStream = new MediaStream([...audioTracks, newVideoTrack]);
    if (this.localVideoEl) {
      this.bindVideoElement(this.localVideoEl, this.localStream, true);
    }
    if (this.pc) {
      const videoSender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
      if (videoSender) {
        await videoSender.replaceTrack(newVideoTrack).catch(() => {});
      }
    }
  }

  startRingingTimeout(isCaller) {
    this.cancelRingingTimeout();
    this.ringTimeout = setTimeout(() => {
      if (this.state === 'OUTGOING_RINGING' || this.state === 'INCOMING_RINGING') {
        if (isCaller) this.endCall();
        else this.rejectIncomingCall();
      }
    }, 45_000);
  }

  cancelRingingTimeout() {
    if (this.ringTimeout) {
      clearTimeout(this.ringTimeout);
      this.ringTimeout = null;
    }
  }

  startDurationTimer() {
    if (this.durationTimer) clearInterval(this.durationTimer);
    const startMs = Date.now();
    this.durationTimer = setInterval(() => {
      if (this.state !== 'CONNECTED') return;
      this.callDurationSec = Math.floor((Date.now() - startMs) / 1000);
      this.emit();
    }, 1000);
  }

  closeMediaAndPc() {
    this.stopFilterPipeline();
    if (this.rawCameraStream) {
      this.rawCameraStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
      this.rawCameraStream = null;
    }
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
      this.localStream = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch {}
      this.pc = null;
    }
    this.remoteStream = null;
    if (this.localVideoEl) this.localVideoEl.srcObject = null;
    if (this.remoteVideoEl) this.remoteVideoEl.srcObject = null;
    if (this.remoteAudioEl) this.remoteAudioEl.srcObject = null;
  }

  toggleLiveCaptions() {
    this.captionsEnabled = !this.captionsEnabled;
    if (this.captionsEnabled) {
      this.startLiveCaptions();
    } else {
      this.stopLiveCaptions();
    }
    this.emit();
  }

  cycleCaptionTranslateMode() {
    const order = ['off', 'hi', 'en'];
    const idx = order.indexOf(this.captionTranslateMode);
    this.captionTranslateMode = order[(idx + 1) % order.length];
    if (this.captionTranslateMode !== 'off' && !this.captionsEnabled) {
      this.captionsEnabled = true;
      this.startLiveCaptions();
    } else if (this.captionTranslateMode === 'off') {
      this.liveCaptionTranslated = '';
    } else if (this.liveCaptionOriginal) {
      this.translateCaptionLine(this.liveCaptionOriginal);
    }
    this.emit();
  }

  startLiveCaptions() {
    const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
    if (!SR) {
      this.captionsEnabled = false;
      this.emit('Live captions unavailable on this browser');
      return;
    }
    if (this.captionRecognition) return;
    const spawn = () => {
      if (!this.captionsEnabled || this.state === 'IDLE') return;
      try {
        const rec = new SR();
        const langSetting = getWebSettings(this.uid).voiceAssistantLanguage || '';
        rec.lang = langSetting.includes('hi-IN') ? 'hi-IN' : 'en-IN';
        rec.continuous = true;
        rec.interimResults = true;
        this.captionRecognition = rec;

        rec.onresult = (event) => {
          const lastRes = event.results[event.results.length - 1];
          const text = (lastRes?.[0]?.transcript || '').trim();
          if (!text) return;
          this.liveCaptionOriginal = text;
          this.emit();
          if (this.captionTranslateMode !== 'off') {
            clearTimeout(this.captionTranslateTimer);
            const delay = lastRes.isFinal ? 60 : 520;
            this.captionTranslateTimer = setTimeout(() => {
              this.translateCaptionLine(text);
            }, delay);
          }
        };
        rec.onerror = (ev) => {
          if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
            this.captionsEnabled = false;
            this.captionRecognition = null;
            this.emit('Microphone permission denied for live captions');
          }
        };
        rec.onend = () => {
          this.captionRecognition = null;
          if (this.captionsEnabled && this.state !== 'IDLE') {
            setTimeout(spawn, 280);
          }
        };
        rec.start();
      } catch {
        this.captionRecognition = null;
      }
    };
    spawn();
  }

  stopLiveCaptions() {
    clearTimeout(this.captionTranslateTimer);
    this.captionTranslateTimer = null;
    if (this.captionRecognition) {
      try {
        this.captionRecognition.onresult = null;
        this.captionRecognition.onerror = null;
        this.captionRecognition.onend = null;
        this.captionRecognition.abort();
      } catch {}
      this.captionRecognition = null;
    }
    this.liveCaptionOriginal = '';
    this.liveCaptionTranslated = '';
  }

  async translateCaptionLine(text) {
    const clean = String(text || '').trim();
    if (!clean || this.captionTranslateMode === 'off' || clean === this.lastTranslatedSource) return;
    this.lastTranslatedSource = clean;
    try {
      const token = await auth.currentUser?.getIdToken?.();
      if (!token) return;
      const body = JSON.stringify({ text: clean, targetLanguage: this.captionTranslateMode });
      const endpoints = [
        'https://netchat-media-api.netchat-media-api.workers.dev/v1/ai/translate',
        '/api/netchat-media/v1/ai/translate',
      ];
      for (const ep of endpoints) {
        try {
          const res = await fetch(ep, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body,
          });
          if (!res.ok) continue;
          const data = await res.json();
          if (data?.translatedText && this.captionsEnabled && this.liveCaptionOriginal === clean) {
            this.liveCaptionTranslated = data.translatedText;
            this.emit();
          }
          return;
        } catch {}
      }
    } catch {}
  }

  cleanup(notice = null) {
    this.cancelRingingTimeout();
    clearTimeout(this.iceRestartTimer);
    clearTimeout(this.iceFailureGraceTimer);
    this.iceRestartTimer = null;
    this.iceFailureGraceTimer = null;
    this.iceRestartAttempts = 0;
    this.stopLiveCaptions();
    this.captionsEnabled = false;
    this.captionTranslateMode = 'off';
    this.tonePlayer.stop();
    if (this.durationTimer) {
      clearInterval(this.durationTimer);
      this.durationTimer = null;
    }
    if (this.callDocListener) {
      this.callDocListener();
      this.callDocListener = null;
    }
    if (this.remoteIceListener) {
      this.remoteIceListener();
      this.remoteIceListener = null;
    }
    this.closeMediaAndPc();
    this.state = 'IDLE';
    this.session = null;
    this.callDurationSec = 0;
    this.isMuted = false;
    this.isVideoOff = false;
    this.filterId = 'normal';
    this.remoteDescSet = false;
    this.queuedIceCandidates = [];
    this.seenCandidates.clear();
    this.emit(notice);
  }

  emit(notice = null) {
    this.onCallStateChanged?.({
      state: this.state,
      session: this.session,
      isMuted: this.isMuted,
      isVideoOff: this.isVideoOff,
      filterId: this.filterId,
      durationSec: this.callDurationSec,
      hasRemoteVideo: Boolean(this.remoteStream?.getVideoTracks().length),
      captionsEnabled: this.captionsEnabled,
      captionTranslateMode: this.captionTranslateMode,
      liveCaptionOriginal: this.liveCaptionOriginal,
      liveCaptionTranslated: this.liveCaptionTranslated,
      notice,
    });
  }

  destroy() {
    this.stopListeningForIncomingCalls();
    this.cleanup();
  }
}
