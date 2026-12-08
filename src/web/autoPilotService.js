/**
 * Web & Desktop AI Twin Engine (`autoPilotService.js`):
 * - Learns per-contact respect level & phrasing habits daily from up to last 30 sent messages
 * - Hard-enforces zero-payment / zero-OTP and zero-media / text-only safety guardrails
 * - Tracks per-chat 1-tap or typing-triggered "Take Over" pause state
 */

const DAILY_REFRESH_MS = 24 * 60 * 60 * 1000;

const pausedTwinChats = new Set();
const activeTwinChats = new Set();

export function pauseAiTwinForChat(chatId) {
  if (!chatId) return;
  pausedTwinChats.add(chatId);
}

export function resumeAiTwinForChat(chatId) {
  if (!chatId) return;
  pausedTwinChats.delete(chatId);
}

export function clearAllAiTwinPauses() {
  pausedTwinChats.clear();
}

export function isAiTwinPausedForChat(chatId) {
  return Boolean(chatId && pausedTwinChats.has(chatId));
}

export function hasAiTwinRepliedInChat(chatId) {
  return Boolean(chatId && activeTwinChats.has(chatId));
}

export function recordAiTwinReplyInChat(chatId) {
  if (chatId) activeTwinChats.add(chatId);
}

export function onUserTypedInChat(chatId) {
  pauseAiTwinForChat(chatId);
}

export function onUserSentManualMessage(chatId) {
  pauseAiTwinForChat(chatId);
}

export function inspectWebSafetyTrigger(text = '') {
  const s = String(text || '').trim();
  const low = s.toLowerCase();
  const isPayment =
    /₹|\b(?:rs\.?|inr|rupees?|rupay|paise|paisa|upi|gpay|paytm|phonepe|payment|pay\s+kar|transfer|bank|ifsc|loan|udhar|money|otp|password|cvv|atm\s+pin|debit\s+card|credit\s+card)\b/i.test(low) ||
    /(?:पैस|रुपय|पेमेंट|उधार|लोन|बैंक|ओटीपी)/.test(s);
  const isMedia =
    /\b(?:photo|pic|pics|picture|selfie|video|reel|screenshot|pdf|document|doc|file|attachment|media|snap|qr\s*code)\b/i.test(low) ||
    /(?:फोटो|तस्वीर|वीडियो|पीडीएफ|फाइल|स्क्रीनशॉट)/.test(s);
  return {
    vipAlert: isPayment || isMedia,
    vipReason: isPayment ? 'PAYMENT_SENSITIVE' : isMedia ? 'MEDIA_REQUEST' : '',
    isPayment,
    isMedia,
  };
}

export function buildWebSafeDeflection(trigger, persona = {}, senderName = 'Friend') {
  const isRespectful = persona?.respectLevel === 'RESPECTFUL';
  if (trigger?.isPayment) {
    return isRespectful
      ? 'Ji paise ya zaroori baat main khud dekh ke aapko thodi der mein batata hoon.'
      : 'Paise wali baat main khud dekh ke batata hoon thodi der mein.';
  }
  if (trigger?.isMedia) {
    return isRespectful
      ? 'Ji abhi photo ya file nahi bhej paunga, free hote hi khud bhej deta hoon.'
      : 'Abhi photo ya file nahi bhej paunga, baad mein dekhta hoon.';
  }
  return isRespectful
    ? `Ji ${senderName}, abhi thoda busy hoon, kaam bata dijiye thodi der mein dekhta hoon.`
    : `Haan ${senderName}, abhi thoda busy hoon — baad mein dekhta hoon.`;
}

