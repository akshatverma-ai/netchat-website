import { getFreshIdToken } from './firebaseClient.js';

export const MEDIA_API_BASE_URL = 'https://netchatx.vercel.app/api/netchat-media';
export const VERCEL_ORIGIN = 'https://netchatx.vercel.app';
export const MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB via chunked streaming
const CHUNKED_UPLOAD_THRESHOLD = 3.5 * 1024 * 1024; // 3.5 MiB
const CHUNK_SIZE_BYTES = 3 * 1024 * 1024; // 3 MiB per chunk (under Vercel 4.5 MB & CF KV 25 MB caps)
const LEGACY_SUPABASE_MEDIA_PREFIX = 'https://wkxfjnpgzyujuwcjnmsv.supabase.co/functions/v1/netchat-media';

const signedUrlCache = new Map();

export function normalizeMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl || null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(LEGACY_SUPABASE_MEDIA_PREFIX)) {
    const tail = trimmed.slice(LEGACY_SUPABASE_MEDIA_PREFIX.length);
    return normalizeMediaUrl(tail || '/v1/media');
  }
  if (trimmed.startsWith('/v1/media/')) {
    return `${VERCEL_ORIGIN}/api/media/${trimmed.slice('/v1/media/'.length)}`;
  }
  if (trimmed.startsWith('/api/media/') || trimmed.startsWith('/api/netchat-media/')) {
    return `${VERCEL_ORIGIN}${trimmed}`;
  }
  if (trimmed.startsWith('/')) {
    return `${MEDIA_API_BASE_URL}${trimmed}`;
  }
  return trimmed;
}

export function detectMediaType(file) {
  const mime = (file?.type || '').toLowerCase();
  const name = (file?.name || '').toLowerCase();
  if (mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|heic)$/.test(name)) return 'IMAGE';
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|3gp|mkv)$/.test(name)) return 'VIDEO';
  if (mime.startsWith('audio/') || /\.(m4a|aac|mp3|ogg|wav)$/.test(name)) return 'VOICE';
  return 'DOCUMENT';
}

