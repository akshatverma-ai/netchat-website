import { getFreshIdToken } from './firebaseClient.js';

const NOTIFY_ENDPOINT = 'https://netchatx.vercel.app/api/notify';

async function postNotify(payload) {
  try {
    const idToken = await getFreshIdToken();
    if (!idToken) return false;
    const res = await fetch(NOTIFY_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function notifyChatMessage({ chatId, messageId }) {
  if (!chatId || !messageId) return Promise.resolve(false);
  return postNotify({ type: 'chat_message', chatId, messageId });
}

export function notifyIncomingCall({ callId }) {
  if (!callId) return Promise.resolve(false);
  return postNotify({ type: 'incoming_call', callId });
}

export function notifyCallEnded({ callId }) {
  if (!callId) return Promise.resolve(false);
  return postNotify({ type: 'call_ended', callId });
}