export function enforceWebTextOnlyReply(replyText = '', persona = {}, senderName = 'Friend') {
  const clean = String(replyText || '').replace(/^✨\s*(?:Auto-Pilot|AI Twin)\s*[•:\-]\s*/i, '').trim();
  const unsafeOut = /(?:https?:\/\/\S+\.(?:jpg|jpeg|png|gif|mp4|pdf|webp)|₹|\brs\.?\s*\d|\binr\s*\d|\botp\b\s*(?:is|hai|:)?\s*\d{4,6}|\b(?:i(?:'ve| have)?\s+(?:sent|transferred|paid)|bhej\s+diya\s+(?:paise|payment|photo|file)|transfer\s+kar\s+(?:diya|raha)|upi\s+pin)\b)/i.test(clean);
  if (!clean || unsafeOut) {
    return buildWebSafeDeflection({ isPayment: true, isMedia: false }, persona, senderName);
  }
  return clean.slice(0, 450);
}

export function learnContactPersona(chatId, uid, allMsgs = []) {
  const cacheKey = `nc_persona_v1_${uid || 'guest'}_${chatId}`;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.sampleCount > 0 && Date.now() - Number(parsed.updatedAtMs || 0) < DAILY_REFRESH_MS) {
        return parsed;
      }
    }
  } catch { }

  const sentTexts = (allMsgs || [])
    .filter(
      (m) =>
        m &&
        m.senderId === uid &&
        !m.deletedForEveryone &&
        m.type === 'TEXT' &&
        m.text &&
        !/^✨\s*(?:Auto-Pilot|AI Twin)/.test(m.text)
    )
    .slice(-30)
    .map((m) => String(m.text).trim())
    .filter(Boolean);

  if (!sentTexts.length) {
    return {
      respectLevel: 'NEUTRAL',
      pronounStyle: 'tum',
      toneNotes: 'Balanced polite conversational tone',
      commonPhrases: [],
      favoriteEmojis: [],
      sampleQuotes: [],
      avgLength: 'MEDIUM',
      sampleCount: 0,
      updatedAtMs: Date.now(),
    };
  }

  let respectfulScore = 0;
  let casualScore = 0;
  let totalWords = 0;
  const phraseCounts = new Map();
  const sampleQuotes = [];
  const respRe = /\b(?:aap|aapka|aapke|aapko|ji|hanji|haanji|sir|ma'?am|madam|please|kindly|kripya|bataiye|dijiye|kijiye|namaste|dhanyavaad)\b/gi;
  const casRe = /\b(?:tu|tune|tujhe|tera|tere|teri|tum|bhai|bro|yaar|yar|abe|oye|scene|chill|mast|lol|haha+|bta|kr|bol)\b/gi;
  const habits = ['hanji', 'haanji', 'ji', 'haan bhai', 'bhai', 'yaar', 'bro', 'bol', 'bta', 'ok ji', 'done', 'thanks'];

  for (const t of sentTexts) {
    const low = t.toLowerCase();
    totalWords += low.split(/\s+/).filter(Boolean).length;
    respectfulScore += (low.match(respRe) || []).length * 2;
    casualScore += (low.match(casRe) || []).length * 2;
    for (const h of habits) {
      if (new RegExp(`\\b${h}\\b`, 'i').test(low)) {
        phraseCounts.set(h, (phraseCounts.get(h) || 0) + 1);
      }
    }
    if (sampleQuotes.length < 4 && t.length >= 5 && t.length <= 90 && !/otp|password|upi|₹|rs\.?\s*\d|https?:\/\//i.test(t)) {
      sampleQuotes.push(t.replace(/\n+/g, ' '));
    }
  }

  const respectLevel =
    respectfulScore >= casualScore + 2 && respectfulScore >= 2
      ? 'RESPECTFUL'
      : casualScore >= respectfulScore + 2 && casualScore >= 2
        ? 'CASUAL'
        : 'NEUTRAL';

  const persona = {
    respectLevel,
    pronounStyle: respectLevel === 'RESPECTFUL' ? 'aap' : respectLevel === 'CASUAL' ? 'bhai/tu' : 'tum',
    toneNotes:
      respectLevel === 'RESPECTFUL'
        ? "Respectful & polite ('aap'/'ji' style); avoid slang."
        : respectLevel === 'CASUAL'
          ? "Friendly buddy tone ('tu'/'bhai'/'yaar' rhythm)."
          : 'Warm conversational tone.',
    commonPhrases: Array.from(phraseCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k),
    favoriteEmojis: [],
    sampleQuotes,
    avgLength: totalWords / sentTexts.length <= 6.5 ? 'SHORT' : 'MEDIUM',
    sampleCount: sentTexts.length,
    updatedAtMs: Date.now(),
  };

  try {
    localStorage.setItem(cacheKey, JSON.stringify(persona));
  } catch { }
  return persona;
}