export function normalizeUploadMime(file, mediaType) {
  const raw = (file?.type || '').split(';')[0].trim().toLowerCase();
  if (mediaType === 'IMAGE') {
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic'].includes(raw)) return raw;
    return 'image/jpeg';
  }
  if (mediaType === 'VIDEO') {
    if (['video/mp4', 'video/webm', 'video/3gpp', 'video/quicktime'].includes(raw)) return raw;
    return 'video/mp4';
  }
  if (mediaType === 'VOICE') {
    if (['audio/mp4', 'audio/m4a', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/wav'].includes(raw)) return raw;
    return 'audio/wav';
  }
  return raw || 'application/octet-stream';
}

/**
 * Compresses large JPEG/PNG images in-browser up to 1280px like Android MediaUploadManager.
 */
export async function compressImageIfNeeded(file) {
  const mime = (file?.type || '').toLowerCase();
  if (mime === 'image/gif' || file.size < 450 * 1024) return file;

  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      const maxDim = 1280;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(file);
            return;
          }
          const base = file.name.replace(/\.[^.]+$/, '');
          resolve(new File([blob], `${base}.jpg`, { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.84
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(file);
    };
    img.src = objUrl;
  });
}

/**
 * Converts recorded browser audio Blob into standard PCM16 WAV (audio/wav) so both
 * Supabase Storage API and Android MediaPlayer/ExoPlayer play voice notes reliably.
 */
export async function convertAudioBlobToWav(blob) {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);
    const numChannels = 1;
    const sampleRate = decoded.sampleRate;
    const channelData = decoded.getChannelData(0);
    const dataLength = channelData.length * 2;
    const buffer = new ArrayBuffer(44 + dataLength);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * 2, true);
    view.setUint16(32, numChannels * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataLength, true);

    let offset = 44;
    for (let i = 0; i < channelData.length; i++) {
      const sample = Math.max(-1, Math.min(1, channelData[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }

    return new File([buffer], `voice_${Date.now()}.wav`, { type: 'audio/wav' });
  } finally {
    audioCtx.close().catch(() => {});
  }
}

function putFileWithProgress(url, file, mimeType, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    xhr.setRequestHeader('Content-Type', mimeType);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Storage PUT failed (HTTP ${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error uploading media to storage'));
    xhr.send(file);
  });
}

export async function extractVideoMetadataAndThumbnail(file) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const objUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { URL.revokeObjectURL(objUrl); } catch {}
      resolve(result);
    };
    const captureFrame = (dur) => {
      try {
        const canvas = document.createElement('canvas');
        const vw = video.videoWidth || 480;
        const vh = video.videoHeight || 270;
        const scale = Math.min(1, 640 / Math.max(vw, vh));
        canvas.width = Math.max(1, Math.round(vw * scale));
        canvas.height = Math.max(1, Math.round(vh * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return finish({ durationSeconds: dur, thumbnailFile: null });
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            const thumbFile = blob
              ? new File([blob], 'thumb.jpg', { type: 'image/jpeg' })
              : null;
            finish({ durationSeconds: dur, thumbnailFile: thumbFile });
          },
          'image/jpeg',
          0.8
        );
      } catch {
        finish({ durationSeconds: dur, thumbnailFile: null });
      }
    };
    const timer = setTimeout(() => {
      const dur = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      if (video.readyState >= 2 && video.videoWidth > 0) {
        captureFrame(dur);
      } else {
        finish({ durationSeconds: dur, thumbnailFile: null });
      }
    }, 5000);
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.onloadeddata = () => {
      const dur = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      const seekTarget = video.duration && video.duration > 0.2 ? Math.min(0.6, video.duration / 4) : 0.05;
      if (Math.abs((video.currentTime || 0) - seekTarget) < 0.01) {
        clearTimeout(timer);
        captureFrame(dur);
      } else {
        video.currentTime = seekTarget;
      }
    };
    video.onseeked = () => {
      clearTimeout(timer);
      const dur = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      captureFrame(dur);
    };
    video.onerror = () => {
      clearTimeout(timer);
      finish({ durationSeconds: 0, thumbnailFile: null });
    };
    video.src = objUrl;
  });
}

