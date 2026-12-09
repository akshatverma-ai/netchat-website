/**
 * Bilingual ("Hey Netchat" Hindi + Hinglish + English) Voice Assistant for Web & Desktop.
 * Uses Web Speech API (SpeechRecognition + speechSynthesis) + MediaRecorder auto-silence capture.
 */

const WAKE_PREFIXES = [
  'hey netchat', 'hey net chat', 'hey next chat', 'hey nat chat', 'hey night chat',
  'hi netchat', 'hello netchat', 'ok netchat', 'okay netchat', 'suno netchat',
  'netchat', 'net chat', 'next chat', 'nat chat', 'night chat',
  'à¤¹à¥‡ à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ', 'à¤¹à¥‡ à¤¨à¥‡à¤Ÿ à¤šà¥ˆà¤Ÿ', 'à¤¹à¤¾à¤¯ à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ', 'à¤¹à¥‡à¤²à¥‹ à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ', 'à¤¸à¥à¤¨à¥‹ à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ',
  'à¤¨à¥‡à¤•à¥à¤¸à¥à¤Ÿ à¤šà¥ˆà¤Ÿ', 'à¤¨à¥‡à¤Ÿ à¤šà¥ˆà¤Ÿ', 'à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ',
];

const ACCEPT_CALL_PHRASES = [
  'pick up', 'pickup', 'pick up the call', 'pick the call', 'answer', 'answer call',
  'answer the call', 'accept', 'accept call', 'uthao', 'utha le', 'utha lo',
  'call uthao', 'call utha le', 'netchat uthao', 'phone uthao', 'phone utha le',
  'à¤‰à¤ à¤¾à¤“', 'à¤‰à¤ à¤¾ à¤²à¥‡', 'à¤•à¥‰à¤² à¤‰à¤ à¤¾à¤“', 'à¤•à¥‰à¤² à¤‰à¤ à¤¾ à¤²à¥‡', 'à¤ªà¤¿à¤• à¤…à¤ª', 'hello', 'à¤¹à¥‡à¤²à¥‹',
];

const REJECT_CALL_PHRASES = [
  'cut karo', 'cut kar', 'cut', 'cut the call', 'cut call', 'call cut', 'call cut karo', 'call cut kar',
  'reject', 'reject call', 'decline', 'cancel call', 'disconnect', 'disconnect call', 'end call', 'hang up',
  'phone rakho', 'rakh do', 'kaat do', 'kaat de', 'kat do', 'kat de', 'call kaat do', 'call kaat de',
  'phone kaat do', 'band kar', 'band karo', 'à¤•à¤¾à¤Ÿ à¤¦à¥‹', 'à¤•à¤¾à¤Ÿ à¤¦à¥‡', 'à¤•à¤Ÿ à¤•à¤°à¥‹', 'à¤•à¥‰à¤² à¤•à¤¾à¤Ÿ à¤¦à¥‹', 'à¤•à¥‰à¤² à¤•à¤Ÿ à¤•à¤°à¥‹',
  'à¤«à¥‹à¤¨ à¤•à¤¾à¤Ÿ à¤¦à¥‹', 'à¤¡à¤¿à¤¸à¥à¤•à¤¨à¥‡à¤•à¥à¤Ÿ',
];

