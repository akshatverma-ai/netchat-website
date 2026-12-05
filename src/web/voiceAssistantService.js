/**
 * Bilingual ("Hey Netchat" Hindi + Hinglish + English) Voice Assistant for Web & Desktop.
 * Uses Web Speech API (SpeechRecognition + speechSynthesis) + MediaRecorder auto-silence capture.
 */

const WAKE_PREFIXES = [
  'hey netchat', 'hey net chat', 'hi netchat', 'hello netchat', 'ok netchat',
  'okay netchat', 'suno netchat', 'netchat', 'net chat',
  'हे नेटचैट', 'हे नेट चैट', 'हाय नेटचैट', 'हेलो नेटचैट', 'सुनो नेटचैट', 'नेटचैट', 'नेट चैट',
];

const ACCEPT_CALL_PHRASES = [
  'pick up', 'pickup', 'pick up the call', 'pick the call', 'answer', 'answer call',
  'answer the call', 'accept', 'accept call', 'uthao', 'call uthao', 'netchat uthao',
  'phone uthao', 'utha lo', 'उठाओ', 'कॉल उठाओ', 'पिक अप', 'hello', 'हेलो',
];

const REJECT_CALL_PHRASES = [
  'cut karo', 'cut', 'cut the call', 'cut call', 'reject', 'reject call', 'decline',
  'cancel call', 'kaat do', 'kat do', 'call kaat do', 'phone kaat do',
  'काट दो', 'कट करो', 'कॉल काट दो', 'फोन काट दो',
];

export function transliterateDevanagari(input = '') {
  if (!/[\u0900-\u097F]/.test(input)) return input;
  const consonants = {
    क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'ny',
    ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
    प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v',
    श: 'sh', ष: 'sh', स: 's', ह: 'h', क़: 'q', ख़: 'kh', ग़: 'g', ज़: 'z', ड़: 'r', फ़: 'f',
  };
  const vowels = {
    अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऋ: 'ri',
  };
  const matras = {
    'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri',
  };
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (vowels[ch]) {
      out += vowels[ch];
    } else if (consonants[ch]) {
      out += consonants[ch];
      const next = input[i + 1] || '';
      if (next === '्') {
        i++;
      } else if (matras[next]) {
        out += matras[next];
        i++;
      } else if (next === 'ं' || next === 'ँ') {
        out += 'an';
        i++;
      } else if (next && next !== ' ') {
        out += 'a';
      }
    } else if (ch === 'ं' || ch === 'ँ') {
      out += 'n';
    } else {
      out += ch;
    }
  }
  return out;
}

