import {
  buildPdfFromImages,
  generateDefaultPdfName,
  renderScanPreviewDataUrl,
} from './pdfService.js';
import { getVaultTotalBytes } from './vaultService.js';
import { formatFileSize, resolveMediaDownloadUrl, downloadMediaToDevice, shareMediaOrMessage } from './mediaService.js';

function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Photos-to-PDF Studio + Media Preview Sheet on Web image pick/drop.
 */
export async function openMediaSendStudioModal({
  files,
  targetConv,
  openAppModal,
  closeAppModal,
  showToast,
  onSendPhotos,
  onSendPdf,
}) {
  const imageFiles = Array.from(files || []).filter((f) => f && String(f.type || '').startsWith('image/'));
  if (!imageFiles.length || !targetConv) return;

  let mode = imageFiles.length > 1 ? 'pdf' : 'photos';
  let cleanScan = false;
  let customName = '';
  let pages = imageFiles.map((file, idx) => ({
    id: `pg_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    file,
    previewOrig: '',
    previewScan: '',
  }));

  const refreshPreviews = async () => {
    for (const pg of pages) {
      if (!pg.previewOrig) {
        pg.previewOrig = await renderScanPreviewDataUrl(pg.file, false).catch(() => '');
      }
      if (cleanScan && !pg.previewScan) {
        pg.previewScan = await renderScanPreviewDataUrl(pg.file, true).catch(() => pg.previewOrig);
      }
    }
  };

  await refreshPreviews();
  const defaultPlaceholder = generateDefaultPdfName();

  const renderModal = async () => {
    const isPdf = mode === 'pdf';
    const listHtml = pages
      .map((pg, idx) => {
        const thumb = cleanScan && pg.previewScan ? pg.previewScan : pg.previewOrig;
        return `
          <div class="nc-studio-item" data-pg-idx="${idx}">
            ${thumb ? `<img src="${thumb}" class="nc-studio-thumb" alt="Page ${idx + 1}">` : '<div class="nc-studio-thumb"></div>'}
            <div style="flex:1;min-width:0;">
              <div style="font-size:13px;font-weight:700;color:var(--nc-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                Page ${idx + 1} • ${esc(pg.file.name || `photo_${idx + 1}.jpg`)}
              </div>
              <div style="font-size:11.5px;color:var(--nc-text-dim);">
                ${formatFileSize(pg.file.size)}${isPdf && cleanScan ? ' • Clean Scan' : ''}
              </div>
            </div>
            <div style="display:flex;gap:4px;flex-shrink:0;">
              <button type="button" class="nc-icon-btn studio-up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} title="Move Up" style="width:28px;height:28px;">↑</button>
              <button type="button" class="nc-icon-btn studio-down" data-idx="${idx}" ${idx === pages.length - 1 ? 'disabled' : ''} title="Move Down" style="width:28px;height:28px;">↓</button>
              <button type="button" class="nc-icon-btn studio-del" data-idx="${idx}" title="Remove" style="width:28px;height:28px;color:var(--nc-error);">✕</button>
            </div>
          </div>`;
      })
      .join('');

    openAppModal(`
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">
        <div>
          <h3 style="margin:0;">Media Send Studio</h3>
          <div style="font-size:12px;color:var(--nc-text-dim);">To ${esc(targetConv.name)} • ${pages.length} photo${pages.length === 1 ? '' : 's'}</div>
        </div>
        <button type="button" id="studioAddMoreBtn" class="nc-btn-secondary" style="height:32px;padding:0 10px;font-size:12px;">+ Add Photos</button>
      </div>
      <input type="file" id="studioExtraFileInput" accept="image/*" multiple hidden>

      <div class="nc-studio-seg">
        <button type="button" id="studioModePhotos" class="nc-studio-seg-btn ${!isPdf ? 'active' : ''}">Photos (As-Is)</button>
        <button type="button" id="studioModePdf" class="nc-studio-seg-btn ${isPdf ? 'active' : ''}">Convert to PDF</button>
      </div>

      <div class="nc-studio-list">${listHtml}</div>

      ${isPdf ? `
        <div style="display:flex;flex-direction:column;gap:10px;padding:10px 12px;border-radius:14px;background:rgba(139,92,246,0.06);margin-bottom:12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <div>
              <div style="font-size:13px;font-weight:700;color:var(--nc-text);">Clean Scan Filter</div>
              <div style="font-size:11.5px;color:var(--nc-text-dim);">High-contrast grayscale document enhancement</div>
            </div>
            <button type="button" id="studioScanToggle" class="nc-switch ${cleanScan ? 'on' : ''}" aria-pressed="${cleanScan}"></button>
          </div>
          <div>
            <label for="studioPdfNameInput" style="display:block;font-size:11.5px;font-weight:700;color:var(--nc-purple);margin-bottom:4px;">PDF File Name (optional)</label>
            <input type="text" id="studioPdfNameInput" class="nc-input" value="${esc(customName)}" placeholder="${esc(defaultPlaceholder)}">
          </div>
        </div>
      ` : ''}

      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
        <button type="button" id="studioSendConfirmBtn" class="nc-btn-primary" style="height:38px;">
          ${isPdf ? `Create &amp; Send PDF (${pages.length}p)` : `Send Photo${pages.length === 1 ? '' : 's'} (${pages.length})`}
        </button>
      </div>
    `);

    document.getElementById('studioModePhotos')?.addEventListener('click', () => {
      mode = 'photos';
      renderModal();
    });
    document.getElementById('studioModePdf')?.addEventListener('click', () => {
      mode = 'pdf';
      renderModal();
    });
    document.getElementById('studioPdfNameInput')?.addEventListener('input', (e) => {
      customName = e.target.value;
    });
    document.getElementById('studioScanToggle')?.addEventListener('click', async () => {
      cleanScan = !cleanScan;
      await refreshPreviews();
      renderModal();
    });

    const extraInput = document.getElementById('studioExtraFileInput');
    document.getElementById('studioAddMoreBtn')?.addEventListener('click', () => extraInput?.click());
    extraInput?.addEventListener('change', async (e) => {
      const added = Array.from(e.target.files || []).filter((f) => String(f.type || '').startsWith('image/'));
      for (const f of added) {
        pages.push({
          id: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          file: f,
          previewOrig: '',
          previewScan: '',
        });
      }
      await refreshPreviews();
      renderModal();
    });

    document.querySelectorAll('.studio-up').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        if (i > 0) {
          [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]];
          renderModal();
        }
      });
    });
    document.querySelectorAll('.studio-down').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        if (i < pages.length - 1) {
          [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]];
          renderModal();
        }
      });
    });
    document.querySelectorAll('.studio-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        pages.splice(i, 1);
        if (!pages.length) closeAppModal();
        else renderModal();
      });
    });

    const confirmBtn = document.getElementById('studioSendConfirmBtn');
    confirmBtn?.addEventListener('click', async () => {
      if (!pages.length) return;
      confirmBtn.disabled = true;
      confirmBtn.textContent = isPdf ? 'Building PDF...' : 'Sending...';
      try {
        const orderedFiles = pages.map((p) => p.file);
        if (isPdf) {
          const pdfFile = await buildPdfFromImages(orderedFiles, {
            cleanScan,
            fileName: customName.trim() || defaultPlaceholder,
          });
          closeAppModal();
          await onSendPdf(pdfFile);
        } else {
          closeAppModal();
          await onSendPhotos(orderedFiles);
        }
      } catch (err) {
        showToast(err?.message || 'Failed preparing media');
        confirmBtn.disabled = false;
        confirmBtn.textContent = isPdf ? 'Retry PDF' : 'Retry Send';
      }
    });
  };

  renderModal();
}

/**
 * 1-Command AI Writer modal -> inserts editable draft into composer textarea (never auto-sends).
 */
export function openAiWriterModal({
  targetInputEl,
  conv,
  currentUser,
  userDocProfile,
  recentMessages = [],
  openAppModal,
  closeAppModal,
  showToast,
}) {
  if (!conv || !targetInputEl) return;

  const presets = [
    'Sir ko kal bukhar ki chhutti ka formal English message likho',
    'Customer ko ₹2500 payment reminder bhejne ka polite message banao',
    'Meeting 30 min delay karne ka polite message likho',
    'Respectful follow-up message in Hindi/English',
  ];

  openAppModal(`
    <h3 style="margin-bottom:4px;">✨ AI Write Draft Composer</h3>
    <p style="font-size:12.5px;color:var(--nc-text-dim);margin-bottom:10px;">
      Tell Netchat what to write for <strong>${esc(conv.name)}</strong>. The draft goes into your editable message box before sending.
    </p>
    <div style="display:flex;gap:8px;margin-bottom:10px;">
      <input type="text" id="aiWriterPromptInput" class="nc-input" placeholder="e.g. Sir ko kal leave ka formal message likho">
      <button type="button" id="aiWriterMicBtn" class="nc-icon-btn" title="Dictate Prompt" style="width:42px;height:42px;flex-shrink:0;">
        <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
        </svg>
      </button>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;">
      ${presets
        .map((p) => `<button type="button" class="nc-voice-chip ai-writer-preset" data-prompt="${esc(p)}" style="font-size:11px;text-align:left;">${esc(p)}</button>`)
        .join('')}
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button type="button" id="closeAppModalBtn" class="nc-btn-secondary">Cancel</button>
      <button type="button" id="aiWriterGenerateBtn" class="nc-btn-primary" style="height:38px;">Generate Draft</button>
    </div>
  `);

  const promptEl = document.getElementById('aiWriterPromptInput');
  promptEl?.focus();

  document.querySelectorAll('.ai-writer-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (promptEl) promptEl.value = btn.dataset.prompt || '';
      promptEl?.focus();
    });
  });

  document.getElementById('aiWriterMicBtn')?.addEventListener('click', () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      showToast('Voice dictation is unavailable in this browser');
      return;
    }
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    const micBtn = document.getElementById('aiWriterMicBtn');
    if (micBtn) micBtn.style.color = '#DC2626';
    rec.onresult = (ev) => {
      const txt = ev.results?.[0]?.[0]?.transcript || '';
      if (promptEl && txt) promptEl.value = txt.trim();
    };
    rec.onend = () => {
      if (micBtn) micBtn.style.color = '';
    };
    rec.onerror = () => {
      if (micBtn) micBtn.style.color = '';
    };
    rec.start();
  });

  const generateDraft = async () => {
    const prompt = (promptEl?.value || '').trim();
    if (!prompt) {
      showToast('Enter or dictate a short writing instruction');
      return;
    }
    const genBtn = document.getElementById('aiWriterGenerateBtn');
    if (genBtn) {
      genBtn.disabled = true;
      genBtn.textContent = 'Writing...';
    }
    try {
      const token = await currentUser?.getIdToken?.();
      const bodyStr = JSON.stringify({
        prompt,
        recipientName: conv.name || '',
        senderProfile: {
          displayName: userDocProfile?.displayName || currentUser?.displayName || '',
          email: currentUser?.email || '',
          bio: userDocProfile?.bio || '',
        },
        recentMessages: (recentMessages || []).slice(-6).map((m) => ({
          isOutgoing: m.senderId === currentUser?.uid,
          sender: m.senderName || conv.name || '',
          text: m.text || '',
        })),
      });
      let draft = '';
      for (const ep of [
        'https://netchat-media-api.netchat-media-api.workers.dev/v1/ai/compose-draft',
        '/api/netchat-media/v1/ai/compose-draft',
      ]) {
        try {
          const r = await fetch(ep, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: bodyStr,
          });
          if (r.ok) {
            const j = await r.json();
            if (j?.draft) {
              draft = j.draft;
              break;
            }
          }
        } catch { }
      }
      if (!draft) throw new Error('Could not generate draft right now.');
      closeAppModal();
      targetInputEl.value = draft;
      targetInputEl.style.height = 'auto';
      targetInputEl.style.height = `${Math.min(140, targetInputEl.scrollHeight)}px`;
      targetInputEl.focus();
      showToast('✨ Draft inserted — review & edit before sending');
    } catch (err) {
      showToast(err?.message || 'AI Writer failed');
      if (genBtn) {
        genBtn.disabled = false;
        genBtn.textContent = 'Generate Draft';
      }
    }
  };

  document.getElementById('aiWriterGenerateBtn')?.addEventListener('click', generateDraft);
  promptEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      generateDraft();
    }
  });
}

/**
 * Renders the Permanent Cloud Vault tab inside the sidebar host.
 */
export function renderVaultTabView(
  host,
  {
    items = [],
    vaultFilter = 'all',
    vaultQuery = '',
    selectMode = false,
    selectedIds = new Set(),
    resolvedMediaUrls,
    showToast,
    onBack,
    onFilterChange,
    onSearchChange,
    onToggleSelectMode,
    onToggleItemSelect,
    onForwardItem,
    onDeleteItem,
    onDeleteSelected,
  }
) {
  const totalBytes = getVaultTotalBytes(items);
  const q = vaultQuery.trim().toLowerCase();
  const filtered = (items || []).filter((item) => {
    const isPdf = (item.fileName || '').toLowerCase().endsWith('.pdf') || (item.mimeType || '').includes('pdf');
    if (vaultFilter === 'pdf' && !isPdf) return false;
    if (vaultFilter === 'docs' && isPdf) return false;
    if (!q) return true;
    return (
      (item.fileName || '').toLowerCase().includes(q) ||
      (item.chatName || '').toLowerCase().includes(q) ||
      (item.senderName || '').toLowerCase().includes(q)
    );
  });

  const listHtml = !filtered.length
    ? `
      <div class="nc-empty-state">
        <div class="nc-empty-icon-circle" style="background:rgba(139,92,246,0.14);color:var(--nc-purple);">
          <svg width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 12h8"/><path d="M12 8v8"/>
          </svg>
        </div>
        <h3>${q ? 'No Matching Documents' : 'Your Vault is Ready'}</h3>
        <p>${q ? `Nothing matched "${esc(vaultQuery)}".` : 'All PDFs & documents sent or received in chats—even in 24h Auto-Delete chats—are permanently archived here.'}</p>
      </div>`
    : `<div class="nc-scroll-body">${filtered
        .map((item) => {
          const isPdf = (item.fileName || '').toLowerCase().endsWith('.pdf') || (item.mimeType || '').includes('pdf');
          const checked = selectedIds.has(item.id);
          const dLabel = item.createdAt ? new Date(item.createdAt).toLocaleDateString() : '';
          return `
            <div class="nc-glass-card nc-vault-card">
              ${selectMode ? `<input type="checkbox" class="vault-sel-cb" data-id="${esc(item.id)}" ${checked ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--nc-purple);">` : ''}
              <div class="nc-doc-type-badge" style="background:${isPdf ? '#EF4444' : '#8B5CF6'};">${isPdf ? 'PDF' : 'DOC'}</div>
              <div style="flex:1;min-width:0;">
                <div style="font-size:13.5px;font-weight:700;color:var(--nc-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(item.fileName || 'Document')}</div>
                <div style="font-size:11.5px;color:var(--nc-text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${esc(item.chatName || item.senderName || 'Chat')} • ${formatFileSize(item.fileSizeBytes)} • ${esc(dLabel)}
                </div>
              </div>
              <div style="display:flex;gap:4px;flex-shrink:0;">
                <button type="button" class="nc-icon-btn vault-open-btn" data-id="${esc(item.id)}" title="Open / Preview" style="width:30px;height:30px;">↗</button>
                <button type="button" class="nc-icon-btn vault-fwd-btn" data-id="${esc(item.id)}" title="Forward" style="width:30px;height:30px;">↪</button>
                <button type="button" class="nc-icon-btn vault-share-btn" data-id="${esc(item.id)}" title="Share" style="width:30px;height:30px;">⤴</button>
                <button type="button" class="nc-icon-btn vault-del-btn" data-id="${esc(item.id)}" title="Delete from Vault" style="width:30px;height:30px;color:var(--nc-error);">🗑</button>
              </div>
            </div>`;
        })
        .join('')}</div>`;

  host.innerHTML = `
    <div class="nc-screen-stack">
      <div class="nc-screen-header">
        <div class="nc-screen-header-left">
          <button type="button" id="outboxBackBtn" class="nc-header-icon-btn" title="Back">
            <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <polyline points="15 18 9 12 15 6"/><line x1="9" y1="12" x2="21" y2="12"/>
            </svg>
          </button>
          <div>
            <h2 style="margin:0;">Permanent Vault</h2>
            <div style="font-size:11px;font-weight:700;color:var(--nc-purple);">${items.length} file${items.length === 1 ? '' : 's'} • ${formatFileSize(totalBytes)}</div>
          </div>
        </div>
        <div style="display:flex;gap:6px;">
          ${selectMode && selectedIds.size > 0 ? `<button type="button" id="vaultDelSelBtn" class="nc-btn-secondary" style="height:32px;padding:0 10px;font-size:11.5px;color:var(--nc-error);">Delete (${selectedIds.size})</button>` : ''}
          <button type="button" id="vaultSelectToggleBtn" class="nc-btn-secondary" style="height:32px;padding:0 10px;font-size:11.5px;">${selectMode ? 'Done' : 'Select'}</button>
        </div>
      </div>

      <div style="padding:0 14px 8px;">
        <input type="search" id="vaultSearchInput" class="nc-input" value="${esc(vaultQuery)}" placeholder="Search PDFs, documents, contacts...">
      </div>

      <div class="nc-filter-tabs no-top">
        <button type="button" class="nc-tab-pill ${vaultFilter === 'all' ? 'active' : ''}" data-v-filter="all">All (${items.length})</button>
        <button type="button" class="nc-tab-pill ${vaultFilter === 'pdf' ? 'active' : ''}" data-v-filter="pdf">PDFs</button>
        <button type="button" class="nc-tab-pill ${vaultFilter === 'docs' ? 'active' : ''}" data-v-filter="docs">Documents</button>
      </div>

      ${listHtml}
    </div>
  `;

  document.getElementById('outboxBackBtn')?.addEventListener('click', onBack);
  document.getElementById('vaultSelectToggleBtn')?.addEventListener('click', onToggleSelectMode);
  document.getElementById('vaultDelSelBtn')?.addEventListener('click', onDeleteSelected);
  document.getElementById('vaultSearchInput')?.addEventListener('input', (e) => onSearchChange(e.target.value));
  host.querySelectorAll('[data-v-filter]').forEach((btn) => {
    btn.addEventListener('click', () => onFilterChange(btn.dataset.vFilter || 'all'));
  });
  host.querySelectorAll('.vault-sel-cb').forEach((cb) => {
    cb.addEventListener('change', () => onToggleItemSelect(cb.dataset.id));
  });
  const byId = new Map(items.map((x) => [x.id, x]));
  const getUrl = async (item) => {
    if (!item?.mediaUrl) throw new Error('File URL unavailable');
    const cached = resolvedMediaUrls.get(item.messageId || item.id);
    if (cached) return cached;
    const url = await resolveMediaDownloadUrl(item.mediaUrl);
    if (url) resolvedMediaUrls.set(item.messageId || item.id, url);
    return url;
  };
  host.querySelectorAll('.vault-open-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = byId.get(btn.dataset.id);
      if (!item) return;
      try {
        const url = await getUrl(item);
        window.open(url, '_blank', 'noopener');
      } catch (e) {
        showToast(e?.message || 'Could not open file');
      }
    });
  });
  host.querySelectorAll('.vault-fwd-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = byId.get(btn.dataset.id);
      if (item) onForwardItem(item);
    });
  });
  host.querySelectorAll('.vault-share-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = byId.get(btn.dataset.id);
      if (!item) return;
      try {
        const url = await getUrl(item);
        await shareMediaOrMessage({ resolvedUrl: url, filename: item.fileName, mimeType: item.mimeType });
      } catch {
        try {
          const url = await getUrl(item);
          await downloadMediaToDevice(url, item.fileName);
        } catch (e) {
          showToast(e?.message || 'Share failed');
        }
      }
    });
  });
  host.querySelectorAll('.vault-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = byId.get(btn.dataset.id);
      if (item) onDeleteItem(item);
    });
  });
}