export function parseConnectedCallControlPhrase(transcript = '') {
  const cleaned = (stripWakeWord(transcript) || normalizeVoiceText(transcript))
    .toLowerCase()
    .replace(/[.,!?à¥¤]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;

  if (['mute', 'mute karo', 'mic band karo', 'mute mic'].includes(cleaned)) return 'MUTE_ON';
  if (['unmute', 'unmute karo', 'mic on karo', 'unmute mic'].includes(cleaned)) return 'MUTE_OFF';
  if ((cleaned.includes('camera') || cleaned.includes('video')) &&
    (cleaned.includes('band') || cleaned.includes('off') || cleaned.includes('disable')) &&
    !cleaned.includes('call')) return 'CAMERA_OFF';
  if (cleaned.includes('camera') && (cleaned.includes('on') || cleaned.includes('chalu') || cleaned.includes('enable'))) {
    return 'CAMERA_ON';
  }
  if (/\b(?:call\s+cut(?:\s+karo|\s+kar)?|cut\s+karo|cut\s+the\s+call|call\s+kaat\s*(?:do|de)|kaat\s+do|end\s+(?:the\s+)?call|hang\s*up|disconnect(?:\s+call)?)\b/i.test(cleaned)) {
    return 'END_CALL';
  }
  return null;
}

export function parseUrgentWebCallControl(transcript = '', activeCallState = 'NONE') {
  const state = String(activeCallState || 'NONE').toUpperCase();
  if (state === 'INCOMING' || state === 'INCOMING_RINGING') {
    const inc = parseIncomingCallPhrase(transcript);
    if (inc !== null) return inc ? { type: 'ACCEPT_CALL' } : { type: 'REJECT_CALL' };
  }
  if (state !== 'NONE' && state !== 'IDLE') {
    const ctrl = parseConnectedCallControlPhrase(transcript);
    if (ctrl) return { type: 'CALL_CONTROL', action: ctrl };
  }
  const cleaned = (stripWakeWord(transcript) || normalizeVoiceText(transcript))
    .toLowerCase()
    .replace(/[.,!?à¥¤]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleaned.split(' ').filter(Boolean);
  if (words.length >= 1 && words.length <= 4) {
    if (ACCEPT_CALL_PHRASES.includes(cleaned)) return { type: 'ACCEPT_CALL' };
    if (REJECT_CALL_PHRASES.includes(cleaned)) return { type: 'REJECT_CALL' };
    const ctrl = parseConnectedCallControlPhrase(cleaned);
    if (ctrl) return { type: 'CALL_CONTROL', action: ctrl };
  }
  return null;
}

export function transliterateDevanagari(input = '') {
  if (!/[\u0900-\u097F]/.test(input)) return input;
  const consonants = {
    à¤•: 'k', à¤–: 'kh', à¤—: 'g', à¤˜: 'gh', à¤™: 'n', à¤š: 'ch', à¤›: 'chh', à¤œ: 'j', à¤: 'jh', à¤ž: 'ny',
    à¤Ÿ: 't', à¤ : 'th', à¤¡: 'd', à¤¢: 'dh', à¤£: 'n', à¤¤: 't', à¤¥: 'th', à¤¦: 'd', à¤§: 'dh', à¤¨: 'n',
    à¤ª: 'p', à¤«: 'ph', à¤¬: 'b', à¤­: 'bh', à¤®: 'm', à¤¯: 'y', à¤°: 'r', à¤²: 'l', à¤µ: 'v',
    à¤¶: 'sh', à¤·: 'sh', à¤¸: 's', à¤¹: 'h', à¤•à¤¼: 'q', à¤–à¤¼: 'kh', à¤—à¤¼: 'g', à¤œà¤¼: 'z', à¤¡à¤¼: 'r', à¤«à¤¼: 'f',
  };
  const vowels = {
    à¤…: 'a', à¤†: 'aa', à¤‡: 'i', à¤ˆ: 'ee', à¤‰: 'u', à¤Š: 'oo', à¤: 'e', à¤: 'ai', à¤“: 'o', à¤”: 'au', à¤‹: 'ri',
  };
  const matras = {
    'à¤¾': 'a', 'à¤¿': 'i', 'à¥€': 'i', 'à¥': 'u', 'à¥‚': 'u', 'à¥‡': 'e', 'à¥ˆ': 'ai', 'à¥‹': 'o', 'à¥Œ': 'au', 'à¥ƒ': 'ri',
  };
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (vowels[ch]) {
      out += vowels[ch];
    } else if (consonants[ch]) {
      out += consonants[ch];
      const next = input[i + 1] || '';
      if (next === 'à¥') {
        i++;
      } else if (matras[next]) {
        out += matras[next];
        i++;
      } else if (next === 'à¤‚' || next === 'à¤') {
        out += 'an';
        i++;
      } else if (next && next !== ' ') {
        out += 'a';
      }
    } else if (ch === 'à¤‚' || ch === 'à¤') {
      out += 'n';
    } else {
      out += ch;
    }
  }
  return out;
}

export function normalizeVoiceText(str = '') {
  return String(str).replace(/[à¥¤]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function containsWakeWord(transcript = '') {
  const norm = normalizeVoiceText(transcript).toLowerCase();
  if (WAKE_PREFIXES.some((p) => norm === p || norm.startsWith(`${p} `) || norm.includes(` ${p} `))) {
    if (WAKE_PREFIXES.some((p) => norm === p || norm.startsWith(`${p} `) || norm.includes(` ${p} `) || norm.endsWith(` ${p}`) || norm.includes(p))) {
      return true;
    }
    const toks = norm.split(' ').filter(Boolean);
    if (toks.length && similarity(toks[0], 'netchat') >= 0.78) return true;
    if (toks.length >= 2 && similarity(toks[0] + toks[1], 'netchat') >= 0.80) return true;
    if (toks.length >= 3 && ['hey', 'hi', 'ok'].includes(toks[0]) && similarity(toks[1] + toks[2], 'netchat') >= 0.78) return true;
    for (let i = 0; i < toks.length; i++) {
      if (similarity(toks[i], 'netchat') >= 0.76) return true;
      if (i + 1 < toks.length && similarity(toks[i] + toks[i + 1], 'netchat') >= 0.78) return true;
    }
    return false;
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
    const words = cleaned.split(' ').filter(Boolean);
    if (words.length && similarity(words[0].toLowerCase(), 'netchat') >= 0.78) {
      return words.slice(1).join(' ').replace(/^[\s,:-]+/, '').trim();
    }
    if (words.length >= 2 && similarity((words[0] + words[1]).toLowerCase(), 'netchat') >= 0.80) {
      return words.slice(2).join(' ').replace(/^[\s,:-]+/, '').trim();
    }
    if (words.length >= 3 && ['hey', 'hi', 'ok'].includes(words[0].toLowerCase()) && similarity((words[1] + words[2]).toLowerCase(), 'netchat') >= 0.78) {
      return words.slice(3).join(' ').replace(/^[\s,:-]+/, '').trim();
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

  export function extractTranslationLanguage(rawTranscript = '') {
    const text = normalizeVoiceText(rawTranscript);
    const low = text.toLowerCase();
    if (/\b(?:in\s+english|english\s+(?:mein|me|main)|angrezi\s+(?:mein|me|main)|translate\s+(?:to|in)\s+english)\b/i.test(low) ||
      /(?:à¤…à¤‚à¤—à¥à¤°à¥‡à¤œà¥€|à¤‡à¤‚à¤—à¥à¤²à¤¿à¤¶)\s*(?:à¤®à¥‡à¤‚)/.test(text)) {
      return 'en';
    }
    if (/\b(?:in\s+hindi|hindi\s+(?:mein|me|main)|translate\s+(?:to|in)\s+hindi)\b/i.test(low) ||
      /à¤¹à¤¿à¤‚à¤¦à¥€\s*(?:à¤®à¥‡à¤‚)/.test(text)) {
      return 'hi';
    }
    return null;
  }

  export function stripTranslationClauses(raw = '') {
    return String(raw || '')
      .replace(/\b(?:english|hindi|angrezi)\s+(?:mein|me|main)\s+(?:daal\s*k[ae]r?|dal\s*k[ae]r?|translate\s*k[ae]r?(?:ke)?|likh\s*k[ae]r?|bol\s*k[ae]r?|kar\s*k[ae]r?)?\s*(?:bhejo|bhej\s*do|bhej\s*de|likho|likh\s*do|bolo|bol\s*do|send\s*karo)\b/gi, ' ')
      .replace(/\b(?:in\s+(?:english|hindi|angrezi|hinglish)|(?:english|hindi|angrezi|hinglish)\s+(?:mein|me|main)|translate\s+(?:it\s+)?(?:to|in)\s+(?:english|hindi))\b/gi, ' ')
      .replace(/(?:à¤¹à¤¿à¤‚à¤¦à¥€|à¤…à¤‚à¤—à¥à¤°à¥‡à¤œà¥€|à¤‡à¤‚à¤—à¥à¤²à¤¿à¤¶)\s*(?:à¤®à¥‡à¤‚)?/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function hasExplicitVoiceKeyword(text = '') {
    const low = String(text || '').toLowerCase();
    return /\b(?:voice\s*(?:note|message|msg|memo|recording|mein|me|main)|audio\s*(?:note|message|msg|mein|me)|tts\s*voice|awaaz\s+mein|awaz\s+mein|bol\s*kar\s+bhejo|bolkar\s+bhejo)\b/.test(low)
      || /(?:à¤µà¥‰à¤‡à¤¸\s*(?:à¤®à¥ˆà¤¸à¥‡à¤œ|à¤¨à¥‹à¤Ÿ|à¤®à¥‡à¤‚)|à¤†à¤µà¤¾à¤œ\s*(?:à¤®à¥‡à¤‚|à¤®à¥ˆà¤¸à¥‡à¤œ)|à¤‘à¤¡à¤¿à¤¯à¥‹\s*(?:à¤®à¥ˆà¤¸à¥‡à¤œ|à¤¨à¥‹à¤Ÿ|à¤®à¥‡à¤‚)|à¤¬à¥‹à¤²à¤•à¤°\s+à¤­à¥‡à¤œà¥‹)/.test(text);
  }

  function cleanContact(raw = '') {
    return raw
      .trim()
      .replace(/^(?:to|for|with)\s+/i, '')
      .replace(/\s+(?:ko|à¤•à¥‹)$/i, '')
      .replace(/^[\s,.:!?]+|[\s,.:!?]+$/g, '');
  }

  function cleanMsgBody(raw = '') {
    let s = String(raw || '').trim();
    const leadPatterns = [
      /^(?:ye|yeh|ise|isse|isko|inko|unko|aisa)\s+(?:english\s+mein\s+|hindi\s+mein\s+)?(?:daal\s*k[ae]r?|dal\s*k[ae]r?|translate\s*k[ae]r?(?:ke)?|likh\s*k[ae]r?|bol\s*k[ae]r?|kar\s*k[ae]r?)?\s*(?:bolo|bol\s*do|bol\s*de|likho|likh\s*do|likh\s*de|bhejo|bhej\s*do|bhej\s*de|message\s+karo|msg\s+karo|send\s+karo)\b[,:\s]*/i,
      /^(?:english|hindi|angrezi)\s+(?:mein|me|main)\s+(?:daal\s*k[ae]r?|dal\s*k[ae]r?|translate\s*k[ae]r?(?:ke)?|likh\s*k[ae]r?|bol\s*k[ae]r?|kar\s*k[ae]r?)?\s*(?:bhejo|bhej\s*do|bhej\s*de|likho|likh\s*do|bolo|bol\s*do|send\s*karo)\b[,:\s]*/i,
      /^(?:daal\s*k[ae]r?|dal\s*k[ae]r?|translate\s*k[ae]r?(?:ke)?|likh\s*k[ae]r?|bol\s*k[ae]r?|kar\s*k[ae]r?)\s*(?:bhejo|bhej\s*do|bhej\s*de|likho|bolo|send\s*karo)\b[,:\s]*/i,
      /^(?:bolo|bol\s*do|bol\s*de|likho|likh\s*do|bhejo|bhej\s*do|message\s+karo|msg\s+karo|karo)\s+(?:ki|à¤•à¥€|à¤•à¤¿|that|saying)\b[,:\s]*/i,
      /^(?:ki|à¤•à¥€|à¤•à¤¿|that|saying)\b[,:\s]*/i,
    ];
    for (let pass = 0; pass < 5; pass++) {
      const before = s;
      for (const rx of leadPatterns) s = s.replace(rx, '').trim();
      s = stripTranslationClauses(s);
      s = s.replace(/^[\s,:-]+/, '').trim();
      if (s === before) break;
    }
    return s;
  }

  export function parseBilingualVoiceCommand(rawTranscript = '') {
    const trimmed = normalizeVoiceText(rawTranscript);
    if (!trimmed) return { type: 'UNKNOWN', raw: rawTranscript };

    const fullLower = trimmed.toLowerCase();
    if ((fullLower.includes('hey netchat') || fullLower.includes('voice assistant') || fullLower.includes('wake word')) &&
      (fullLower.includes('band') || fullLower.includes('off') || fullLower.includes('disable') || fullLower.includes('stop'))) {
      return { type: 'SETTING', action: 'WAKE_WORD_OFF' };
    }

    const hadWake = containsWakeWord(trimmed);
    const body = stripWakeWord(trimmed);
    if (!body) {
      return hadWake ? { type: 'WAKE_ONLY' } : { type: 'UNKNOWN', raw: rawTranscript };
    }

    const lower = body.toLowerCase();

    // 0. Voice Settings Control
    if (lower.includes('dark theme') || lower.includes('dark mode') || lower.includes('à¤¡à¤¾à¤°à¥à¤• à¤¥à¥€à¤®')) {
      return { type: 'SETTING', action: 'THEME_DARK' };
    }
    if (lower.includes('pastel theme') || lower.includes('light theme') || lower.includes('pastel mode')) {
      return { type: 'SETTING', action: 'THEME_PASTEL' };
    }
    if (lower.includes('lavender theme')) {
      return { type: 'SETTING', action: 'THEME_LAVENDER' };
    }
    if (lower.includes('mint theme')) {
      return { type: 'SETTING', action: 'THEME_MINT' };
    }
    if ((lower.includes('blue tick') || lower.includes('read receipt')) &&
      (lower.includes('band') || lower.includes('off') || lower.includes('disable') || lower.includes('hide'))) {
      return { type: 'SETTING', action: 'READ_RECEIPTS_OFF' };
    }
    if ((lower.includes('blue tick') || lower.includes('read receipt')) &&
      (lower.includes('on') || lower.includes('enable') || lower.includes('chalu'))) {
      return { type: 'SETTING', action: 'READ_RECEIPTS_ON' };
    }
    if ((lower.includes('hey netchat') || lower.includes('voice assistant') || lower.includes('wake word')) &&
      (lower.includes('band') || lower.includes('off') || lower.includes('disable') || lower.includes('stop'))) {
      return { type: 'SETTING', action: 'WAKE_WORD_OFF' };
    }

    // 0b. Active Call Controls
    if (['mute', 'mute karo', 'mic band karo', 'mute mic'].includes(lower)) {
      return { type: 'CALL_CONTROL', action: 'MUTE_ON' };
    }
    if (['unmute', 'unmute karo', 'mic on karo', 'unmute mic'].includes(lower)) {
      return { type: 'CALL_CONTROL', action: 'MUTE_OFF' };
    }
    if ((lower.includes('camera') || lower.includes('video')) &&
      (lower.includes('band') || lower.includes('off') || lower.includes('disable')) &&
      !lower.includes('call')) {
      return { type: 'CALL_CONTROL', action: 'CAMERA_OFF' };
    }
    if (lower.includes('camera') && (lower.includes('on') || lower.includes('chalu') || lower.includes('enable'))) {
      return { type: 'CALL_CONTROL', action: 'CAMERA_ON' };
    }
    if (['end call', 'hang up', 'disconnect', 'disconnect call', 'call cut karo', 'call cut', 'cut karo', 'call band karo', 'cut the call', 'call kaat do'].includes(lower)) {
      return { type: 'CALL_CONTROL', action: 'END_CALL' };
    }

    // 0d. Full App Navigation
    if (['back', 'back jao', 'go back', 'wapas jao'].includes(lower)) return { type: 'NAVIGATE', dest: 'GO_BACK' };
    if (['settings kholo', 'open settings', 'settings dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'SETTINGS' };
    if (['unread dikhao', 'show unread', 'unread kholo', 'unread chats'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_UNREAD' };
    if (['groups kholo', 'open groups', 'show groups', 'groups dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_GROUPS' };
    if (['favorites kholo', 'open favorites', 'show favorites', 'favorites dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_FAVORITES' };
    if (['chats kholo', 'open chats', 'all chats', 'home jao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_ALL' };
    if (['calls kholo', 'open calls', 'call history dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CALLS' };
    // 0d. Full App Navigation (Action-First before any Q&A)
    if (/^(?:go\s+back|back\s+(?:jao|ja|karo|chalo)|wapas\s+(?:jao|chalo)|peeche\s+jao|back)$/i.test(lower)) return { type: 'NAVIGATE', dest: 'GO_BACK' };
    if (/^(?:(?:open|show|go\s+to)\s+(?:app\s+)?settings?|settings?\s+(?:open\s+karo|open\s+kar|kholo|khol\s+do|khol|dikhao|pe\s+jao)|setting\s+(?:open\s+karo|kholo|khol\s+do|khol|dikhao))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'SETTINGS' };
    if (/^(?:(?:open|show|go\s+to)\s+(?:my\s+)?profile|profile\s+(?:open\s+karo|kholo|khol\s+do|khol|dikhao|screen\s+kholo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'PROFILE' };
    if (/^(?:(?:show|open)\s+unread(?:\s+chats?)?|unread\s+(?:chats?\s+)?(?:dikhao|dikha|kholo|open\s+karo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_UNREAD' };
    if (/^(?:(?:show|open)\s+groups?|groups?\s+(?:dikhao|kholo|open\s+karo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_GROUPS' };
    if (/^(?:(?:show|open)\s+favorites?|favorites?\s+(?:dikhao|kholo|open\s+karo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_FAVORITES' };
    if (/^(?:(?:open|show|go\s+to)\s+(?:all\s+chats?|chats?|home(?:\s+screen)?)|(?:all\s+)?chats?\s+(?:kholo|open\s+karo|khol)|home\s+(?:screen\s+)?(?:pe\s+jao|jao|open\s+karo|kholo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_ALL' };
    if (/^(?:(?:open|show)\s+calls?(?:\s+history)?|calls?\s+(?:tab\s+|history\s+)?(?:kholo|open\s+karo|dikhao))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CALLS' };

    const reservedNavWords = new Set(['settings', 'setting', 'profile', 'unread', 'groups', 'favorites', 'calls', 'updates', 'status', 'chats', 'home', 'home screen']);
    const chatOpenPatterns = [
      /^(.+?)\s+(?:ki|ka|ke)\s+(?:chat|screen|profile)\s+(?:kholo|kholna|khol\s+do|khol\s+dena|khol|open\s+karo|open\s+karna|open\s+kar|dikhao|dikhana|dikha|open)$/i,
      /^(.+?)\s+(?:à¤•à¥€|à¤•à¤¾)\s+(?:à¤šà¥ˆà¤Ÿ|à¤¸à¥à¤•à¥à¤°à¥€à¤¨)\s*(?:à¤–à¥‹à¤²à¥‹|à¤–à¥‹à¤²à¤¨à¤¾|à¤–à¥‹à¤²|à¤¦à¤¿à¤–à¤¾à¤“|à¤“à¤ªà¤¨\s+à¤•à¤°à¥‹|à¤“à¤ªà¤¨\s+à¤•à¤°à¤¨à¤¾)$/,
      /^(.+?)\s+(?:ko)\s+(?:open\s+karo|open\s+karna|open\s+kar|kholo|kholna|khol\s+do|open)$/i,
      /^(?:open|show)\s+(?:chat\s+(?:with\s+)?)?(.+?)(?:'s\s+chat|\s+chat|\s+screen)?$/i,
      /^(.+?)\s+(?:open\s+karo|open\s+karna|open\s+kar|kholo|kholna|khol\s+do)$/i,
    ];
    for (const re of chatOpenPatterns) {
      const m = body.match(re);
      if (m) {
        const contactQuery = cleanContact(m[1]);
        if (contactQuery) return { type: 'NAVIGATE', dest: 'OPEN_CHAT', contactQuery };
        if (contactQuery && !reservedNavWords.has(contactQuery.toLowerCase())) {
          return { type: 'NAVIGATE', dest: 'OPEN_CHAT', contactQuery };
        }
      }

      // 0c. Read Unread Messages & Contact Last Message & Reply to Latest Sender
      if (/^(?:read\s+(?:my\s+)?unread\s+messages?|unread\s+messages?\s+(?:padh\s*kar\s+sunao|padho|sunao|read)|read\s+(?:my\s+)?new\s+messages?|kitne\s+unread\s+messages?\s+(?:hai|hain|aaye\s+hain)?|how\s+many\s+unread\s+messages?|kiska\s+message\s+(?:aaya|hai)|à¤…à¤¨à¤°à¥€à¤¡\s+à¤®à¥ˆà¤¸à¥‡à¤œ\s+(?:à¤ªà¤¢à¤¼\s*à¤•à¤°\s+à¤¸à¥à¤¨à¤¾à¤“|à¤ªà¤¢à¤¼à¥‹|à¤¸à¥à¤¨à¤¾à¤“))$/i.test(lower)) {
        return { type: 'READ_UNREAD' };
      }
      const lastMsgPatterns = [
        /^(.+?)\s+(?:ka|ki|ke)\s+(?:last\s+|aakhri\s+|new\s+)?(?:message|msg)\s+(?:kya\s+hai|sunao|padho|batao|read\s+karo|read)$/i,
        /^(.+?)\s+(?:à¤•à¤¾|à¤•à¥€)\s+(?:à¤²à¤¾à¤¸à¥à¤Ÿ|à¤†à¤–à¤¿à¤°à¥€|à¤¨à¤¯à¤¾)?\s*(?:à¤®à¥ˆà¤¸à¥‡à¤œ|à¤¸à¤‚à¤¦à¥‡à¤¶)\s*(?:à¤•à¥à¤¯à¤¾\s+à¤¹à¥ˆ|à¤¸à¥à¤¨à¤¾à¤“|à¤ªà¤¢à¤¼à¥‹|à¤¬à¤¤à¤¾à¤“)$/,
        /^(?:read|sunao|tell)\s+(.+?)(?:'s|s)?\s+(?:last|latest|new)\s+(?:message|msg)$/i,
        /^read\s+(?:last\s+)?message\s+from\s+(.+)$/i,
      ];
      for (const re of lastMsgPatterns) {
        const m = body.match(re);
        if (m) {
          const contactQuery = cleanContact(m[1]);
          if (contactQuery && contactQuery.toLowerCase() !== 'unread') {
            return { type: 'READ_CONTACT_LAST', contactQuery };
          }
        }
      }
      if (/^(?:reply|jawab|à¤°à¤¿à¤ªà¥à¤²à¤¾à¤ˆ|à¤œà¤µà¤¾à¤¬)\s*(?:karo|do|kar\s+do|à¤•à¤°à¥‹|à¤¦à¥‹)?$/i.test(lower)) {
        return { type: 'PROMPT_REPLY' };
      }
      const replyMatch = body.match(/^(?:reply|jawab|à¤°à¤¿à¤ªà¥à¤²à¤¾à¤ˆ|à¤œà¤µà¤¾à¤¬)\s*(?:karo|do|bhejo|kar\s+do)?\s*(?:ki|saying|that|à¤•à¤¿)?\s+(.+)$/i);
      if (replyMatch) {
        const messageBody = cleanMsgBody(replyMatch[1]);
        if (messageBody) return { type: 'REPLY_LATEST', messageBody };
      }

      // 0d. Full App Navigation
      if (['back', 'back jao', 'go back', 'wapas jao'].includes(lower)) return { type: 'NAVIGATE', dest: 'GO_BACK' };
      if (['settings kholo', 'open settings', 'settings dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'SETTINGS' };
      if (['unread dikhao', 'show unread', 'unread kholo', 'unread chats'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_UNREAD' };
      if (['groups kholo', 'open groups', 'show groups', 'groups dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_GROUPS' };
      if (['favorites kholo', 'open favorites', 'show favorites', 'favorites dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_FAVORITES' };
      if (['chats kholo', 'open chats', 'all chats', 'home jao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CHATS_ALL' };
      if (['calls kholo', 'open calls', 'call history dikhao'].includes(lower)) return { type: 'NAVIGATE', dest: 'CALLS' };
      // 0d. Full App Navigation (Action-First before any Q&A)
      if (/^(?:go\s+back|back\s+(?:jao|ja|karo|chalo)|wapas\s+(?:jao|chalo)|peeche\s+jao|back)$/i.test(lower)) return { type: 'NAVIGATE', dest: 'GO_BACK' };
      if (/^(?:(?:open|show|go\s+to)\s+(?:app\s+)?settings?|settings?\s+(?:open\s+karo|open\s+kar|kholo|khol\s+do|khol|dikhao|pe\s+jao)|setting\s+(?:open\s+karo|kholo|khol\s+do|khol|dikhao))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'SETTINGS' };
      if (/^(?:(?:open|show|go\s+to)\s+(?:my\s+)?profile|profile\s+(?:open\s+karo|kholo|khol\s+do|khol|dikhao|screen\s+kholo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'PROFILE' };
      if (/^(?:(?:show|open)\s+unread(?:\s+chats?)?|unread\s+(?:chats?\s+)?(?:dikhao|dikha|kholo|open\s+karo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_UNREAD' };
      if (/^(?:(?:show|open)\s+groups?|groups?\s+(?:dikhao|kholo|open\s+karo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_GROUPS' };
      if (/^(?:(?:show|open)\s+favorites?|favorites?\s+(?:dikhao|kholo|open\s+karo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_FAVORITES' };
      if (/^(?:(?:open|show|go\s+to)\s+(?:all\s+chats?|chats?|home(?:\s+screen)?)|(?:all\s+)?chats?\s+(?:kholo|open\s+karo|khol)|home\s+(?:screen\s+)?(?:pe\s+jao|jao|open\s+karo|kholo))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CHATS_ALL' };
      if (/^(?:(?:open|show)\s+calls?(?:\s+history)?|calls?\s+(?:tab\s+|history\s+)?(?:kholo|open\s+karo|dikhao))$/i.test(lower)) return { type: 'NAVIGATE', dest: 'CALLS' };

      const reservedNavWords = new Set(['settings', 'setting', 'profile', 'unread', 'groups', 'favorites', 'calls', 'updates', 'status', 'chats', 'home', 'home screen']);
      const chatOpenPatterns = [
        /^(.+?)\s+(?:ki|ka|ke)\s+chat\s+(?:kholo|khol\s+do|open\s+karo|dikhao|open)$/i,
        /^(.+?)\s+(?:à¤•à¥€|à¤•à¤¾)\s+à¤šà¥ˆà¤Ÿ\s+(?:à¤–à¥‹à¤²à¥‹|à¤¦à¤¿à¤–à¤¾à¤“)$/,
        /^(?:open|show)\s+(.+?)(?:'s)?\s+chat$/i,
        /^open\s+chat\s+(?:with\s+)?(.+)$/i,
        /^(.+?)\s+(?:open\s+karo|kholo|khol\s+do)$/i,
        /^(.+?)\s+(?:ki|ka|ke)\s+(?:chat|screen|profile)\s+(?:kholo|khol\s+do|khol|open\s+karo|open\s+kar|dikhao|dikha|open)$/i,
        /^(.+?)\s+(?:à¤•à¥€|à¤•à¤¾)\s+(?:à¤šà¥ˆà¤Ÿ|à¤¸à¥à¤•à¥à¤°à¥€à¤¨)\s*(?:à¤–à¥‹à¤²à¥‹|à¤–à¥‹à¤²|à¤¦à¤¿à¤–à¤¾à¤“|à¤“à¤ªà¤¨\s+à¤•à¤°à¥‹)$/,
        /^(.+?)\s+(?:ko)\s+(?:open\s+karo|open\s+kar|kholo|khol\s+do|open)$/i,
        /^(?:open|show)\s+(?:chat\s+(?:with\s+)?)?(.+?)(?:'s\s+chat|\s+chat|\s+screen)?$/i,
        /^(.+?)\s+(?:open\s+karo|open\s+kar|kholo|khol\s+do)$/i,
      ];
      for (const re of chatOpenPatterns) {
        const m = body.match(re);
        if (m) {
          const contactQuery = cleanContact(m[1]);
          if (contactQuery) return { type: 'NAVIGATE', dest: 'OPEN_CHAT', contactQuery };
          if (contactQuery && !reservedNavWords.has(contactQuery.toLowerCase())) {
            return { type: 'NAVIGATE', dest: 'OPEN_CHAT', contactQuery };
          }
        }
      }

      // 2. Video Call
      const videoPatterns = [
        /^(.+?)\s+(?:ko|ka|par|pe)\s+video\s+call\s*(?:karo|karna|krna|kar|lagao|lagana|laga\s+do|laga\s+dena|laga\s+de|laga|milao|milana|mila\s+do|start\s+karo|kar\s+do|kar\s+dena)?$/i,
        /^(.+?)\s+(?:à¤•à¥‹|à¤•à¤¾|à¤ªà¤°)\s+(?:à¤µà¥€à¤¡à¤¿à¤¯à¥‹|à¤µà¤¿à¤¡à¤¿à¤“)\s*(?:à¤•à¥‰à¤²|à¤«à¥‹à¤¨)\s*(?:à¤²à¤—à¤¾à¤“|à¤²à¤—à¤¾à¤¨à¤¾|à¤²à¤—à¤¾|à¤•à¤°à¥‹|à¤•à¤°à¤¨à¤¾|à¤•à¤°|à¤®à¤¿à¤²à¤¾à¤“)?$/,
        /^(?:start\s+|make\s+|place\s+|do\s+)?(?:a\s+)?video\s+call\s+(?:to|with|on\s+netchat\s+(?:to|with)|par)?\s*(.+?)(?:\s+on\s+netchat)?$/i,
        /^video\s+call\s+(.+)$/i,
      ];
      for (const re of videoPatterns) {
        const m = body.match(re);
        if (m) {
          const contactQuery = cleanContact(m[1]);
          if (contactQuery) return { type: 'START_CALL', contactQuery, isVideo: true };
        }

        // 3. Audio Call
        const audioPatterns = [
          /^(.+?)\s+(?:ko|ka|par|pe)\s+(?:voice\s+|audio\s+)?(?:call|phone|ring)\s*(?:lagao|lagana|laga\s+do|laga\s+dena|laga\s+de|laga|karo|karna|krna|kar|milao|milana|mila\s+do|kar\s+do|kar\s+dena)?$/i,
          /^(.+?)\s+(?:à¤•à¥‹|à¤•à¤¾|à¤ªà¤°)\s+(?:à¤µà¥‰à¤‡à¤¸\s+|à¤‘à¤¡à¤¿à¤¯à¥‹\s+)?(?:à¤•à¥‰à¤²|à¤«à¥‹à¤¨)\s*(?:à¤²à¤—à¤¾à¤“|à¤²à¤—à¤¾à¤¨à¤¾|à¤²à¤—à¤¾|à¤•à¤°à¥‹|à¤•à¤°à¤¨à¤¾|à¤•à¤°|à¤®à¤¿à¤²à¤¾à¤“)?$/,
          /^(?:start\s+|make\s+|place\s+)?(?:a\s+|an\s+)?(?:voice|audio)\s+call\s+(?:to|with)\s+(.+?)(?:\s+on\s+netchat)?$/i,
          /^(?:call|phone|ring)\s+(.+?)(?:\s+on\s+netchat)?$/i,
        ];
        for (const re of audioPatterns) {
          const m = body.match(re);
          if (m) {
            const contactQuery = cleanContact(m[1]);
            if (contactQuery) return { type: 'START_CALL', contactQuery, isVideo: false };
          }

export class WebVoiceAssistantController {
  constructor(callbacks) {
    this.cb = callbacks; // { getSettings, getConversations, onSendText, onSendVoiceNote, onStartCall, onAcceptCall, onRejectCall, onUiChange }
    this.SpeechRecognitionCtor = typeof window !== 'undefined'
      ? (window.SpeechRecognition || window.webkitSpeechRecognition)
      : null;
    this.recognition = null;
    this.mode = 'IDLE'; // IDLE | WAKE | COMMAND | DISAMBIG | AWAITING_BODY | VOICE_NOTE | EXECUTING | INCOMING_CALL | ACTIVE_CALL
    this.pendingDisambigCmd = null;
    this.pendingCandidates = [];
    this.pendingMsgTarget = null;
    this.pendingReplyFollowUp = false;
    this.isVisible = false;
    this.transcript = '';
    this.actionTitle = '';
    this.actionSubtitle = '';
    this.wakeRestartTimer = null;
    this.hideTimer = null;
    this.followUpTimer = null;
    this.recStopFn = null;
    this.isIncomingMode = false;
    this.isActiveCallMode = false;
    this.isFollowUpListening = false;
    this.currentCallState = 'NONE';
    this.conversationHistory = [];
    this.memoryAction = null;
    this.draftPreview = null;
    this.clarificationContext = null;
  }

            emit() {
              this.cb.onUiChange?.({
                mode: this.mode,
                isVisible: this.isVisible,
                transcript: this.transcript,
                actionTitle: this.actionTitle,
                actionSubtitle: this.actionSubtitle,
                candidates: this.pendingCandidates,
                memoryAction: this.memoryAction,
                draftPreview: this.draftPreview,
              });
            }

            const textEntries = [
              // Order A: "<Contact> ko [ye] [Hindi mein] [daal ke] message/bolo/bhejo karo [ki] <body...>"
              { re: /^(.+?)\s+(?:ko|to)\s+(?:(?:ye|yeh)\s+)?(?:(?:in\s+)?(?:english|hindi|angrezi|hinglish)\s+(?:mein|me|main)\s+)?(?:(?:daal|dal|translate|likh|bol|kar)\s+k[ae]r?(?:ke)?\s+)?(?:message|msg|text|whatsapp|netchat|likho|likh\s+do|likh\s+de|likh|batao|bata\s+do|bata\s+de|bta\s+de|bta\s+do|bhejo|bhej\s*do|bhej\s*de|bolo|bol\s*do|bol\s*de|bol)\s*(?:karo|kar|bhejo|bhej|do|de|kar\s+do|kar\s+de|send\s+karo)?\s*(?:(?:in\s+)?(?:english|hindi|angrezi|hinglish)\s+(?:mein|me|main)\s*)?(?:ki|that|saying|boldo|:)?\s+(.+)$/i, swap: false },
              { re: /^(.+?)\s+(?:à¤•à¥‹)\s+(?:à¤¯à¤¹\s+|à¤¯à¥‡\s+)?(?:(?:à¤¹à¤¿à¤‚à¤¦à¥€|à¤…à¤‚à¤—à¥à¤°à¥‡à¤œà¥€|à¤‡à¤‚à¤—à¥à¤²à¤¿à¤¶)\s*(?:à¤®à¥‡à¤‚)\s*)?(?:à¤®à¥ˆà¤¸à¥‡à¤œ|à¤®à¥‡à¤¸à¥‡à¤œ|à¤¸à¤‚à¤¦à¥‡à¤¶|à¤Ÿà¥‡à¤•à¥à¤¸à¥à¤Ÿ|à¤²à¤¿à¤–à¥‹|à¤²à¤¿à¤–\s+à¤¦à¥‹|à¤²à¤¿à¤–\s+à¤¦à¥‡|à¤¬à¤¤à¤¾à¤“|à¤­à¥‡à¤œà¥‹|à¤¬à¥‹à¤²à¥‹|à¤¬à¥‹à¤²\s+à¤¦à¥‹|à¤¬à¥‹à¤²\s+à¤¦à¥‡)\s*(?:à¤•à¤°à¥‹|à¤•à¤°|à¤­à¥‡à¤œà¥‹|à¤¦à¥‹|à¤¦à¥‡)?\s*(?:à¤•à¤¿|à¤•à¥€|:)?\s+(.+)$/, swap: false },
              // Order B (Hindi SOV): "<Contact> ko <body...> message karo [Hindi mein]"
              { re: /^(.+?)\s+(?:ko|to)\s+(.+?)\s+(?:ka\s+|ki\s+|ek\s+)?(?:message|msg|text|whatsapp|netchat)\s*(?:karo|kar\s+do|kar\s+de|bhejo|bhej\s+do|bhej\s+de|likho|likh\s+do|send\s+karo|send)(?:\s+(?:(?:in\s+)?(?:english|hindi|angrezi|hinglish)(?:\s+(?:mein|me|main))?))?$/i, swap: false },
              { re: /^(.+?)\s+(?:à¤•à¥‹)\s+(.+?)\s+(?:à¤•à¤¾\s+|à¤•à¥€\s+|à¤à¤•\s+)?(?:à¤®à¥ˆà¤¸à¥‡à¤œ|à¤®à¥‡à¤¸à¥‡à¤œ|à¤¸à¤‚à¤¦à¥‡à¤¶|à¤Ÿà¥‡à¤•à¥à¤¸à¥à¤Ÿ)\s*(?:à¤•à¤°à¥‹|à¤•à¤°\s+à¤¦à¥‹|à¤­à¥‡à¤œà¥‹|à¤­à¥‡à¤œ\s+à¤¦à¥‹|à¤²à¤¿à¤–à¥‹)(?:\s+(?:à¤¹à¤¿à¤‚à¤¦à¥€|à¤…à¤‚à¤—à¥à¤°à¥‡à¤œà¥€|à¤‡à¤‚à¤—à¥à¤²à¤¿à¤¶)\s*(?:à¤®à¥‡à¤‚)?)?$/, swap: false },
              // English patterns
              { re: /^(?:send\s+(?:a\s+)?(?:text\s+)?(?:message|msg|text)\s+to|message|text|msg|tell|write\s+to)\s+(.+?)\s+(?:saying|that|ki|likho|:)\s+(.+)$/i, swap: false },
              { re: /^(?:send|text|message|msg)\s+(.+?)\s+to\s+(.+?)(?:\s+(?:in\s+(?:english|hindi|angrezi|hinglish)|(?:english|hindi|angrezi|hinglish)\s+(?:mein|me|main)))?$/i, swap: true },
              { re: /^(?:send\s+(?:a\s+)?(?:message|msg|text)\s+to|message|text)\s+([^\s]+)\s+(.+)$/i, swap: false },
            ];
            for(const { re, swap } of textEntries) {
              const m = body.match(re);
              if (m) {
                const contactQuery = cleanContact(stripTranslationClauses(swap ? m[2] : m[1]));
                const messageBody = cleanMsgBody(stripTranslationClauses(swap ? m[1] : m[2]));
                if (contactQuery && messageBody) return { type: 'SEND_TEXT', contactQuery, messageBody };
              }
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
    if (!settings.voiceWakeWordEnabled || !this.SpeechRecognitionCtor || this.mode !== 'IDLE' || this.isIncomingMode || this.isActiveCallMode) {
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
    this.memoryAction = null;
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
      try { this.recStopFn(false); } catch { }
      this.recStopFn = null;
    }
    this.stopRecognition();
    try { window.speechSynthesis?.cancel(); } catch { }
    this.mode = 'IDLE';
    this.isVisible = false;
    this.pendingDisambigCmd = null;
    this.pendingCandidates = [];
    this.memoryAction = null;
    this.draftPreview = null;
    this.clarificationContext = null;
    this.emit();
    setTimeout(() => this.refreshPassiveWake(), 600);
  }

  async confirmDraftSend(editedText = null) {
    const dp = this.draftPreview;
    if (!dp) return;
    const textToSend = String(editedText != null ? editedText : dp.draftText || '').trim();
    if (!textToSend) return;
    let target = dp.target;
    if (!target) {
      const convs = this.cb.getConversations?.() || [];
      target = this.resolveWebContactFromAi({ targetContactName: dp.contactName }, convs, this.cb.getOpenChat?.() || null);
    }
    if (!target) {
      this.actionTitle = 'Select a Recipient';
      this.actionSubtitle = 'Open target chat to send this draft';
      this.emit();
      return;
    }
    this.draftPreview = null;
    this.conversationHistory = [];
    this.mode = 'EXECUTING';
    this.actionTitle = `Sending to ${target.name || dp.contactName}`;
    this.actionSubtitle = 'Message delivered';
    this.emit();
    try {
      await this.cb.onSendText?.(target, textToSend);
      const reply = `${target.name || dp.contactName} ko application bhej di hai.`;
      this.speak(reply);
    } catch {
      this.actionTitle = 'Send Failed';
      this.actionSubtitle = 'Please try again';
      this.emit();
    }
    this.mode = 'IDLE';
    this.scheduleHide(2200);
  }

  async confirmDraftSendAsPdf(editedText = null) {
    const dp = this.draftPreview;
    if (!dp) return;
    const textToSend = String(editedText != null ? editedText : dp.draftText || '').trim();
    if (!textToSend) return;
    let target = dp.target;
    if (!target) {
      const convs = this.cb.getConversations?.() || [];
      target = this.resolveWebContactFromAi({ targetContactName: dp.contactName }, convs, this.cb.getOpenChat?.() || null);
    }
    if (!target) {
      this.actionTitle = 'Select a Recipient';
      this.actionSubtitle = 'Open target chat to send this PDF';
      this.emit();
      return;
    }
    this.draftPreview = null;
    this.conversationHistory = [];
    this.mode = 'EXECUTING';
    this.actionTitle = 'Creating A4 PDF...';
    this.actionSubtitle = `Formatting for ${target.name || dp.contactName}`;
    this.emit();
    try {
      await this.cb.onSendPdfDraft?.(target, textToSend, dp.title || 'Formal Application', dp.pdfFileName || 'Application_Letter.pdf');
      this.actionTitle = `PDF Sent to ${target.name || dp.contactName}`;
      this.actionSubtitle = 'Saved to Permanent Vault';
      this.emit();
      this.speak(`${target.name || dp.contactName} ko application PDF bhej di hai aur Vault mein save kar di hai.`);
    } catch {
      this.actionTitle = 'PDF Send Failed';
      this.actionSubtitle = 'Please try Send as Text or retry';
      this.emit();
    }
    this.mode = 'IDLE';
    this.scheduleHide(2600);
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
      ? `${cleanCaller} à¤•à¤¾ à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ ${isVideo ? 'à¤µà¥€à¤¡à¤¿à¤¯à¥‹ ' : ''}à¤•à¥‰à¤² à¤† à¤°à¤¹à¤¾ à¤¹à¥ˆà¥¤ à¤•à¥‰à¤² à¤‰à¤ à¤¾à¤“ à¤¯à¤¾ à¤•à¤¾à¤Ÿ à¤¦à¥‹ à¤¬à¥‹à¤²à¥‡à¤‚à¥¤`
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
    try { window.speechSynthesis?.cancel(); } catch { }
    if (this.mode === 'INCOMING_CALL') {
      this.mode = 'IDLE';
      this.isVisible = false;
      this.emit();
    }
    setTimeout(() => this.refreshPassiveWake(), 600);
  }

  onActiveCallState(callState) {
    const normalized = String(callState || 'NONE').toUpperCase();
    this.currentCallState = normalized;
    const isActive = ['OUTGOING_RINGING', 'CONNECTING', 'CONNECTED'].includes(normalized);
    if (!isActive) {
      this.onActiveCallEnded();
      return;
    }
    const settings = this.cb.getSettings?.() || {};
    const voiceEnabled = settings.voiceCallAnswerEnabled !== false || Boolean(settings.voiceWakeWordEnabled);
    if (!voiceEnabled || !this.SpeechRecognitionCtor || this.isActiveCallMode) return;

    this.isIncomingMode = false;
    this.isActiveCallMode = true;
    clearTimeout(this.wakeRestartTimer);
    clearTimeout(this.followUpTimer);
    if (['IDLE', 'WAKE'].includes(this.mode)) {
      this.stopRecognition();
      setTimeout(() => {
        if (this.isActiveCallMode && ['IDLE', 'WAKE', 'ACTIVE_CALL'].includes(this.mode)) {
          this.startRecognition('ACTIVE_CALL');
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

        function phoneticFold(input = '') {
          return String(input)
            .toLowerCase()
            .replace(/ph/g, 'f')
            .replace(/bh/g, 'b')
            .replace(/dh/g, 'd')
            .replace(/th/g, 't')
            .replace(/kh/g, 'k')
            .replace(/gh/g, 'g')
            .replace(/sh/g, 's')
            .replace(/ee/g, 'i')
            .replace(/oo/g, 'u')
            .replace(/aa/g, 'a')
            .replace(/v/g, 'w')
            .replace(/y/g, 'i')
            .replace(/([a-z])\1+/g, '$1')
            .trim();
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
            this.memoryAction = null;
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
              try { this.recStopFn(false); } catch { }
              this.recStopFn = null;
            }
            this.stopRecognition();
            try { window.speechSynthesis?.cancel(); } catch { }
            this.mode = 'IDLE';
            this.isVisible = false;
            this.pendingDisambigCmd = null;
            this.pendingCandidates = [];
            this.memoryAction = null;
            this.draftPreview = null;
            this.emit();
            setTimeout(() => this.refreshPassiveWake(), 600);
          }

  async confirmDraftSend(editedText = null) {
            const dp = this.draftPreview;
            if (!dp) return;
            const textToSend = String(editedText != null ? editedText : dp.draftText || '').trim();
            if (!textToSend) return;
            let target = dp.target;
            if (!target) {
              const convs = this.cb.getConversations?.() || [];
              target = this.resolveWebContactFromAi({ targetContactName: dp.contactName }, convs, this.cb.getOpenChat?.() || null);
            }
            if (!target) {
              this.actionTitle = 'Select a Recipient';
              this.actionSubtitle = 'Open target chat to send this draft';
              this.emit();
              return;
            }
            this.draftPreview = null;
            this.conversationHistory = [];
            this.mode = 'EXECUTING';
            this.actionTitle = `Sending to ${target.name || dp.contactName}`;
            this.actionSubtitle = 'Message delivered';
            this.emit();
            try {
              await this.cb.onSendText?.(target, textToSend);
              const reply = `${target.name || dp.contactName} ko application bhej di hai.`;
              this.speak(reply);
            } catch {
              this.actionTitle = 'Send Failed';
              this.actionSubtitle = 'Please try again';
              this.emit();
            }
            this.mode = 'IDLE';
            this.scheduleHide(2200);
          }

  async confirmDraftSendAsPdf(editedText = null) {
            const dp = this.draftPreview;
            if (!dp) return;
            const textToSend = String(editedText != null ? editedText : dp.draftText || '').trim();
            if (!textToSend) return;
            let target = dp.target;
            if (!target) {
              const convs = this.cb.getConversations?.() || [];
              target = this.resolveWebContactFromAi({ targetContactName: dp.contactName }, convs, this.cb.getOpenChat?.() || null);
            }
            if (!target) {
              this.actionTitle = 'Select a Recipient';
              this.actionSubtitle = 'Open target chat to send this PDF';
              this.emit();
              return;
            }
            this.draftPreview = null;
            this.conversationHistory = [];
            this.mode = 'EXECUTING';
            this.actionTitle = 'Creating A4 PDF...';
            this.actionSubtitle = `Formatting for ${target.name || dp.contactName}`;
            this.emit();
            try {
              await this.cb.onSendPdfDraft?.(target, textToSend, dp.title || 'Formal Application', dp.pdfFileName || 'Application_Letter.pdf');
              this.actionTitle = `PDF Sent to ${target.name || dp.contactName}`;
              this.actionSubtitle = 'Saved to Permanent Vault';
              this.emit();
              this.speak(`${target.name || dp.contactName} ko application PDF bhej di hai aur Vault mein save kar di hai.`);
            } catch {
              this.actionTitle = 'PDF Send Failed';
              this.actionSubtitle = 'Please try Send as Text or retry';
              this.emit();
            }
            this.mode = 'IDLE';
            this.scheduleHide(2600);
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
              ? `${cleanCaller} à¤•à¤¾ à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ ${isVideo ? 'à¤µà¥€à¤¡à¤¿à¤¯à¥‹ ' : ''}à¤•à¥‰à¤² à¤† à¤°à¤¹à¤¾ à¤¹à¥ˆà¥¤ à¤•à¥‰à¤² à¤‰à¤ à¤¾à¤“ à¤¯à¤¾ à¤•à¤¾à¤Ÿ à¤¦à¥‹ à¤¬à¥‹à¤²à¥‡à¤‚à¥¤`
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

        // 3. Optional safety guard ONLY for translate-before-send commands
        const targetLang = extractTranslationLanguage(primaryTranscript);
        const needsTranslation = Boolean(targetLang);
        const isFormalAppOrClarifyFollowUp =
          Boolean(this.clarificationContext) ||
          this.conversationHistory.length > 0 ||
          /\b(?:application|leave\s*(?:letter|application)?|chhutti|prarthna\s*patra|formal\s+letter|apology\s+letter|resignation)\b/i.test(primaryTranscript);
        let aiHints = null;
        if (needsTranslation && !isFormalAppOrClarifyFollowUp && (bestCmd.type === 'SEND_TEXT' || bestCmd.type === 'SEND_TTS_VOICE')) {
          const matched = matchWebContact(bestCmd.contactQuery, convs);
          if (matched.ambiguous && matched.ambiguous.length > 1) {
            this.executeParsedWebCommand(bestRaw, bestCmd, convs);
            return;
          }

          onActiveCallState(callState) {
            const normalized = String(callState || 'NONE').toUpperCase();
            this.currentCallState = normalized;
            const isActive = ['OUTGOING_RINGING', 'CONNECTING', 'CONNECTED'].includes(normalized);
            if (!isActive) {
              this.onActiveCallEnded();
              return;
            }
            const settings = this.cb.getSettings?.() || {};
            const voiceEnabled = settings.voiceCallAnswerEnabled !== false || Boolean(settings.voiceWakeWordEnabled);
            if (!voiceEnabled || !this.SpeechRecognitionCtor || this.isActiveCallMode) return;

            this.isIncomingMode = false;
            this.isActiveCallMode = true;
            clearTimeout(this.wakeRestartTimer);
            clearTimeout(this.followUpTimer);
            if (['IDLE', 'WAKE'].includes(this.mode)) {
              this.stopRecognition();
              setTimeout(() => {
                if (this.isActiveCallMode && ['IDLE', 'WAKE', 'ACTIVE_CALL'].includes(this.mode)) {
                  this.startRecognition('ACTIVE_CALL');
                }

  async queryVoiceAgentApi(transcript, convs, aiHints = null) {
              try {
                const token = await this.cb.getIdToken?.();
                if (!token || !transcript) return null;
                const settings = this.cb.getSettings?.() || {};
                const preferredLanguage = (settings.voiceAssistantLanguage || '').includes('hi-IN')
                  ? 'hi'
                  : (settings.voiceAssistantLanguage || '').includes('en-IN')
                    ? 'en'
                    : 'auto';
                const contacts = convs.slice(0, 80).map((c) => ({
                  uid: c.peerUid || c.chatId || '',
                  name: c.name || c.email || 'Contact',
                }));
                const currentOpenChat = this.cb.getOpenChat?.() || null;
                const recentMessages = this.cb.getRecentMessages?.() || convs
                  .slice(0, 6)
                  .map((c) => ({
                    sender: c.name || 'Contact',
                    text: `${c.unreadCount > 0 ? `(${c.unreadCount} unread) ` : ''}${(c.lastMessageText || '').slice(0, 80)}`,
                  }));

                const memorySnippets = !aiHints && transcript.length > 6
                  ? (this.cb.getMemorySnippets?.(transcript) || []).slice(0, 40)
                  : [];

                const senderProfile = this.cb.getSenderProfile?.() || null;

                const payloadObj = {
                  transcript,
                  contacts,
                  currentOpenChat,
                  activeCallState: this.currentCallState || 'NONE',
                  recentMessages,
                  memorySnippets,
                  conversationHistory: this.conversationHistory.slice(-6),
                  senderProfile,
                  clarificationContext: this.clarificationContext || null,
                  preferredLanguage,
                };
                if (aiHints) {
                  if (aiHints.forceIntent) payloadObj.forceIntent = aiHints.forceIntent;
                  if (aiHints.forceTargetContactName) payloadObj.forceTargetContactName = aiHints.forceTargetContactName;
                  if (aiHints.rawMessage) payloadObj.rawMessage = aiHints.rawMessage;
                  if (aiHints.targetLanguage) payloadObj.targetLanguage = aiHints.targetLanguage;
                }

  async confirmDraftSend(editedText = null) {
                  const dp = this.draftPreview;
                  if (!dp) return;
                  const textToSend = String(editedText != null ? editedText : dp.draftText || '').trim();
                  if (!textToSend) return;
                  let target = dp.target;
                  if (!target) {
                    const convs = this.cb.getConversations?.() || [];
                    target = this.resolveWebContactFromAi({ targetContactName: dp.contactName }, convs, this.cb.getOpenChat?.() || null);
                  }
                  if (!target) {
                    this.actionTitle = 'Select a Recipient';
                    this.actionSubtitle = 'Open target chat to send this draft';
                    this.emit();
                    return;
                  }
                  this.draftPreview = null;
                  this.conversationHistory = [];
                  this.mode = 'EXECUTING';
                  this.actionTitle = `Sending to ${target.name || dp.contactName}`;
                  this.actionSubtitle = 'Message delivered';
                  this.emit();
                  try {
                    await this.cb.onSendText?.(target, textToSend);
                    const reply = `${target.name || dp.contactName} ko application bhej di hai.`;
                    this.speak(reply);
                  } catch {
                    this.actionTitle = 'Send Failed';
                    this.actionSubtitle = 'Please try again';
                    this.emit();
                  }
                  this.mode = 'IDLE';
                  this.scheduleHide(2200);
                }

                if (!rawScored.length) return { bestMatch: null, ambiguous: [] };
                const hasNamed = rawScored.some((s) => !s.isEmailOnly && s.score >= 68);
                const scored = hasNamed ? rawScored.filter((s) => !s.isEmailOnly) : rawScored;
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
      return { bestMatch: top.conv, ambiguous: [] };
            }

            function synthesizeWebVoiceNoteWav(durationSec = 2) {
              const sampleRate = 16000;
              const numSamples = Math.max(sampleRate, Math.floor(sampleRate * durationSec));
              const buffer = new ArrayBuffer(44 + numSamples * 2);
              const view = new DataView(buffer);
              const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
              writeStr(0, 'RIFF');
              view.setUint32(4, 36 + numSamples * 2, true);
              writeStr(8, 'WAVE');
              writeStr(12, 'fmt ');
              view.setUint32(16, 16, true);
              view.setUint16(20, 1, true);
              view.setUint16(22, 1, true);
              view.setUint32(24, sampleRate, true);
              view.setUint32(28, sampleRate * 2, true);
              view.setUint16(32, 2, true);
              view.setUint16(34, 16, true);
              writeStr(36, 'data');
              view.setUint32(40, numSamples * 2, true);
              // Subtle pastel chime envelope followed by soft voice-note audio bed
              for (let i = 0; i < numSamples; i++) {
                const t = i / sampleRate;
                const chimeEnv = t < 0.32 ? Math.sin(Math.PI * (t / 0.32)) * 0.14 : 0.015 * Math.sin(Math.PI * Math.min(1, t / durationSec));
                const sample = Math.sin(2 * Math.PI * 523.25 * t) * chimeEnv;
                view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.floor(sample * 32767))), true);
              }
              return new Blob([buffer], { type: 'audio/wav' });
            }

            export class WebVoiceAssistantController {
              constructor(callbacks) {
                this.cb = callbacks; // { getSettings, getConversations, onSendText, onSendVoiceNote, onStartCall, onAcceptCall, onRejectCall, onUiChange }
                this.SpeechRecognitionCtor = typeof window !== 'undefined'
                  ? (window.SpeechRecognition || window.webkitSpeechRecognition)
                  : null;
                this.recognition = null;
                this.mode = 'IDLE'; // IDLE | WAKE | COMMAND | DISAMBIG | AWAITING_BODY | VOICE_NOTE | EXECUTING | INCOMING_CALL | ACTIVE_CALL
                this.pendingDisambigCmd = null;
                this.pendingCandidates = [];
                this.pendingMsgTarget = null;
                this.pendingReplyFollowUp = false;
                this.isVisible = false;
                this.transcript = '';
                this.actionTitle = '';
                this.actionSubtitle = '';
                this.wakeRestartTimer = null;
                this.hideTimer = null;
                this.followUpTimer = null;
                this.recStopFn = null;
                this.isIncomingMode = false;
                this.isActiveCallMode = false;
                this.isFollowUpListening = false;
                this.currentCallState = 'NONE';
                this.conversationHistory = [];
                this.memoryAction = null;
              }

              emit() {
                this.cb.onUiChange?.({
                  mode: this.mode,
                  isVisible: this.isVisible,
                  transcript: this.transcript,
                  actionTitle: this.actionTitle,
                  actionSubtitle: this.actionSubtitle,
                  candidates: this.pendingCandidates,
                  memoryAction: this.memoryAction,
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
                if (!settings.voiceWakeWordEnabled || !this.SpeechRecognitionCtor || this.mode !== 'IDLE' || this.isIncomingMode || this.isActiveCallMode) {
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
                this.memoryAction = null;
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
                  try { this.recStopFn(false); } catch { }
                  this.recStopFn = null;
                }
                this.stopRecognition();
                try { window.speechSynthesis?.cancel(); } catch { }
                this.mode = 'IDLE';
                this.isVisible = false;
                this.pendingDisambigCmd = null;
                this.pendingCandidates = [];
                this.memoryAction = null;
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
                  ? `${cleanCaller} à¤•à¤¾ à¤¨à¥‡à¤Ÿà¤šà¥ˆà¤Ÿ ${isVideo ? 'à¤µà¥€à¤¡à¤¿à¤¯à¥‹ ' : ''}à¤•à¥‰à¤² à¤† à¤°à¤¹à¤¾ à¤¹à¥ˆà¥¤ à¤•à¥‰à¤² à¤‰à¤ à¤¾à¤“ à¤¯à¤¾ à¤•à¤¾à¤Ÿ à¤¦à¥‹ à¤¬à¥‹à¤²à¥‡à¤‚à¥¤`
                  : `Incoming Netchat ${isVideo ? 'video call' : 'call'} from ${cleanCaller}. Say pick up or cut karo.`;

              if (intent === 'NEEDS_CLARIFICATION') {
                const question = result.clarifyingQuestion || result.spokenReply || 'Thodi aur detail bataiye â€” reason aur date kya likhni hai?';
                this.draftPreview = null;
                this.clarificationContext = result.clarificationContext || {
                  pendingIntent: 'GENERATE_APPLICATION',
                  targetContactName: result.targetContactName || this.clarificationContext?.targetContactName || null,
                  targetUid: result.targetUid || this.clarificationContext?.targetUid || null,
                  originalPrompt: this.clarificationContext?.originalPrompt || rawTranscript,
                  collectedDetails: [this.clarificationContext?.collectedDetails, rawTranscript].filter(Boolean).join(' '),
                  lastQuestion: question,
                };
                this.conversationHistory.push({ role: 'user', content: String(rawTranscript).slice(0, 320) });
                this.conversationHistory.push({ role: 'assistant', content: String(question).slice(0, 320) });
                if (this.conversationHistory.length > 6) {
                  this.conversationHistory = this.conversationHistory.slice(-6);
                }
                this.mode = 'EXECUTING';
                this.actionTitle = 'Clarifying Details...';
                this.actionSubtitle = question;
                this.emit();
                this.speak(question, () => this.startFollowUpWindow(10000));
                return;
              }

              if (intent === 'GENERATE_APPLICATION' || intent === 'DRAFT_APPLICATION_PREVIEW') {
                const target = this.resolveWebContactFromAi(result, convs, openConv);
                const draftText = String(result.messageBody || '').trim();
                if (!draftText) {
                  this.executeAiWebResult({ ...result, intent: 'NEEDS_CLARIFICATION', clarifyingQuestion: 'Application ka exact content aur reason bataiye?' }, rawTranscript, convs);
                  return;
                }
                this.clarificationContext = null;
                const recipientLabel = target?.name || result.targetContactName || openConv?.name || 'Contact';
                this.draftPreview = {
                  target,
                  contactName: recipientLabel,
                  draftText,
                  title: result.draftTitle || 'Formal Application Preview',
                  asPdf: Boolean(result.sendAsPdfRequested),
                  pdfFileName: result.pdfFileName || 'Leave_Application.pdf',
                };
                this.mode = 'DRAFT_PREVIEW';
                this.isVisible = true;
                this.actionTitle = this.draftPreview.title;
                this.actionSubtitle = `To: ${recipientLabel} â€¢ Review, edit & send as Text or PDF`;
                this.emit();
                this.speak(result.spokenReply || `${recipientLabel} ke liye application draft taiyar hai. Check karke edit karein, Send as Text ya Send as PDF par click karein.`);
                clearTimeout(this.hideTimer);
                return;
              }

              onIncomingCallEnded() {
                if (!this.isIncomingMode) return;
                this.isIncomingMode = false;
                this.stopRecognition();
                try { window.speechSynthesis?.cancel(); } catch { }
                if (this.mode === 'INCOMING_CALL') {
                  this.mode = 'IDLE';
                  this.isVisible = false;
                  this.emit();
                }
                setTimeout(() => this.refreshPassiveWake(), 600);
              }

              onActiveCallState(callState) {
                const normalized = String(callState || 'NONE').toUpperCase();
                this.currentCallState = normalized;
                const isActive = ['OUTGOING_RINGING', 'CONNECTING', 'CONNECTED'].includes(normalized);
                if (!isActive) {
                  this.onActiveCallEnded();
                  return;
                }
                const settings = this.cb.getSettings?.() || {};
                const voiceEnabled = settings.voiceCallAnswerEnabled !== false || Boolean(settings.voiceWakeWordEnabled);
                if (!voiceEnabled || !this.SpeechRecognitionCtor || this.isActiveCallMode) return;

                this.isIncomingMode = false;
                this.isActiveCallMode = true;
                clearTimeout(this.wakeRestartTimer);
                clearTimeout(this.followUpTimer);
                if (['IDLE', 'WAKE'].includes(this.mode)) {
                  this.stopRecognition();
                  setTimeout(() => {
                    if (this.isActiveCallMode && ['IDLE', 'WAKE', 'ACTIVE_CALL'].includes(this.mode)) {
                      this.startRecognition('ACTIVE_CALL');
                      // 2b. Voice confirmation / cancel when a formal Draft Application Preview is open
                      if (this.draftPreview) {
                        const lowDraft = String(primaryTranscript || '').toLowerCase();
                        if (/\b(?:cancel|chhodo|discard|mat\s+bhejo|band\s+karo)\b/i.test(lowDraft)) {
                          this.cancel();
                          return;
                        }
                        if (/\b(?:pdf|p\.?d\.?f\.?|à¤ªà¥€à¤¡à¥€à¤à¤«)\b/i.test(lowDraft) && /\b(?:send|bhej|bhejo|convert|bana)\b/i.test(lowDraft)) {
                          await this.confirmDraftSendAsPdf();
                          return;
                        }
                        if (/^(?:send|send\s+as\s+text|text\s+mein\s+bhej\s*do|send\s+it|send\s+karo|send\s+kar\s+do|bhejo|bhej\s+do|haan\s+bhej\s+do|yes\s+send)$/i.test(lowDraft.trim())) {
                          if (this.draftPreview.asPdf) {
                            await this.confirmDraftSendAsPdf();
                          } else {
                            await this.confirmDraftSend();
                          }
                        }, 400);
                  return;
                }
              }
            }

            onActiveCallEnded() {
              if (!this.isActiveCallMode && !this.isIncomingMode) return;
              this.isActiveCallMode = false;
              this.isIncomingMode = false;
              this.currentCallState = 'NONE';
              if (this.mode === 'ACTIVE_CALL' || this.mode === 'INCOMING_CALL') {
                this.stopRecognition();
                this.mode = 'IDLE';
                this.isVisible = false;
                this.emit();
              }
              setTimeout(() => this.refreshPassiveWake(), 650);
            }

            // 2. Bare wake word only ("Hey Netchat") opens interactive command listening immediately
            if (bestCmd.type === 'WAKE_ONLY') {
              this.executeParsedWebCommand(bestRaw, bestCmd, convs);
              return;
            }

            // 2b. Voice confirmation / cancel when a formal Draft Application Preview is open
            if (this.draftPreview) {
              const lowDraft = String(primaryTranscript || '').toLowerCase();
              if (/\b(?:cancel|chhodo|discard|mat\s+bhejo|band\s+karo)\b/i.test(lowDraft)) {
                this.cancel();
                return;
              }
              if (/^(?:send|send\s+it|send\s+karo|send\s+kar\s+do|bhejo|bhej\s+do|haan\s+bhej\s+do|yes\s+send)$/i.test(lowDraft.trim())) {
                await this.confirmDraftSend();
                return;
              }
            }

            // 3. Optional safety guard ONLY for translate-before-send commands
            const targetLang = extractTranslationLanguage(primaryTranscript);
            const needsTranslation = Boolean(targetLang);
            const isFormalAppOrClarifyFollowUp =
              this.conversationHistory.length > 0 ||
              /\b(?:application|leave\s*(?:letter|application)?|chhutti|prarthna\s*patra|formal\s+letter|apology\s+letter|resignation)\b/i.test(primaryTranscript);
            let aiHints = null;
            if (needsTranslation && !isFormalAppOrClarifyFollowUp && (bestCmd.type === 'SEND_TEXT' || bestCmd.type === 'SEND_TTS_VOICE')) {
              const matched = matchWebContact(bestCmd.contactQuery, convs);
              if (matched.ambiguous && matched.ambiguous.length > 1) {
                this.executeParsedWebCommand(bestRaw, bestCmd, convs);
                return;
              }
            }
            // 3b. Action-First deterministic execution when no translation or formal application is needed
            if (!needsTranslation && !isFormalAppOrClarifyFollowUp && bestCmd.type !== 'UNKNOWN') {
              this.executeParsedWebCommand(bestRaw, bestCmd, convs);
              return;
            }

            startRecognition(targetMode) {
              if (!this.SpeechRecognitionCtor) return;
              this.stopRecognition();
              try { window.speechSynthesis?.cancel(); } catch { }
              const rec = new this.SpeechRecognitionCtor();
              rec.lang = this.getRecognitionLang();
              rec.interimResults = true;
              rec.maxAlternatives = 5;
              rec.continuous = false;
              this.recognition = rec;
              this.mode = targetMode;

              rec.onresult = (event) => {
                const res = event.results[event.results.length - 1];
                if (!res) return;
                const text = (res[0]?.transcript || '').trim();
                if (!res.isFinal) {
                  if (targetMode !== 'WAKE' && targetMode !== 'ACTIVE_CALL' && text) {
                    this.transcript = text;
                    this.emit();
                    rec.onresult = (event) => {
                      const res = event.results[event.results.length - 1];
                      if (!res) return;
                      const text = (res[0]?.transcript || '').trim();
                      if (!res.isFinal) {
                        if (targetMode === 'WAKE' && text && containsWakeWord(text)) {
                          this.isVisible = true;
                          this.mode = 'COMMAND';
                          this.actionTitle = 'Hey Netchat is listening...';
                          this.emit();
                          if (!stripWakeWord(text)) {
                            clearTimeout(this.wakeInterimTimer);
                            this.wakeInterimTimer = setTimeout(() => {
                              if (this.recognition === rec) {
                                this.handleResult('WAKE', text, [text]);
                              }
                            }, 300);
                          }
                        } else if (targetMode !== 'WAKE' && targetMode !== 'ACTIVE_CALL' && text) {
                          this.transcript = text;
                          this.emit();
                        }
                        return;
                      }
                      clearTimeout(this.wakeInterimTimer);
                      return;
                    }
                    const candidates = Array.from(res).map((alt) => (alt.transcript || '').trim()).filter(Boolean);
                    this.handleResult(targetMode, text, candidates);
                  };

  async queryVoiceAgentApi(transcript, convs, aiHints = null) {
                    try {
                      const token = await this.cb.getIdToken?.();
                      if (!token || !transcript) return null;
                      const settings = this.cb.getSettings?.() || {};
                      const preferredLanguage = (settings.voiceAssistantLanguage || '').includes('hi-IN')
                        ? 'hi'
                        : (settings.voiceAssistantLanguage || '').includes('en-IN')
                          ? 'en'
                          : 'auto';
                      const contacts = convs.slice(0, 80).map((c) => ({
                        uid: c.peerUid || c.chatId || '',
                        name: c.name || c.email || 'Contact',
                      }));
                      const currentOpenChat = this.cb.getOpenChat?.() || null;
                      const recentMessages = this.cb.getRecentMessages?.() || convs
                        .slice(0, 6)
                        .map((c) => ({
                          sender: c.name || 'Contact',
                          text: `${c.unreadCount > 0 ? `(${c.unreadCount} unread) ` : ''}${(c.lastMessageText || '').slice(0, 80)}`,
                        }));

                      const memorySnippets = !aiHints && transcript.length > 6
                        ? (this.cb.getMemorySnippets?.(transcript) || []).slice(0, 40)
                        : [];

                      const senderProfile = this.cb.getSenderProfile?.() || null;

                      const payloadObj = {
                        transcript,
                        contacts,
                        currentOpenChat,
                        activeCallState: this.currentCallState || 'NONE',
                        recentMessages,
                        memorySnippets,
                        conversationHistory: this.conversationHistory.slice(-6),
                        senderProfile,
                        preferredLanguage,
                      };
                      if (aiHints) {
                        if (aiHints.forceIntent) payloadObj.forceIntent = aiHints.forceIntent;
                        if (aiHints.forceTargetContactName) payloadObj.forceTargetContactName = aiHints.forceTargetContactName;
                        if (aiHints.rawMessage) payloadObj.rawMessage = aiHints.rawMessage;
                        if (aiHints.targetLanguage) payloadObj.targetLanguage = aiHints.targetLanguage;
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
                        } else if (targetMode === 'ACTIVE_CALL' && this.isActiveCallMode) {
                          setTimeout(() => {
                            if (this.isActiveCallMode) this.startRecognition('ACTIVE_CALL');
                          }, 800);
                        }
                      }
                    };

                    try {
                      setTimeout(() => {
                        if (this.recognition === rec) rec.start();
                      }, 120);
                    } catch {
                      this.recognition = null;
                    }
                  }
                  rec.onend = () => {
                    if (this.recognition === rec) {
                      this.recognition = null;
                      if (targetMode === 'WAKE') {
                        this.mode = 'IDLE';
                        this.wakeRestartTimer = setTimeout(() => this.refreshPassiveWake(), 180);
                      } else if (targetMode === 'INCOMING_CALL' && this.isIncomingMode) {
                        setTimeout(() => {
                          if (this.isIncomingMode) this.startRecognition('INCOMING_CALL');
                        }, 500);
                      } else if (targetMode === 'ACTIVE_CALL' && this.isActiveCallMode) {
                        setTimeout(() => {
                          if (this.isActiveCallMode) this.startRecognition('ACTIVE_CALL');
                        }, 800);
                      }
                    }
                  };

                  playChime() {
                    try {
                      const AudioCtx = window.AudioContext || window.webkitAudioContext;
                      if (!AudioCtx) return;
                      const ctx = new AudioCtx();
                      const now = ctx.currentTime;
                      const g = ctx.createGain();
                      g.gain.setValueAtTime(0.05, now);
                      g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
                      g.connect(ctx.destination);
                      const o = ctx.createOscillator();
                      o.type = 'sine';
                      o.frequency.setValueAtTime(660, now);
                      o.frequency.exponentialRampToValueAtTime(880, now + 0.14);
                      o.connect(g);
                      o.start(now);
                      o.stop(now + 0.18);
                      setTimeout(() => ctx.close().catch(() => { }), 260);
                    } catch { }
                  }

                  handleResult(targetMode, bestText, candidates) {
                    this.stopRecognition();

                    if (targetMode === 'WAKE') {
                      const wakeHits = candidates.filter((c) => containsWakeWord(c));
                      if (!wakeHits.length) {
                        this.mode = 'IDLE';
                        this.wakeRestartTimer = setTimeout(() => this.refreshPassiveWake(), 400);
                        return;
                      }
                      this.playChime();
                      this.isVisible = true;
                      const inlineHit = wakeHits.find((h) => stripWakeWord(h).length > 3);
                      if (inlineHit) {
                        this.transcript = inlineHit;
                        this.processCandidates(wakeHits);
                      } else {
                        this.mode = 'COMMAND';
                        this.transcript = '';
                        this.actionTitle = 'Hey Netchat is listening...';
                        this.actionSubtitle = 'Speak your command in Hindi, Hinglish, or English';
                        this.emit();
                        this.startRecognition('COMMAND');
                      }
                      return;
                    }

                    if (targetMode === 'INCOMING_CALL') {
                      for (const c of candidates) {
                        const decision = parseIncomingCallPhrase(c);
                        if (decision !== null) {
                          this.isIncomingMode = false;
                          this.transcript = c;
                          this.actionTitle = decision ? 'Answering Call...' : 'Call cut kar diya hai';
                          this.emit();
                          if (decision) this.cb.onAcceptCall?.();
                          else {
                            this.cb.onRejectCall?.();
                            setTimeout(() => this.speak('Call cut kar diya hai'), 280);
                          }
                          this.scheduleHide(1400);
                          return;
                        }
                      }
                      if (this.isIncomingMode) this.startRecognition('INCOMING_CALL');
                      return;
                    }

                    if (targetMode === 'ACTIVE_CALL') {
                      for (const c of candidates) {
                        const action = parseConnectedCallControlPhrase(c);
                        if (action) {
                          this.transcript = c;
                          if (action === 'END_CALL') {
                            this.isActiveCallMode = false;
                            this.isVisible = true;
                            this.actionTitle = 'Call Cut';
                            this.actionSubtitle = 'Call cut kar diya hai';
                            this.emit();
                            this.cb.onCallControl?.('END_CALL');
                            setTimeout(() => this.speak('Call cut kar diya hai'), 300);
                            this.mode = 'IDLE';
                            this.scheduleHide(1600);
                          } else {
                            const label = this.cb.onCallControl?.(action) || 'Call control applied';
                            this.isVisible = true;
                            this.actionTitle = label;
                            this.emit();
                            this.speak(label, () => {
                              if (this.isActiveCallMode) this.startRecognition('ACTIVE_CALL');
                            });
                            this.scheduleHide(1400);
                          }
                          return;
                        }
                      }
                      if (this.isActiveCallMode) this.startRecognition('ACTIVE_CALL');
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
                      this.actionSubtitle = 'Say "Hey Netchat" to try again';
                      this.emit();
                      this.scheduleHide(2200);
                      return;
                    }

                    if (targetMode === 'AWAITING_BODY') {
                      const target = this.pendingMsgTarget;
                      const isReply = this.pendingReplyFollowUp;
                      this.pendingMsgTarget = null;
                      this.pendingReplyFollowUp = false;
                      if (!bestText) {
                        this.mode = 'IDLE';
                        this.actionTitle = 'Cancelled';
                        this.actionSubtitle = 'No message spoken';
                        this.emit();
                        this.scheduleHide(1800);
                        return;
                      }
                      const cleanBody = stripWakeWord(bestText) || bestText;
                      if (isReply) {
                        this.mode = 'EXECUTING';
                        const msg = this.cb.onReplyLatest?.(cleanBody) || 'Replied';
                        this.actionTitle = msg;
                        this.actionSubtitle = `"${cleanBody}"`;
                        this.emit();
                        this.speak(msg);
                        this.mode = 'IDLE';
                        this.scheduleHide(2200);
                      } else if (target) {
                        this.executeCommand({ type: 'SEND_TEXT', contactQuery: target.name, messageBody: cleanBody }, target);
                      }
                      return;
                    }

                    if (targetMode === 'COMMAND') {
                      this.isFollowUpListening = false;
                      clearTimeout(this.followUpTimer);
                      const effectiveList = candidates.length ? candidates : (bestText ? [bestText] : []);
                      if (!effectiveList.length) {
                        this.mode = 'IDLE';
                        this.actionTitle = 'No speech detected';
                        this.actionSubtitle = 'Try speaking closer to your microphone';
                        this.emit();
                        this.scheduleHide(2000);
                      } else {
                        this.transcript = bestText || effectiveList[0];
                        this.processCandidates(effectiveList);
                      }
                    }
                  }

  async processCandidates(candidates = []) {
                    const convs = this.cb.getConversations?.() || [];
                    let bestRaw = candidates[0] || '';
                    let bestCmd = parseBilingualVoiceCommand(bestRaw);
                    let bestScore = this.scoreParsedWebCommand(bestCmd, convs);

                    for (let i = 1; i < candidates.length; i++) {
                      const c = parseBilingualVoiceCommand(candidates[i]);
                      const sc = this.scoreParsedWebCommand(c, convs);
                      if (sc > bestScore) {
                        bestScore = sc;
                        bestRaw = candidates[i];
                        bestCmd = c;
                      }
                    }
                    const primaryTranscript = candidates.find(Boolean) || bestRaw;
                    this.transcript = primaryTranscript;

                    // 1. Ultra-urgent 1-4 word live call control ONLY (pick-up, reject, cut, speaker, mute)
                    for (const c of candidates) {
                      const urgentCmd = parseUrgentWebCallControl(c, this.currentCallState);
                      if (urgentCmd) {
                        this.executeParsedWebCommand(c, urgentCmd, convs);
                        return;
                      }
                    }

                    // 2. Bare wake word only ("Hey Netchat") opens interactive command listening immediately
                    if (bestCmd.type === 'WAKE_ONLY') {
                      this.executeParsedWebCommand(bestRaw, bestCmd, convs);
                      return;
                    }

                    // 3. Optional safety guard ONLY for translate-before-send commands
                    const targetLang = extractTranslationLanguage(primaryTranscript);
                    const needsTranslation = Boolean(targetLang);
                    let aiHints = null;
                    if (needsTranslation && (bestCmd.type === 'SEND_TEXT' || bestCmd.type === 'SEND_TTS_VOICE')) {
                      const matched = matchWebContact(bestCmd.contactQuery, convs);
                      if (matched.ambiguous && matched.ambiguous.length > 1) {
                        this.executeParsedWebCommand(bestRaw, bestCmd, convs);
                        return;
                      }
                      aiHints = {
                        forceIntent: bestCmd.type === 'SEND_TTS_VOICE' ? 'SEND_TTS_VOICE' : 'SEND_MESSAGE',
                        forceTargetContactName: matched.bestMatch?.name || bestCmd.contactQuery,
                        rawMessage: bestCmd.type === 'SEND_TTS_VOICE' ? bestCmd.spokenText : bestCmd.messageBody,
                        targetLanguage: targetLang,
                      };
                    }
                    // 1. Ultra-urgent 1-4 word live call control ONLY (pick-up, reject, cut, speaker, mute)
                    for (const c of candidates) {
                      const urgentCmd = parseUrgentWebCallControl(c, this.currentCallState);
                      if (urgentCmd) {
                        this.executeParsedWebCommand(c, urgentCmd, convs);
                        return;
                      }

                      // 4. Route ALL online utterances straight to the Agentic AI Brain (zero regex traps!)
                      this.mode = 'EXECUTING';
                      this.isVisible = true;
                      this.actionTitle = aiHints ? 'Translating & sending...' : 'Hey Netchat';
                      this.actionSubtitle = aiHints ? `${aiHints.forceTargetContactName} â€¢ ${targetLang === 'hi' ? 'Hindi' : 'English'}` : 'Thinking...';
                      this.emit();

                      const aiResult = await this.queryVoiceAgentApi(primaryTranscript, convs, aiHints);
                      if (aiResult) {
                        if (aiHints && (aiResult.intent === 'GENERAL_QA' || !aiResult.messageBody)) {
                          const coerced = {
                            ...aiResult,
                            intent: aiHints.forceIntent,
                            targetContactName: aiResult.targetContactName || aiHints.forceTargetContactName,
                            messageBody: aiResult.messageBody || aiHints.rawMessage,
                            translatedLanguage: aiResult.translatedLanguage || aiHints.targetLanguage,
                          };
                          this.executeAiWebResult(coerced, primaryTranscript, convs);
                        } else {
                          this.executeAiWebResult(aiResult, primaryTranscript, convs);
                        }

                        if (intent === 'NEEDS_CLARIFICATION') {
                          const question = result.clarifyingQuestion || result.spokenReply || 'Thodi aur detail bataiye â€” reason aur date kya likhni hai?';
                          this.draftPreview = null;
                          this.conversationHistory.push({ role: 'user', content: String(rawTranscript).slice(0, 320) });
                          this.conversationHistory.push({ role: 'assistant', content: String(question).slice(0, 320) });
                          if (this.conversationHistory.length > 6) {
                            this.conversationHistory = this.conversationHistory.slice(-6);
                          }
                          this.mode = 'EXECUTING';
                          this.actionTitle = 'Clarifying Details...';
                          this.actionSubtitle = question;
                          this.emit();
                          this.speak(question, () => this.startFollowUpWindow(9000));
                          return;
                        }
                        const recipientLabel = target?.name || result.targetContactName || openConv?.name || 'Contact';
                        this.draftPreview = {
                          target,
                          contactName: recipientLabel,
                          draftText,
                          title: result.draftTitle || 'Application / Letter Preview',
                          asPdf: Boolean(result.sendAsPdfRequested),
                          pdfFileName: result.pdfFileName || 'Application_Letter.pdf',
                        };
                        this.mode = 'DRAFT_PREVIEW';
                        this.isVisible = true;
                        this.actionTitle = this.draftPreview.title;
                        this.actionSubtitle = `To: ${recipientLabel} â€¢ Review, edit & send as Text or PDF`;
                        this.emit();
                        this.speak(result.spokenReply || `${recipientLabel} ke liye application draft taiyar hai. Check karke edit karein, Send as Text ya Send as PDF par click karein.`);
                        clearTimeout(this.hideTimer);
                        return;
                      }

                      if (intent === 'DRAFT_APPLICATION_PREVIEW') {
                        const target = this.resolveWebContactFromAi(result, convs, openConv);
                        const draftText = String(result.messageBody || '').trim();
                        if (!draftText) {
                          this.executeAiWebResult({ ...result, intent: 'NEEDS_CLARIFICATION', clarifyingQuestion: 'Application ka exact content aur reason bataiye?' }, rawTranscript, convs);
                          return;
                        }
                        const recipientLabel = target?.name || result.targetContactName || openConv?.name || 'Contact';
                        this.draftPreview = {
                          target,
                          contactName: recipientLabel,
                          draftText,
                          title: result.draftTitle || 'Application / Letter Preview',
                        };
                        this.mode = 'DRAFT_PREVIEW';
                        this.isVisible = true;
                        this.actionTitle = this.draftPreview.title;
                        this.actionSubtitle = `To: ${recipientLabel} â€¢ Edit or tap Send`;
                        this.emit();
                        this.speak(result.spokenReply || `${recipientLabel} ke liye application draft taiyar hai. Check karke edit karein ya Send par click karein.`);
                        clearTimeout(this.hideTimer);
                        return;
                      }

  async queryVoiceAgentApi(transcript, convs, aiHints = null) {
                        try {
                          const token = await this.cb.getIdToken?.();
                          if (!token || !transcript) return null;
                          const settings = this.cb.getSettings?.() || {};
                          const preferredLanguage = (settings.voiceAssistantLanguage || '').includes('hi-IN')
                            ? 'hi'
                            : (settings.voiceAssistantLanguage || '').includes('en-IN')
                              ? 'en'
                              : 'auto';
                          const contacts = convs.slice(0, 80).map((c) => ({
                            uid: c.peerUid || c.chatId || '',
                            name: c.name || c.email || 'Contact',
                          }));
                          const currentOpenChat = this.cb.getOpenChat?.() || null;
                          const recentMessages = this.cb.getRecentMessages?.() || convs
                            .slice(0, 6)
                            .map((c) => ({
                              sender: c.name || 'Contact',
                              text: `${c.unreadCount > 0 ? `(${c.unreadCount} unread) ` : ''}${(c.lastMessageText || '').slice(0, 80)}`,
                            }));

                          const wantMemSnippets = /\b(?:bheja\s+tha|bataya\s+tha|likha\s+tha|kaha\s+tha|bola\s+tha|diya\s+tha|yaad|kaunsa|important\s+kaam|unread\s+messages?\s+mein|chat\s+history|pichle\s+messages?)\b/i.test(transcript) ||
                            /(?:à¤­à¥‡à¤œà¤¾\s+à¤¥à¤¾|à¤¬à¤¤à¤¾à¤¯à¤¾\s+à¤¥à¤¾|à¤²à¤¿à¤–à¤¾\s+à¤¥à¤¾|à¤¯à¤¾à¤¦\s+à¤¹à¥ˆ|à¤œà¤°à¥‚à¤°à¥€\s+à¤•à¤¾à¤®)/.test(transcript);
                          const memorySnippets = wantMemSnippets ? (this.cb.getMemorySnippets?.(transcript) || []) : [];
                          const memorySnippets = !aiHints && transcript.length > 6
                            ? (this.cb.getMemorySnippets?.(transcript) || []).slice(0, 40)
                            : [];

                          const payloadObj = {
                            transcript,
                            contacts,
                            currentOpenChat,
                            activeCallState: this.currentCallState || 'NONE',
                            recentMessages,
                            memorySnippets,
                            conversationHistory: this.conversationHistory.slice(-6),
                            preferredLanguage,
                          };
                          if (aiHints) {
                            if (aiHints.forceIntent) payloadObj.forceIntent = aiHints.forceIntent;
                            if (aiHints.forceTargetContactName) payloadObj.forceTargetContactName = aiHints.forceTargetContactName;
                            if (aiHints.rawMessage) payloadObj.rawMessage = aiHints.rawMessage;
                            if (aiHints.targetLanguage) payloadObj.targetLanguage = aiHints.targetLanguage;
                          }
                          const payloadStr = JSON.stringify(payloadObj);

                          const endpoints = [
                            'https://netchat-media-api.netchat-media-api.workers.dev/v1/ai/voice-agent',
                            '/api/netchat-media/v1/ai/voice-agent',
                          ];
                          for (const endpoint of endpoints) {
                            try {
                              const controller = new AbortController();
                              const t = setTimeout(() => controller.abort(), 11500);
                              const res = await fetch(endpoint, {
                                method: 'POST',
                                signal: controller.signal,
                                headers: {
                                  'Content-Type': 'application/json',
                                  Authorization: `Bearer ${token}`,
                                },
                                body: payloadStr,
                              });
                              clearTimeout(t);
                              if (!res.ok) {
                                if (res.status >= 400 && res.status < 500) return null;
                                continue;
                              }
                              const data = await res.json();
                              if (data && data.intent) return data;
                            } catch {
                              // try fallback endpoint
                            }
                          }
                          return null;
                        } catch {
                          return null;
                        }
                      }

                      resolveWebContactFromAi(aiResult, convs, openChatConv = null) {
                        if (aiResult.targetUid) {
                          const byUid = convs.find((c) => c.peerUid === aiResult.targetUid || c.chatId === aiResult.targetUid);
                          if (byUid) return byUid;
                        }
                        if (aiResult.targetContactName) {
                          const matched = matchWebContact(aiResult.targetContactName, convs).bestMatch;
                          if (matched) return matched;
                        }
                        return openChatConv;
                      }

  async executeDeleteLastWebMessage(targetConv = null, spokenOverride = '', opts = { forEveryone: true, targetDirection: 'OUTGOING' }) {
                        this.mode = 'EXECUTING';
                        this.isVisible = true;
                        this.actionTitle = opts?.forEveryone ? 'Deleting for everyone...' : 'Deleting message...';
                        this.actionSubtitle = targetConv?.name ? `Chat: ${targetConv.name}` : 'Checking recent messages';
                        this.emit();
                        const res = await this.cb.onDeleteLastMessage?.(targetConv, opts);
                        if (res && res.ok) {
                          const confirm = spokenOverride || (res.forEveryone
                            ? 'Message sabke paas se delete kar diya hai'
                            : 'Message delete kar diya hai');
                          this.actionTitle = res.forEveryone ? `Deleted For Everyone (${res.name || 'Chat'})` : `Deleted (${res.name || 'Chat'})`;
                          this.actionSubtitle = res.text || confirm;
                          this.emit();
                          this.speak(confirm);
                          this.mode = 'IDLE';
                          this.scheduleHide(2800);
                        } else {
                          const msg = 'Koi message delete karne ke liye nahi mila.';
                          this.mode = 'IDLE';
                          this.actionTitle = 'No Message Found';
                          this.actionSubtitle = msg;
                          this.emit();
                          this.speak(msg);
                          this.scheduleHide(2400);
                        }
                      }

                      executeAiWebResult(result, rawTranscript, convs) {
                        const intent = String(result.intent || '').toUpperCase();
                        const openMeta = this.cb.getOpenChat?.();
                        const openConv = openMeta ? convs.find((c) => c.peerUid === openMeta.uid || c.chatId === openMeta.uid) : null;

                        if (intent === 'SEND_MESSAGE') {
                          const target = this.resolveWebContactFromAi(result, convs, openConv);
                          const body = result.messageBody;
                          if (!target) {
                            this.executeParsedWebCommand(rawTranscript, parseBilingualVoiceCommand(rawTranscript), convs);
                            return;
                          }
                          if (!body) {
                            this.executeCommand({ type: 'PROMPT_MESSAGE_BODY', contactQuery: target.name }, target);
                            return;
                          }
                          const langTag = result.translatedLanguage === 'en' ? 'English mein ' : result.translatedLanguage === 'hi' ? 'Hindi mein ' : '';
                          const confirm = result.spokenReply || `${target.name} ko ${langTag}message bhej diya hai: ${body}`;
                          this.mode = 'EXECUTING';
                          this.actionTitle = `Message Sent to ${target.name}`;
                          this.actionSubtitle = `"${body}"`;
                          this.emit();
                          this.speak(confirm);
                          this.conversationHistory.push({ role: 'user', content: String(rawTranscript).slice(0, 360) });
                          this.conversationHistory.push({ role: 'assistant', content: String(confirm).slice(0, 360) });
                          if (this.conversationHistory.length > 6) {
                            this.conversationHistory = this.conversationHistory.slice(-6);
                          }
                          Promise.resolve(this.cb.onSendText?.(target, body)).finally(() => {
                            this.mode = 'IDLE';
                            this.scheduleHide(3000);
                          });
                          return;
                        }

                        if (intent === 'SEND_TTS_VOICE') {
                          const target = this.resolveWebContactFromAi(result, convs, openConv);
                          const body = result.messageBody;
                          if (target && body) {
                            this.executeCommand({ type: 'SEND_TTS_VOICE', contactQuery: target.name, spokenText: body, spokenReplyOverride: result.spokenReply }, target);
                          } else {
                            this.executeParsedWebCommand(rawTranscript, parseBilingualVoiceCommand(rawTranscript), convs);
                          }
                          return;
                        }

                        if (intent === 'DELETE_LAST_MESSAGE') {
                          const target = this.resolveWebContactFromAi(result, convs, openConv);
                          this.executeDeleteLastWebMessage(target, result.spokenReply || '');
                          return;
                        }
                        if (intent === 'DELETE_MESSAGE' || intent === 'DELETE_LAST_MESSAGE') {
                          const target = this.resolveWebContactFromAi(result, convs, openConv);
                          const forEveryone = result.deleteForEveryone === true;
                          const targetDirection = result.targetDirection || (forEveryone ? 'OUTGOING' : 'ANY');
                          this.executeDeleteLastWebMessage(target, result.spokenReply || '', { forEveryone, targetDirection });
                          return;
                        }

                        if (intent === 'NAVIGATE_TAB') {
                          const tab = String(result.tabName || 'CHATS').toUpperCase();
                          const mapTab = {
                            CALLS: 'CALLS',
                            UPDATES: 'UPDATES',
                            SETTINGS: 'SETTINGS',
                            UNREAD: 'CHATS_UNREAD',
                            GROUPS: 'CHATS_GROUPS',
                            FAVORITES: 'CHATS_FAVORITES',
                            BACK: 'GO_BACK',
                            CHATS: 'CHATS_ALL',
                          }[tab] || 'CHATS_ALL';
                          this.mode = 'EXECUTING';
                          const fallbackLabel = this.cb.onNavigate?.(mapTab) || 'Navigated';
                          const speakMsg = result.spokenReply || fallbackLabel;
                          this.actionTitle = fallbackLabel;
                          this.actionSubtitle = speakMsg;
                          this.emit();
                          this.speak(speakMsg);
                          this.mode = 'IDLE';
                          this.scheduleHide(1800);
                          return;
                        }
                        if (intent === 'NAVIGATE_SCREEN' || intent === 'NAVIGATE_TAB') {
                          const screen = String(result.screenTarget || result.tabName || 'CHATS').toUpperCase();
                          const mapTab = {
                            CALLS: 'CALLS',
                            UPDATES: 'UPDATES',
                            SETTINGS: 'SETTINGS',
                            PROFILE: 'PROFILE',
                            PROFILE_DP: 'PROFILE_DP',
                            PRIVACY_SETTINGS: 'PRIVACY_SETTINGS',
                            VOICE_SETTINGS: 'VOICE_SETTINGS',
                            STARRED_MESSAGES: 'STARRED_MESSAGES',
                            ARCHIVED_CHATS: 'ARCHIVED_CHATS',
                            UNREAD: 'CHATS_UNREAD',
                            GROUPS: 'CHATS_GROUPS',
                            FAVORITES: 'CHATS_FAVORITES',
                            BACK: 'GO_BACK',
                            CHATS: 'CHATS_ALL',
                          }[screen] || 'CHATS_ALL';
                          this.mode = 'EXECUTING';
                          const fallbackLabel = this.cb.onNavigate?.(mapTab) || 'Navigated';
                          const speakMsg = result.spokenReply || fallbackLabel;
                          this.actionTitle = fallbackLabel;
                          this.actionSubtitle = speakMsg;
                          this.emit();
                          this.speak(speakMsg);
                          this.mode = 'IDLE';
                          this.scheduleHide(1800);
                          return;
                        }

                        if (intent === 'TOGGLE_SETTING') {
                          const key = String(result.settingKey || '').toLowerCase();
                          const rawVal = result.settingValue;
                          let action = null;
                          if (key === 'theme' || /glass|lavender|mint|dark|pastel/i.test(String(rawVal || ''))) {
                            const s = String(rawVal || '');
                            if (/dark/i.test(s)) action = 'THEME_DARK';
                            else if (/lavender/i.test(s)) action = 'THEME_LAVENDER';
                            else if (/mint/i.test(s)) action = 'THEME_MINT';
                            else action = 'THEME_PASTEL';
                          } else if (key.includes('read') || key.includes('receipt')) {
                            action = rawVal === false || rawVal === 'false' ? 'READ_RECEIPTS_OFF' : 'READ_RECEIPTS_ON';
                          } else if (key.includes('wake')) {
                            action = rawVal === false || rawVal === 'false' ? 'WAKE_WORD_OFF' : 'WAKE_WORD_ON';
                          }
                          this.mode = 'EXECUTING';
                          const applied = (action && this.cb.onUpdateSetting?.(action)) || 'Setting updated';
                          const confirm = result.spokenReply || applied;
                          this.actionTitle = applied;
                          this.actionSubtitle = confirm;
                          this.emit();
                          this.speak(confirm);
                          this.mode = 'IDLE';
                          this.scheduleHide(2000);
                          return;
                        }
                        if (intent === 'TOGGLE_SETTING') {
                          const key = String(result.settingKey || '').toLowerCase();
                          const rawVal = result.settingValue;
                          const isOff = rawVal === false || String(rawVal).toLowerCase() === 'false' || String(rawVal).toLowerCase() === 'off';
                          const curSettings = this.cb.getSettings?.() || {};
                          let action = null;
                          if (key === 'dark_mode') {
                            const useDark = rawVal === undefined || rawVal === null ? curSettings.theme !== 'Dark Glass' : !isOff;
                            action = useDark ? 'THEME_DARK' : 'THEME_PASTEL';
                          } else if (key === 'theme' || /glass|lavender|mint|dark|pastel/i.test(String(rawVal || ''))) {
                            const s = String(rawVal || '');
                            if (/dark/i.test(s)) action = 'THEME_DARK';
                            else if (/lavender/i.test(s)) action = 'THEME_LAVENDER';
                            else if (/mint/i.test(s)) action = 'THEME_MINT';
                            else action = 'THEME_PASTEL';
                          } else if (key === 'read_receipts' || key.includes('read') || key.includes('receipt')) {
                            action = isOff ? 'READ_RECEIPTS_OFF' : 'READ_RECEIPTS_ON';
                          } else if (key === 'hey_netchat_wake' || key.includes('wake') || key.includes('hey_netchat')) {
                            action = isOff ? 'WAKE_WORD_OFF' : 'WAKE_WORD_ON';
                          } else if (key === 'caller_announce' || key.includes('announce')) {
                            action = isOff ? 'ANNOUNCE_CALLER_OFF' : 'ANNOUNCE_CALLER_ON';
                          } else if (key === 'call_voice_control') {
                            action = isOff ? 'CALL_VOICE_OFF' : 'CALL_VOICE_ON';
                          } else if (key === 'last_seen') {
                            const s = String(rawVal || '').toLowerCase();
                            if (s.includes('nobody') || isOff) action = 'LAST_SEEN_NOBODY';
                            else if (s.includes('contact')) action = 'LAST_SEEN_CONTACTS';
                            else action = 'LAST_SEEN_EVERYONE';
                          } else if (key === 'chat_smart_bar') {
                            action = isOff ? 'SMART_BAR_OFF' : 'SMART_BAR_ON';
                          } else if (key === 'auto_pilot') {
                            action = isOff ? 'AUTO_PILOT_OFF' : 'AUTO_PILOT_ON';
                          }
                          this.mode = 'EXECUTING';
                          const applied = (action && this.cb.onUpdateSetting?.(action)) || 'Setting updated';
                          const confirm = result.spokenReply || applied;
                          this.actionTitle = applied;
                          this.actionSubtitle = confirm;
                          this.emit();
                          this.speak(confirm);
                          this.mode = 'IDLE';
                          this.scheduleHide(2000);
                          return;
                        }

                        if (intent === 'START_CALL' || intent === 'START_VIDEO_CALL') {
                          const target = this.resolveWebContactFromAi(result, convs, openConv);
                          const isVideo = intent === 'START_VIDEO_CALL';
                          if (!target) {
                            this.executeParsedWebCommand(rawTranscript, parseBilingualVoiceCommand(rawTranscript), convs);
                            return;
                          }
                          const confirm = result.spokenReply || `${target.name} ko ${isVideo ? 'video ' : ''}call laga raha hoon.`;
                          this.mode = 'EXECUTING';
                          this.actionTitle = isVideo ? `Video Calling ${target.name}...` : `Calling ${target.name}...`;
                          this.actionSubtitle = confirm;
                          this.emit();
                          this.speak(confirm);
                          Promise.resolve(this.cb.onStartCall?.(target, isVideo)).finally(() => {
                            this.mode = 'IDLE';
                            this.scheduleHide(1800);
                          });
                          return;
                        }

                        if (intent === 'ACCEPT_CALL') {
                          this.isIncomingMode = false;
                          this.cb.onAcceptCall?.();
                          this.mode = 'IDLE';
                          this.scheduleHide(1200);
                          return;
                        }

                        if (intent === 'END_CALL') {
                          this.isActiveCallMode = false;
                          this.isIncomingMode = false;
                          this.cb.onCallControl?.('END_CALL');
                          this.actionTitle = 'Call Cut';
                          this.actionSubtitle = 'Call cut kar diya hai';
                          this.emit();
                          setTimeout(() => this.speak('Call cut kar diya hai'), 300);
                          this.mode = 'IDLE';
                          this.scheduleHide(1600);
                          return;
                        }

                        if (intent === 'OPEN_CHAT') {
                          const target = this.resolveWebContactFromAi(result, convs, null);
                          if (target) {
                            const confirm = result.spokenReply || `${target.name} ki chat khol raha hoon.`;
                            this.mode = 'EXECUTING';
                            this.cb.onNavigate?.('OPEN_CHAT', target);
                            this.actionTitle = `Opening ${target.name}`;
                            this.actionSubtitle = confirm;
                            this.emit();
                            this.speak(confirm);
                            this.mode = 'IDLE';
                            this.scheduleHide(1800);
                          } else {
                            this.executeParsedWebCommand(rawTranscript, parseBilingualVoiceCommand(rawTranscript), convs);
                          }
                          return;
                        }

                        if (intent === 'READ_UNREAD') {
                          this.executeParsedWebCommand(rawTranscript, { type: 'READ_UNREAD' }, convs);
                          return;
                        }

                        if (intent === 'SET_AUTO_PILOT') {
                          const enabled = result.autoPilotEnabled !== false;
                          const mins = Number(result.durationMinutes ?? 60);
                          const status = result.statusReason || 'Main abhi busy hoon';
                          const spoken = result.spokenReply || (enabled ? 'AI Auto-Pilot on kar diya hai.' : 'AI Auto-Pilot band kar diya hai.');
                          this.cb.onSetAutoPilot?.({ enabled, durationMinutes: mins, status });
                          this.mode = 'EXECUTING';
                          this.memoryAction = null;
                          this.actionTitle = enabled ? 'AI Auto-Pilot Active' : 'AI Auto-Pilot Off';
                          this.actionSubtitle = spoken;
                          this.emit();
                          this.speak(spoken);
                          this.mode = 'IDLE';
                          this.scheduleHide(3200);
                          return;
                        }
                        if (intent === 'AUTO_PILOT_CONFIG' || intent === 'SET_AUTO_PILOT') {
                          const enabled = result.autoPilotEnabled !== false;
                          const mins = Number(result.durationMinutes ?? 60);
                          const status = result.statusReason || 'Main abhi busy hoon';
                          const spoken = result.spokenReply || (enabled ? 'AI Auto-Pilot on kar diya hai.' : 'AI Auto-Pilot band kar diya hai.');
                          this.cb.onSetAutoPilot?.({ enabled, durationMinutes: mins, status });
                          this.mode = 'EXECUTING';
                          this.memoryAction = null;
                          this.actionTitle = enabled ? 'AI Auto-Pilot Active' : 'AI Auto-Pilot Off';
                          this.actionSubtitle = spoken;
                          this.emit();
                          this.speak(spoken);
                          this.mode = 'IDLE';
                          this.scheduleHide(3200);
                          return;
                        }

                        if (intent === 'CHAT_MEMORY_RECALL') {
                          const answer = result.spokenReply || 'Mujhe koi matching message nahi mila.';
                          const target = this.resolveWebContactFromAi(result, convs, openConv);
                          const chatId = result.matchedChatId || target?.chatId || null;
                          const messageId = result.matchedMessageId || null;
                          this.memoryAction = chatId
                            ? {
                              chatId,
                              messageId,
                              contactName: target?.name || result.targetContactName || 'Chat',
                              snippet: result.matchedSnippet || '',
                            }
                            : null;
                          this.mode = 'EXECUTING';
                          this.actionTitle = 'AI Chat Memory';
                          this.actionSubtitle = answer;
                          this.emit();
                          this.speak(answer);
                          this.mode = 'IDLE';
                          this.scheduleHide(this.memoryAction ? 9500 : 5000);
                          return;
                        }

                        if (intent === 'GENERAL_QA') {
                          const answer = result.spokenReply || 'Haan boliye, main sun raha hoon.';
                          this.conversationHistory.push({ role: 'user', content: String(rawTranscript).slice(0, 260) });
                          this.conversationHistory.push({ role: 'assistant', content: String(answer).slice(0, 260) });
                          if (this.conversationHistory.length > 6) {
                            this.conversationHistory = this.conversationHistory.slice(-6);
                          }
                          this.mode = 'EXECUTING';
                          this.actionTitle = 'Hey Netchat';
                          this.actionSubtitle = answer;
                          this.emit();
                          this.speak(answer, () => this.startFollowUpWindow(6000));
                          return;
                        }

                        this.executeParsedWebCommand(rawTranscript, parseBilingualVoiceCommand(rawTranscript), convs);
                      }

                      startFollowUpWindow(ms = 6000) {
                        if (!this.SpeechRecognitionCtor || this.isActiveCallMode || this.isIncomingMode) {
                          this.mode = 'IDLE';
                          this.scheduleHide(1800);
                          return;
                        }
                        this.isFollowUpListening = true;
                        this.mode = 'COMMAND';
                        this.isVisible = true;
                        this.actionTitle = 'Listening for follow-up...';
                        this.actionSubtitle = 'Ask anything else or give a command (6s)';
                        this.emit();
                        this.startRecognition('COMMAND');

                        clearTimeout(this.followUpTimer);
                        this.followUpTimer = setTimeout(() => {
                          if (this.isFollowUpListening && this.mode === 'COMMAND') {
                            this.isFollowUpListening = false;
                            this.stopRecognition();
                            this.mode = 'IDLE';
                            this.isVisible = false;
                            this.emit();
                            this.refreshPassiveWake();
                          }
                        }, ms);
                      }

                      scoreParsedWebCommand(cmd, convs) {
                        if (!cmd || cmd.type === 'UNKNOWN') return 0;
                        if (cmd.type === 'WAKE_ONLY') return 10;
                        if (cmd.contactQuery) {
                          const m = matchWebContact(cmd.contactQuery, convs);
                          if (m.bestMatch) return 100;
                          if (m.ambiguous.length) return 75;
                          return 35;
                        }
                        return 85;
                      }

                      processCommand(rawText) {
                        const cmd = parseBilingualVoiceCommand(rawText);
                        const convs = this.cb.getConversations?.() || [];
                        this.executeParsedWebCommand(rawText, cmd, convs);
                      }

                      executeParsedWebCommand(rawText, cmd, convs) {

                        if (cmd.type === 'WAKE_ONLY') {
                          this.mode = 'COMMAND';
                          this.actionTitle = 'Listening...';
                          this.actionSubtitle = 'Message, read unread, call, or open any screen';
                          this.emit();
                          this.speak('Yes? How can I help?', () => this.startRecognition('COMMAND'));
                          return;
                        }

                        if (cmd.type === 'SETTING') {
                          this.mode = 'EXECUTING';
                          const label = this.cb.onUpdateSetting?.(cmd.action) || 'Setting updated';
                          this.actionTitle = label;
                          this.actionSubtitle = 'Applied';
                          this.emit();
                          this.speak(label);
                          this.mode = 'IDLE';
                          this.scheduleHide(2000);
                          return;
                        }

                        if (cmd.type === 'CALL_CONTROL') {
                          this.mode = 'EXECUTING';
                          const label = this.cb.onCallControl?.(cmd.action) || 'No active call';
                          this.actionTitle = label;
                          this.actionSubtitle = 'Call control';
                          this.emit();
                          this.speak(label);
                          this.mode = 'IDLE';
                          this.scheduleHide(1800);
                          return;
                        }

                        if (cmd.type === 'LOCAL_DATE') {
                          const dateStr = new Intl.DateTimeFormat('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            weekday: 'long',
                            day: 'numeric',
                            month: 'long',
                            year: 'numeric',
                          }).format(new Date());
                          const reply = `Aaj ${dateStr} hai.`;
                          this.mode = 'EXECUTING';
                          this.actionTitle = "Today's Date";
                          this.actionSubtitle = reply;
                          this.emit();
                          this.speak(reply, () => this.startFollowUpWindow(6000));
                          return;
                        }

                        if (cmd.type === 'LOCAL_TIME') {
                          const timeStr = new Intl.DateTimeFormat('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            hour: 'numeric',
                            minute: '2-digit',
                            hour12: true,
                          }).format(new Date());
                          const reply = `Abhi samay ${timeStr} ho raha hai.`;
                          this.mode = 'EXECUTING';
                          this.actionTitle = 'Current Time';
                          this.actionSubtitle = reply;
                          this.emit();
                          this.speak(reply, () => this.startFollowUpWindow(6000));
                          return;
                        }

                        if (cmd.type === 'LOCAL_BATTERY') {
                          Promise.resolve(navigator.getBattery?.()).then((bat) => {
                            const reply = bat
                              ? `Battery ${Math.round(bat.level * 100)} percent hai${bat.charging ? ', aur charge ho rahi hai' : ''}.`
                              : 'Battery status is browser mein available nahi hai.';
                            this.mode = 'EXECUTING';
                            this.actionTitle = 'Battery Status';
                            this.actionSubtitle = reply;
                            this.emit();
                            this.speak(reply, () => this.startFollowUpWindow(6000));
                          }).catch(() => {
                            this.mode = 'IDLE';
                            this.scheduleHide(1500);
                          });
                          return;
                        }

                        if (cmd.type === 'DELETE_LAST') {
                          const targetConv = cmd.contactQuery ? matchWebContact(cmd.contactQuery, convs).bestMatch : null;
                          this.executeDeleteLastWebMessage(targetConv);
                          this.executeDeleteLastWebMessage(targetConv, '', {
                            forEveryone: Boolean(cmd.forEveryone),
                            targetDirection: cmd.targetDirection || 'ANY',
                          });
                          return;
                        }

                        if (cmd.type === 'READ_UNREAD') {
                          this.mode = 'EXECUTING';
                          const speech = this.cb.onReadUnread?.() || 'You have no unread messages';
                          this.actionTitle = 'Reading Unread Messages';
                          this.actionSubtitle = speech.slice(0, 80);
                          this.emit();
                          this.speak(speech);
                          this.mode = 'IDLE';
                          this.scheduleHide(4200);
                          return;
                        }

                        if (cmd.type === 'PROMPT_REPLY') {
                          this.pendingReplyFollowUp = true;
                          this.mode = 'AWAITING_BODY';
                          this.actionTitle = 'Reply';
                          this.actionSubtitle = 'What should your reply say?';
                          this.emit();
                          this.speak('What should your reply say?', () => this.startRecognition('AWAITING_BODY'));
                          return;
                        }

                        if (cmd.type === 'REPLY_LATEST') {
                          this.mode = 'EXECUTING';
                          const msg = this.cb.onReplyLatest?.(cmd.messageBody) || 'No recent sender found';
                          this.actionTitle = msg;
                          this.actionSubtitle = `"${cmd.messageBody}"`;
                          this.emit();
                          this.speak(msg);
                          this.mode = 'IDLE';
                          this.scheduleHide(2200);
                          return;
                        }

                        if (cmd.type === 'NAVIGATE' && cmd.dest !== 'OPEN_CHAT') {
                          this.mode = 'EXECUTING';
                          const msg = this.cb.onNavigate?.(cmd.dest) || 'Navigated';
                          this.actionTitle = msg;
                          this.actionSubtitle = 'Done';
                          this.emit();
                          this.speak(msg);
                          this.mode = 'IDLE';
                          this.scheduleHide(1600);
                          return;
                        }

                        if (cmd.type === 'UNKNOWN') {
                          this.mode = 'IDLE';
                          this.actionTitle = 'Offline Mode';
                          this.actionSubtitle = 'Internet connect karein Q&A ke liye; app commands offline bhi chalte hain';
                          this.emit();
                          this.speak('Internet connection nahi hai, baaki app commands kaam kar rahe hain');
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

                      scheduleHide(ms) {
                        clearTimeout(this.hideTimer);
                        this.hideTimer = setTimeout(() => {
                          if (this.mode === 'IDLE' && !this.isIncomingMode && !this.draftPreview) {
                            this.isVisible = false;
                            this.conversationHistory = [];
                            this.draftPreview = null;
                            this.emit();
                            this.refreshPassiveWake();
                          }