async function uploadSingleSmallFile({ idToken, chatId, messageId, mediaType, file, mimeType, cleanFileName, onProgress }) {
  const signRes = await fetch(`${MEDIA_API_BASE_URL}/v1/media/upload-url`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      chatId,
      messageId,
      mediaType,
      fileName: cleanFileName,
      fileSizeBytes: file.size,
      mimeType,
    }),
  });

  if (signRes.ok) {
    const json = await signRes.json();
    const relPath = json.mediaUrl || `/v1/media/${chatId}/${messageId}`;
    const canonicalMediaUrl = normalizeMediaUrl(relPath);
    if (json.uploadUrl) {
      await putFileWithProgress(json.uploadUrl, file, mimeType, onProgress);
      return {
        mediaUrl: canonicalMediaUrl,
        mimeType,
        fileName: cleanFileName,
        fileSizeBytes: file.size,
      };
    }
  }

  const directRes = await fetch(`${MEDIA_API_BASE_URL}/v1/media/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': mimeType,
      'X-Chat-Id': chatId,
      'X-Message-Id': messageId,
      'X-Media-Type': mediaType,
      'X-File-Name': cleanFileName,
    },
    body: file,
  });

  if (!directRes.ok) {
    const errJson = await directRes.json().catch(() => ({}));
    throw new Error(errJson.error || `Media upload failed (HTTP ${directRes.status})`);
  }

  const directJson = await directRes.json();
  const relPath = directJson.mediaUrl || `/v1/media/${chatId}/${messageId}`;
  return {
    mediaUrl: normalizeMediaUrl(relPath),
    mimeType,
    fileName: cleanFileName,
    fileSizeBytes: file.size,
  };
}

/**
 * Uploads media of ANY size (up to 2 GB) via 3 MiB chunked streaming (`upload-init` -> `PUT chunk` -> `upload-complete`)
 * for large videos/PDFs, and single-PUT for <= 3.5 MB files. Also uploads video frame thumbnails automatically.
 */
export async function uploadMediaFile({ chatId, messageId, mediaType, file, onProgress }) {
  if (!file || file.size <= 0) throw new Error('File is empty.');
  if (file.size > MAX_MEDIA_BYTES) throw new Error('File exceeds the 2 GB limit.');

  const idToken = await getFreshIdToken();
  const mimeType = normalizeUploadMime(file, mediaType);
  const cleanFileName = (file.name || `${mediaType.toLowerCase()}_${Date.now()}`).slice(0, 120);

  let videoDurationSeconds = 0;
  let thumbnailUrl = '';
  if (mediaType === 'VIDEO') {
    const meta = await extractVideoMetadataAndThumbnail(file);
    videoDurationSeconds = meta.durationSeconds || 0;
    if (meta.thumbnailFile) {
      try {
        const thumbRes = await uploadSingleSmallFile({
          idToken,
          chatId,
          messageId: `${messageId}_thumb`,
          mediaType: 'IMAGE',
          file: meta.thumbnailFile,
          mimeType: 'image/jpeg',
          cleanFileName: `${messageId}_thumb.jpg`,
        });
        thumbnailUrl = thumbRes.mediaUrl || '';
      } catch {
        // Non-blocking thumbnail fallback
      }
    }
  }

  if (file.size <= CHUNKED_UPLOAD_THRESHOLD) {
    const smallRes = await uploadSingleSmallFile({
      idToken,
      chatId,
      messageId,
      mediaType,
      file,
      mimeType,
      cleanFileName,
      onProgress,
    });
    return { ...smallRes, durationSeconds: videoDurationSeconds, thumbnailUrl };
  }

  // Chunked Resumable Upload for > 3.5 MB files (100 MB - 1 GB+ videos & large PDFs)
  const initRes = await fetch(`${MEDIA_API_BASE_URL}/v1/media/upload-init`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      chatId,
      messageId,
      mediaType,
      fileName: cleanFileName,
      fileSizeBytes: file.size,
      mimeType,
      chunkSize: CHUNK_SIZE_BYTES,
    }),
  });
  if (!initRes.ok) {
    const errJson = await initRes.json().catch(() => ({}));
    throw new Error(errJson.error || `Failed initializing large file upload (HTTP ${initRes.status})`);
  }

  const initJson = await initRes.json();
  const chunkSize = Number(initJson.chunkSize || CHUNK_SIZE_BYTES);
  const totalChunks = Number(initJson.totalChunks || Math.ceil(file.size / chunkSize));
  const chunkBase = initJson.chunkPutBaseUrl;
  const relPath = initJson.mediaUrl || `/v1/media/${chatId}/${messageId}`;
  const canonicalMediaUrl = normalizeMediaUrl(relPath);

  let uploadedBytes = 0;
  for (let part = 0; part < totalChunks; part++) {
    const start = part * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const chunkBlob = file.slice(start, end);
    const putUrl = `${chunkBase}&part=${part}`;

    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await putFileWithProgress(putUrl, chunkBlob, 'application/octet-stream', (chunkPct) => {
          if (onProgress) {
            const overall = Math.min(99, Math.round(((uploadedBytes + (chunkBlob.size * chunkPct) / 100) / file.size) * 100));
            onProgress(overall);
          }
        });
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) throw lastErr;
    uploadedBytes += chunkBlob.size;
    if (onProgress) onProgress(Math.min(99, Math.round((uploadedBytes / file.size) * 100)));
  }

  const compRes = await fetch(`${MEDIA_API_BASE_URL}/v1/media/upload-complete`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      chatId,
      messageId,
      mediaType,
      fileName: cleanFileName,
      fileSizeBytes: file.size,
      mimeType,
      chunkSize,
      totalChunks,
    }),
  });
  if (!compRes.ok) {
    const errJson = await compRes.json().catch(() => ({}));
    throw new Error(errJson.error || `Failed finalizing uploaded file (HTTP ${compRes.status})`);
  }
  if (onProgress) onProgress(100);

  return {
    mediaUrl: canonicalMediaUrl,
    mimeType,
    fileName: cleanFileName,
    fileSizeBytes: file.size,
    durationSeconds: videoDurationSeconds,
    thumbnailUrl,
  };
}

export async function forwardMediaAccess({ sourceMediaUrl, destChatId, destMessageId }) {
  if (!sourceMediaUrl || !sourceMediaUrl.includes('/media/')) return sourceMediaUrl;
  const idToken = await getFreshIdToken();
  const res = await fetch(`${MEDIA_API_BASE_URL}/v1/media/forward`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sourceMediaUrl,
      destChatId,
      destMessageId,
    }),
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || `Forward media failed (HTTP ${res.status})`);
  }
  const data = await res.json();
  return normalizeMediaUrl(data.mediaUrl || `/v1/media/${destChatId}/${destMessageId}`);
}

export async function downloadMediaToDevice(resolvedUrl, filename = 'netchat_file') {
  const res = await fetch(resolvedUrl);
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename || 'netchat_file';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
}

export async function shareMediaOrMessage({ resolvedUrl, filename, mimeType, text, title = 'Netchat' }) {
  if (resolvedUrl && navigator.share && navigator.canShare) {
    try {
      const res = await fetch(resolvedUrl);
      if (res.ok) {
        const blob = await res.blob();
        const file = new File([blob], filename || 'netchat_media', { type: mimeType || blob.type || 'application/octet-stream' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title, text: text || undefined });
          return { method: 'files' };
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') return { method: 'cancelled' };
    }
  }
  if (navigator.share) {
    try {
      await navigator.share({ title, text: text || filename || '', url: resolvedUrl || undefined });
      return { method: 'web_share' };
    } catch (err) {
      if (err?.name === 'AbortError') return { method: 'cancelled' };
    }
  }
  if (resolvedUrl) {
    await downloadMediaToDevice(resolvedUrl, filename || 'netchat_media');
    return { method: 'downloaded' };
  }
  if (text && navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return { method: 'copied' };
  }
  return { method: 'none' };
}

/**
 * Resolves an authenticated signed download URL from Netchat's Media Proxy.
 */
export async function resolveMediaDownloadUrl(rawMediaUrl) {
  if (!rawMediaUrl) return null;
  const fullUrl = normalizeMediaUrl(rawMediaUrl);
  if (!fullUrl.includes('/v1/media/') && !fullUrl.includes('/api/media/') && !rawMediaUrl.startsWith('/')) {
    return fullUrl;
  }

  const cached = signedUrlCache.get(fullUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.url;
  }

  const idToken = await getFreshIdToken();

  const res = await fetch(fullUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    throw new Error(`Unable to fetch media (HTTP ${res.status})`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json();
    const resolved = data.downloadUrl || data.url;
    if (resolved) {
      signedUrlCache.set(fullUrl, { url: resolved, expiresAt: Date.now() + 45 * 60 * 1000 });
      return resolved;
    }
  }

  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  signedUrlCache.set(fullUrl, { url: blobUrl, expiresAt: Date.now() + 45 * 60 * 1000 });
  return blobUrl;
}

export function clearMediaDownloadCache() {
  for (const entry of signedUrlCache.values()) {
    if (entry?.url && String(entry.url).startsWith('blob:')) {
      try { URL.revokeObjectURL(entry.url); } catch {}
    }
  }
  signedUrlCache.clear();
}

export async function uploadProfileAvatar(file) {
  if (!file || file.size <= 0) throw new Error('Image file is empty.');
  const compressed = await compressImageIfNeeded(file);
  const idToken = await getFreshIdToken();
  const res = await fetch(`${MEDIA_API_BASE_URL}/v1/media/avatar`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'image/jpeg',
    },
    body: compressed,
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || `Avatar upload failed (HTTP ${res.status})`);
  }
  const data = await res.json().catch(() => ({}));
  return normalizeMediaUrl(data.avatarUrl || '/v1/media/avatar');
}

export function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