export function normalizeVoiceText(str = '') {
  return String(str).replace(/[।]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function containsWakeWord(transcript = '') {
  const norm = normalizeVoiceText(transcript).toLowerCase();
  return WAKE_PREFIXES.some((p) => norm === p || norm.startsWith(`${p} `) || norm.includes(` ${p} `));
}

export function stripWakeWord(transcript = '') {
  const cleaned = normalizeVoiceText(transcript);
  const lower = cleaned.toLowerCase();
  for (const prefix of WAKE_PREFIXES) {
    if (lower === prefix) return '';
    if (lower.startsWith(`${prefix} `)) {
      return cleaned.slice(prefix.length).replace(/^[\s,:-]+/, '').trim();
    }
    const idx = lower.indexOf(`${prefix} `);
    if (idx >= 0 && idx <= 24) {
      return cleaned.slice(idx + prefix.length).replace(/^[\s,:-]+/, '').trim();
    }
  }
  return cleaned;
}

export function parseIncomingCallPhrase(transcript = '') {
  const stripped = (stripWakeWord(transcript) || normalizeVoiceText(transcript))
    .toLowerCase()
    .replace(/[.,!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return null;
  if (REJECT_CALL_PHRASES.some((p) => stripped === p || stripped.includes(p))) return false;
  if (ACCEPT_CALL_PHRASES.some((p) => stripped === p || stripped.includes(p))) return true;
  return null;
}

function cleanContact(raw = '') {
  return raw
    .trim()
    .replace(/^(?:to|for|with)\s+/i, '')
    .replace(/\s+(?:ko|को)$/i, '')
    .replace(/^[\s,.:!?]+|[\s,.:!?]+$/g, '');
}

function cleanMsgBody(raw = '') {
  return raw.trim().replace(/^(?:ki|की|कि|that|saying)\s+/i, '').replace(/^[\s,:]+/, '').trim();
}

export function parseBilingualVoiceCommand(rawTranscript = '') {
  const trimmed = normalizeVoiceText(rawTranscript);
  if (!trimmed) return { type: 'UNKNOWN', raw: rawTranscript };

  const hadWake = containsWakeWord(trimmed);
  const body = stripWakeWord(trimmed);
  if (!body) {
    return hadWake ? { type: 'WAKE_ONLY' } : { type: 'UNKNOWN', raw: rawTranscript };
  }

  // 1. Voice Note
  const voicePatterns = [
    /^(.+?)\s+(?:ko|to|ke\s+liye)\s+(?:ek\s+)?voice\s+(?:message|msg|note|memo|recording)\s+(?:bhejo|bhej\s+do|karo|send\s+karo|send|record\s+karo)(?:\s+.*)?$/i,
    /^(.+?)\s+(?:को|के\s+लिए)\s+(?:एक\s+)?(?:वॉइस|आवाज|ऑडियो)\s*(?:मैसेज|नोट|संदेश)\s*(?:भेजो|भेज\s+दो|करो)?(?:\s+.*)?$/,
    /^(?:send|record|leave)\s+(?:a\s+)?(?:voice\s+(?:message|msg|note|memo)|audio\s+message)\s+(?:to|for)\s+(.+)$/i,
    /^(?:voice\s+(?:message|msg|note)|audio\s+message)\s+(?:to\s+|for\s+)?(.+)$/i,
  ];
  for (const re of voicePatterns) {
    const m = body.match(re);
    if (m) {
      const contactQuery = cleanContact(m[1]);
      if (contactQuery) return { type: 'SEND_VOICE', contactQuery };
    }
  }

  // 2. Video Call
  const videoPatterns = [
    /^(.+?)\s+(?:ko|par|pe)\s+video\s+call\s*(?:karo|lagao|laga\s+do|milao|mila\s+do|start\s+karo|kar\s+do)?$/i,
    /^(.+?)\s+(?:को|पर)\s+(?:वीडियो|विडिओ)\s*(?:कॉल|फोन)\s*(?:लगाओ|करो|मिलाओ)?$/,
    /^(?:start\s+|make\s+|place\s+|do\s+)?(?:a\s+)?video\s+call\s+(?:to|with|on\s+netchat\s+(?:to|with)|par)?\s*(.+?)(?:\s+on\s+netchat)?$/i,
    /^video\s+call\s+(.+)$/i,
  ];
  for (const re of videoPatterns) {
    const m = body.match(re);
    if (m) {
      const contactQuery = cleanContact(m[1]);
      if (contactQuery) return { type: 'START_CALL', contactQuery, isVideo: true };
    }
  }

  // 3. Audio Call
  const audioPatterns = [
    /^(.+?)\s+(?:ko|par|pe)\s+(?:voice\s+|audio\s+)?(?:call|phone|ring)\s*(?:lagao|karo|milao|laga\s+do|kar\s+do)?$/i,
    /^(.+?)\s+(?:को|पर)\s+(?:वॉइस\s+|ऑडियो\s+)?(?:कॉल|फोन)\s*(?:लगाओ|करो|मिलाओ)?$/,
    /^(?:start\s+|make\s+|place\s+)?(?:a\s+|an\s+)?(?:voice|audio)\s+call\s+(?:to|with)\s+(.+?)(?:\s+on\s+netchat)?$/i,
    /^(?:call|phone|ring)\s+(.+?)(?:\s+on\s+netchat)?$/i,
  ];
  for (const re of audioPatterns) {
    const m = body.match(re);
    if (m) {
      const contactQuery = cleanContact(m[1]);
      if (contactQuery) return { type: 'START_CALL', contactQuery, isVideo: false };
    }
  }

  // 4. Text Message
  const textPatterns = [
    /^(.+?)\s+(?:ko|to)\s+(?:message|msg|text|whatsapp|netchat|likho|likh\s+do|batao|bata\s+do|bhejo|bol\s+do)\s*(?:karo|bhejo|do|kar\s+do|send\s+karo)?\s*(?:ki|that|saying|boldo|:)?\s+(.+)$/i,
    /^(.+?)\s+(?:को)\s+(?:मैसेज|मेसेज|संदेश|टेक्स्ट|लिखो|बताओ|भेजो)\s*(?:करो|भेजो|दो)?\s*(?:कि|की|:)?\s+(.+)$/,
    /^(?:send\s+(?:a\s+)?(?:text\s+)?(?:message|msg|text)\s+to|message|text|msg|tell|write\s+to)\s+(.+?)\s+(?:saying|that|ki|likho|:)\s+(.+)$/i,
    /^(?:send\s+(?:a\s+)?(?:message|msg|text)\s+to|message|text)\s+([^\s]+)\s+(.+)$/i,
  ];
  for (const re of textPatterns) {
    const m = body.match(re);
    if (m) {
      const contactQuery = cleanContact(m[1]);
      const messageBody = cleanMsgBody(m[2]);
      if (contactQuery && messageBody) return { type: 'SEND_TEXT', contactQuery, messageBody };
    }
  }

  return { type: 'UNKNOWN', raw: rawTranscript };
}

function similarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

export function matchWebContact(query = '', conversations = []) {
  const normTok = (s) => transliterateDevanagari(String(s)).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const q = normTok(query);
  if (!q || !conversations.length) return { bestMatch: null, ambiguous: [] };

  const scored = conversations
    .map((conv) => {
      const nameLatin = normTok(conv.name || conv.email || '');
      const tokens = nameLatin.split(' ').filter(Boolean);
      const emailPrefix = normTok((conv.email || '').split('@')[0] || '');
      let score = 0;
      if (nameLatin === q || emailPrefix === q) score = 100;
      else if (tokens.includes(q)) score = 92;
      else if (tokens.some((t) => t.startsWith(q) && q.length >= 2) || nameLatin.startsWith(q)) score = 84;
      else if (nameLatin.includes(q) && q.length >= 3) score = 78;
      else {
        const sim = Math.max(similarity(q, nameLatin), ...tokens.map((t) => similarity(q, t)));
        if (sim >= 0.72) score = Math.round(sim * 85);
      }
      return { conv, score };
    })
    .filter((s) => s.score >= 60)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return { bestMatch: null, ambiguous: [] };
  if (scored.length === 1) return { bestMatch: scored[0].conv, ambiguous: [] };
  const [top, second] = scored;
  if (top.score - second.score <= 6 && second.score >= 82) {
    return {
      bestMatch: null,
      ambiguous: scored.filter((s) => top.score - s.score <= 6 && s.score >= 82).slice(0, 4).map((s) => s.conv),
    };
  }
  return { bestMatch: top.conv, ambiguous: [] };
}

export class WebVoiceAssistantController {
  constructor(callbacks) {
    this.cb = callbacks; // { getSettings, getConversations, onSendText, onSendVoiceNote, onStartCall, onAcceptCall, onRejectCall, onUiChange }
    this.SpeechRecognitionCtor = typeof window !== 'undefined'
      ? (window.SpeechRecognition || window.webkitSpeechRecognition)
      : null;
    this.recognition = null;
    this.mode = 'IDLE'; // IDLE | WAKE | COMMAND | DISAMBIG | VOICE_NOTE | EXECUTING | INCOMING_CALL
    this.pendingDisambigCmd = null;
    this.pendingCandidates = [];
    this.isVisible = false;
    this.transcript = '';
    this.actionTitle = '';
    this.actionSubtitle = '';
    this.wakeRestartTimer = null;
    this.hideTimer = null;
    this.recStopFn = null;
    this.isIncomingMode = false;
  }

  emit() {
    this.cb.onUiChange?.({
      mode: this.mode,
      isVisible: this.isVisible,
      transcript: this.transcript,
      actionTitle: this.actionTitle,
      actionSubtitle: this.actionSubtitle,
      candidates: this.pendingCandidates,
    });
  }

  getRecognitionLang() {
    const lang = this.cb.getSettings?.().voiceAssistantLanguage || 'Auto Bilingual (Hindi + English)';
    if (lang.includes('hi-IN')) return 'hi-IN';
    return 'en-IN';
  }

  speak(text, onDone) {
    try {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
        onDone?.();
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = this.getRecognitionLang();
      utter.rate = 1.02;
      let fired = false;
      const doneOnce = () => {
        if (fired) return;
        fired = true;
        onDone?.();
      };
      utter.onend = doneOnce;
      utter.onerror = doneOnce;
      setTimeout(doneOnce, Math.min(8000, text.length * 75 + 1500));
      window.speechSynthesis.speak(utter);
    } catch {
      onDone?.();
    }
  }

  refreshPassiveWake() {
    clearTimeout(this.wakeRestartTimer);
    const settings = this.cb.getSettings?.() || {};
    if (!settings.voiceWakeWordEnabled || !this.SpeechRecognitionCtor || this.mode !== 'IDLE' || this.isIncomingMode) {
      if (!settings.voiceWakeWordEnabled && this.mode === 'WAKE') {
        this.stopRecognition();
        this.mode = 'IDLE';
        this.emit();
      }
      return;
    }
    this.startRecognition('WAKE');
  }

  activateManually() {
    if (!this.SpeechRecognitionCtor) {
      this.isVisible = true;
      this.mode = 'IDLE';
      this.actionTitle = 'Voice Recognition Unsupported';
      this.actionSubtitle = 'Use Chrome, Edge, or Netchat Desktop for Hey Netchat voice commands';
      this.emit();
      this.scheduleHide(2800);
      return;
    }
    clearTimeout(this.hideTimer);
    clearTimeout(this.wakeRestartTimer);
    this.pendingDisambigCmd = null;
    this.pendingCandidates = [];
    this.isVisible = true;
    this.mode = 'COMMAND';
    this.transcript = '';
    this.actionTitle = 'Hey Netchat is listening';
    this.actionSubtitle = 'Speak in Hindi, Hinglish, or English';
    this.emit();
    this.startRecognition('COMMAND');
  }

  cancel() {
    clearTimeout(this.hideTimer);
    clearTimeout(this.wakeRestartTimer);
    if (this.recStopFn) {
      try { this.recStopFn(false); } catch {}
      this.recStopFn = null;
    }
    this.stopRecognition();
    try { window.speechSynthesis?.cancel(); } catch {}
    this.mode = 'IDLE';
    this.isVisible = false;
    this.pendingDisambigCmd = null;
    this.pendingCandidates = [];
    this.emit();
    setTimeout(() => this.refreshPassiveWake(), 600);
  }

  pickCandidate(conv) {
    if (!this.pendingDisambigCmd || !conv) return;
    const cmd = this.pendingDisambigCmd;
    this.pendingDisambigCmd = null;
    this.pendingCandidates = [];
    this.stopRecognition();
    this.executeCommand(cmd, conv);
  }

  onIncomingCallRinging(callerName, isVideo, tonePlayer) {
    const settings = this.cb.getSettings?.() || {};
    const announce = settings.announceIncomingCaller !== false;
    const voiceAnswer = settings.voiceCallAnswerEnabled !== false && Boolean(this.SpeechRecognitionCtor);
    if (!announce && !voiceAnswer) return;

    this.isIncomingMode = true;
    clearTimeout(this.hideTimer);
    clearTimeout(this.wakeRestartTimer);
    this.stopRecognition();

    const cleanCaller = callerName || 'Netchat Contact';
    const isHindi = (settings.voiceAssistantLanguage || '').includes('hi-IN');
    const prompt = isHindi
      ? `${cleanCaller} का नेटचैट ${isVideo ? 'वीडियो ' : ''}कॉल आ रहा है। कॉल उठाओ या काट दो बोलें।`
      : `Incoming Netchat ${isVideo ? 'video call' : 'call'} from ${cleanCaller}. Say pick up or cut karo.`;

    if (voiceAnswer) {
      this.isVisible = true;
      this.mode = 'INCOMING_CALL';
      this.transcript = '';
      this.actionTitle = `Incoming ${isVideo ? 'Video' : 'Voice'} Call: ${cleanCaller}`;
      this.actionSubtitle = 'Say "Pick up" / "Call uthao" or "Cut karo"';
      this.emit();
    }

    if (announce) {
      tonePlayer?.pauseTemporarily?.(3600);
      this.speak(prompt, () => {
        if (this.isIncomingMode && voiceAnswer) this.startRecognition('INCOMING_CALL');
      });
    } else if (voiceAnswer) {
      this.startRecognition('INCOMING_CALL');
    }
  }

  onIncomingCallEnded() {
    if (!this.isIncomingMode) return;
    this.isIncomingMode = false;
    this.stopRecognition();
    try { window.speechSynthesis?.cancel(); } catch {}
    if (this.mode === 'INCOMING_CALL') {
      this.mode = 'IDLE';
      this.isVisible = false;
      this.emit();
    }
    setTimeout(() => this.refreshPassiveWake(), 600);
  }

  stopRecognition() {
    if (this.recognition) {
      try {
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        this.recognition.abort();
      } catch {}
      this.recognition = null;
    }
  }

  startRecognition(targetMode) {
    if (!this.SpeechRecognitionCtor) return;
    this.stopRecognition();
    const rec = new this.SpeechRecognitionCtor();
    rec.lang = this.getRecognitionLang();
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.continuous = false;
    this.recognition = rec;
    this.mode = targetMode;

    rec.onresult = (event) => {
      const res = event.results[event.results.length - 1];
      if (!res) return;
      const text = (res[0]?.transcript || '').trim();
      if (!res.isFinal) {
        if (targetMode !== 'WAKE' && text) {
          this.transcript = text;
          this.emit();
        }
        return;
      }
      const candidates = Array.from(res).map((alt) => (alt.transcript || '').trim()).filter(Boolean);
      this.handleResult(targetMode, text, candidates);
    };

    rec.onerror = () => {
      this.recognition = null;
      if (targetMode === 'WAKE') {
        this.mode = 'IDLE';
        this.wakeRestartTimer = setTimeout(() => this.refreshPassiveWake(), 1500);
      } else if (targetMode === 'INCOMING_CALL' && this.isIncomingMode) {
        setTimeout(() => {
          if (this.isIncomingMode) this.startRecognition('INCOMING_CALL');
        }, 700);
      } else if (targetMode === 'COMMAND' || targetMode === 'DISAMBIG') {
        this.mode = 'IDLE';
        this.actionTitle = "Didn't catch that";
        this.actionSubtitle = 'Click the Mic Orb and try again';
        this.emit();
        this.scheduleHide(2200);
      }
    };

    rec.onend = () => {
      if (this.recognition === rec) {
        this.recognition = null;
        if (targetMode === 'WAKE') {
          this.mode = 'IDLE';
          this.wakeRestartTimer = setTimeout(() => this.refreshPassiveWake(), 900);
        } else if (targetMode === 'INCOMING_CALL' && this.isIncomingMode) {
          setTimeout(() => {
            if (this.isIncomingMode) this.startRecognition('INCOMING_CALL');
          }, 500);
        }
      }
    };

    try {
      rec.start();
    } catch {
      this.recognition = null;
    }
  }

  handleResult(targetMode, bestText, candidates) {
    this.stopRecognition();

    if (targetMode === 'WAKE') {
      const hit = candidates.find((c) => containsWakeWord(c));
      if (!hit) {
        this.mode = 'IDLE';
        this.wakeRestartTimer = setTimeout(() => this.refreshPassiveWake(), 700);
        return;
      }
      this.isVisible = true;
      const body = stripWakeWord(hit);
      if (body) {
        this.transcript = hit;
        this.processCommand(hit);
      } else {
        this.mode = 'COMMAND';
        this.transcript = 'Hey Netchat';
        this.actionTitle = 'Yes, listening...';
        this.actionSubtitle = 'Speak your command';
        this.emit();
        this.speak("Yes, I'm listening", () => this.startRecognition('COMMAND'));
      }
      return;
    }

    if (targetMode === 'INCOMING_CALL') {
      for (const c of candidates) {
        const decision = parseIncomingCallPhrase(c);
        if (decision !== null) {
          this.isIncomingMode = false;
          this.transcript = c;
          this.actionTitle = decision ? 'Answering Call...' : 'Cutting Call...';
          this.emit();
          if (decision) this.cb.onAcceptCall?.();
          else this.cb.onRejectCall?.();
          this.scheduleHide(900);
          return;
        }
      }
      if (this.isIncomingMode) this.startRecognition('INCOMING_CALL');
      return;
    }

    if (targetMode === 'DISAMBIG') {
      const cmd = this.pendingDisambigCmd;
      const list = this.pendingCandidates;
      if (cmd && list.length) {
        const matched = matchWebContact(bestText, list).bestMatch
          || list.find((c) => bestText.toLowerCase().includes((c.name || '').split(' ')[0].toLowerCase()));
        if (matched) {
          this.pendingDisambigCmd = null;
          this.pendingCandidates = [];
          this.executeCommand(cmd, matched);
          return;
        }
      }
      this.pendingDisambigCmd = null;
      this.pendingCandidates = [];
      this.mode = 'IDLE';
      this.actionTitle = 'Contact not matched';
      this.actionSubtitle = 'Tap the Mic Orb to try again';
      this.emit();
      this.scheduleHide(2200);
      return;
    }

    if (targetMode === 'COMMAND') {
      if (!bestText) {
        this.mode = 'IDLE';
        this.actionTitle = 'No speech detected';
        this.actionSubtitle = 'Try speaking closer to your microphone';
        this.emit();
        this.scheduleHide(2000);
      } else {
        this.transcript = bestText;
        this.processCommand(bestText);
      }
    }
  }

  processCommand(rawText) {
    const cmd = parseBilingualVoiceCommand(rawText);
    const convs = this.cb.getConversations?.() || [];

    if (cmd.type === 'WAKE_ONLY') {
      this.mode = 'COMMAND';
      this.actionTitle = 'Listening...';
      this.actionSubtitle = 'Say "Rahul ko message karo..." or "Video call Priya"';
      this.emit();
      this.speak('Yes? Tell me who to message or call.', () => this.startRecognition('COMMAND'));
      return;
    }

    if (cmd.type === 'UNKNOWN') {
      this.mode = 'IDLE';
      this.actionTitle = 'Command not recognized';
      this.actionSubtitle = 'Try: "Rahul ko message karo..." or "Aman ko call lagao"';
      this.emit();
      this.speak("Sorry, I didn't understand that command");
      this.scheduleHide(2600);
      return;
    }

    const { bestMatch, ambiguous } = matchWebContact(cmd.contactQuery, convs);
    if (bestMatch) {
      this.executeCommand(cmd, bestMatch);
    } else if (ambiguous.length) {
      this.pendingDisambigCmd = cmd;
      this.pendingCandidates = ambiguous;
      const namesPrompt = ambiguous.slice(0, 2).map((c) => c.name || c.email).join(' or ');
      this.mode = 'DISAMBIG';
      this.actionTitle = 'Choose Contact';
      this.actionSubtitle = `Did you mean ${namesPrompt}?`;
      this.emit();
      this.speak(`Did you mean ${namesPrompt}?`, () => this.startRecognition('DISAMBIG'));
    } else {
      this.mode = 'IDLE';
      this.actionTitle = `Contact "${cmd.contactQuery}" not found`;
      this.actionSubtitle = 'Open or save this contact in Netchat first';
      this.emit();
      this.speak(`Sorry, I could not find ${cmd.contactQuery} in your Netchat contacts`);
      this.scheduleHide(2600);
    }
  }

  executeCommand(cmd, conv) {
    const name = conv.name || conv.email || 'Contact';
    if (cmd.type === 'SEND_TEXT') {
      this.mode = 'EXECUTING';
      this.actionTitle = `Sending to ${name}...`;
      this.actionSubtitle = `"${cmd.messageBody}"`;
      this.emit();
      this.speak(`Sending message to ${name}`);
      Promise.resolve(this.cb.onSendText?.(conv, cmd.messageBody)).finally(() => {
        this.mode = 'IDLE';
        this.scheduleHide(2200);
      });
    } else if (cmd.type === 'START_CALL') {
      const label = cmd.isVideo ? `Starting video call with ${name}...` : `Calling ${name}...`;
      this.mode = 'EXECUTING';
      this.actionTitle = label;
      this.actionSubtitle = cmd.isVideo ? 'Connecting WebRTC Video' : 'Connecting WebRTC Audio';
      this.emit();
      this.speak(label);
      Promise.resolve(this.cb.onStartCall?.(conv, cmd.isVideo)).finally(() => {
        this.mode = 'IDLE';
        this.scheduleHide(1800);
      });
    } else if (cmd.type === 'SEND_VOICE') {
      this.mode = 'VOICE_NOTE';
      this.actionTitle = `Voice Note to ${name}`;
      this.actionSubtitle = 'Preparing microphone...';
      this.emit();
      this.speak('Speak your voice message now', () => this.captureAutoSilenceVoiceNote(conv, name));
    }
  }

  async captureAutoSilenceVoiceNote(conv, name) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = AudioCtx ? new AudioCtx() : null;
      let analyser = null;
      let dataArray = null;
      if (ctx) {
        const src = ctx.createMediaStreamSource(stream);
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        dataArray = new Uint8Array(analyser.frequencyBinCount);
      }

      const chunks = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.start();
      this.mode = 'VOICE_NOTE';
      this.actionTitle = `Recording Voice Note for ${name}`;
      this.actionSubtitle = 'Speak now — auto-sends after pause';
      this.emit();

      const startedAt = Date.now();
      let heardSpeech = false;
      let silenceSince = 0;

      const finish = async (shouldSend) => {
        clearInterval(poll);
        this.recStopFn = null;
        try {
          if (recorder.state !== 'inactive') {
            await new Promise((resolve) => {
              recorder.onstop = resolve;
              recorder.stop();
            });
          }
        } catch {}
        stream.getTracks().forEach((t) => t.stop());
        if (ctx) ctx.close().catch(() => {});

        const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        if (shouldSend && chunks.length > 0) {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          this.mode = 'EXECUTING';
          this.actionTitle = `Voice Note Sent to ${name}`;
          this.actionSubtitle = `${durationSec}s audio message`;
          this.emit();
          await this.cb.onSendVoiceNote?.(conv, blob, durationSec);
          this.speak(`Voice message sent to ${name}`);
        } else {
          this.actionTitle = 'Voice Note Cancelled';
          this.actionSubtitle = 'No speech detected';
          this.emit();
        }
        this.mode = 'IDLE';
        this.scheduleHide(2000);
      };

      this.recStopFn = finish;

      const poll = setInterval(() => {
        const now = Date.now();
        let energy = 0;
        if (analyser && dataArray) {
          analyser.getByteTimeDomainData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += Math.abs(dataArray[i] - 128);
          }
          energy = sum / dataArray.length;
        }
        if (energy > 3.2) {
          heardSpeech = true;
          silenceSince = 0;
        } else if (heardSpeech) {
          if (!silenceSince) silenceSince = now;
          if (now - silenceSince >= 1800) {
            finish(true);
            return;
          }
        } else if (now - startedAt >= 6500) {
          finish(false);
          return;
        }
        if (now - startedAt >= 60000) finish(true);
      }, 120);
    } catch {
      this.mode = 'IDLE';
      this.actionTitle = 'Microphone Permission Required';
      this.actionSubtitle = 'Allow mic access to record voice notes';
      this.emit();
      this.scheduleHide(2400);
    }
  }

  scheduleHide(ms) {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      if (this.mode === 'IDLE' && !this.isIncomingMode) {
        this.isVisible = false;
        this.emit();
        this.refreshPassiveWake();
      }
    }, ms);
  }
}
