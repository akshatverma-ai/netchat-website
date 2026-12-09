/**
 * Zero-dependency browser PDF studio: converts 1+ ordered images into a compressed,
 * crisp multi-page PDF 1.4 document with optional Clean Scan grayscale enhancement.
 */

export function generateDefaultPdfName(prefix = 'Netchat_Doc') {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `${prefix}_${stamp}.pdf`;
}

export function sanitizePdfFilename(raw = '') {
  const clean = String(raw || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_');
  if (!clean) return generateDefaultPdfName();
  return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(new Error(`Could not decode image: ${file?.name || 'image'}`));
    };
    img.src = objUrl;
  });
}

function applyCleanScanFilter(ctx, width, height) {
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;
  const contrast = 1.45;
  const bias = 12;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    let val = (lum - 128) * contrast + 128 + bias;
    if (val > 232) val = 255;
    else if (val < 36) val = 18;
    val = Math.max(0, Math.min(255, Math.round(val)));
    d[i] = val;
    d[i + 1] = val;
    d[i + 2] = val;
  }
  ctx.putImageData(imgData, 0, 0);
}

async function renderImageToCanvasBytes(file, { cleanScan = false, maxDim = 1500, quality = 0.82 } = {}) {
  const img = await loadImageElement(file);
  let width = img.naturalWidth || img.width || 800;
  let height = img.naturalHeight || img.height || 1000;
  if (width > maxDim || height > maxDim) {
    if (width >= height) {
      height = Math.max(1, Math.round((height * maxDim) / width));
      width = maxDim;
    } else {
      width = Math.max(1, Math.round((width * maxDim) / height));
      height = maxDim;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: cleanScan });
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  if (cleanScan) {
    applyCleanScanFilter(ctx, width, height);
  }
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
  const ab = await blob.arrayBuffer();
  return {
    jpegBytes: new Uint8Array(ab),
    width,
    height,
    dataUrl: canvas.toDataURL('image/jpeg', 0.65),
  };
}

export async function renderScanPreviewDataUrl(file, cleanScan = false) {
  const rendered = await renderImageToCanvasBytes(file, { cleanScan, maxDim: 420, quality: 0.72 });
  return rendered.dataUrl;
}

/**
 * Generates a real compressed multi-page PDF 1.4 File object embedding each page as DCTDecode JPEG.
 */
export async function buildPdfFromImages(files, { cleanScan = false, fileName = '' } = {}) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  if (!list.length) throw new Error('Select at least one photo to convert to PDF.');

  const enc = new TextEncoder();
  const parts = [];
  let offset = 0;
  const pushBytes = (u8) => {
    parts.push(u8);
    offset += u8.length;
  };
  const pushStr = (s) => pushBytes(enc.encode(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const offsets = [0]; // 1-indexed object offsets stored at idx = objNum
  const startObj = (objNum) => {
    offsets[objNum] = offset;
    pushStr(`${objNum} 0 obj\n`);
  };

  // Pre-render all images
  const renderedPages = [];
  for (const file of list) {
    renderedPages.push(await renderImageToCanvasBytes(file, { cleanScan, maxDim: 1500, quality: 0.80 }));
  }

  // Object allocation:
  // 1: Catalog, 2: Pages
  // For page i (0..N-1): Page = 3 + i*3, Content = 4 + i*3, Image XObject = 5 + i*3
  const pageCount = renderedPages.length;
  const pageObjNums = renderedPages.map((_, i) => 3 + i * 3);

  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`);

  for (let i = 0; i < pageCount; i++) {
    const pg = renderedPages[i];
    const pageNum = 3 + i * 3;
    const contentNum = 4 + i * 3;
    const imgNum = 5 + i * 3;

    // Fit onto standard A4 portrait (595 x 842 pt) or landscape if image is wider
    const isLandscape = pg.width > pg.height * 1.15;
    const pageW = isLandscape ? 842 : 595;
    const pageH = isLandscape ? 595 : 842;
    const margin = 18;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const scale = Math.min(availW / pg.width, availH / pg.height);
    const drawW = (pg.width * scale).toFixed(2);
    const drawH = (pg.height * scale).toFixed(2);
    const drawX = ((pageW - Number(drawW)) / 2).toFixed(2);
    const drawY = ((pageH - Number(drawH)) / 2).toFixed(2);

    const streamStr = `q\n${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm\n/Im0 Do\nQ\n`;
    const streamBytes = enc.encode(streamStr);

    startObj(pageNum);
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      `/Resources << /XObject << /Im0 ${imgNum} 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`
    );

    startObj(contentNum);
    pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('\nendstream\nendobj\n');

    startObj(imgNum);
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpegBytes.length} >>\nstream\n`
    );
    pushBytes(pg.jpegBytes);
    pushStr('\nendstream\nendobj\n');
  }

  const totalObjs = 2 + pageCount * 3;
  const xrefOffset = offset;
  pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
  for (let n = 1; n <= totalObjs; n++) {
    const offStr = String(offsets[n] || 0).padStart(10, '0');
    pushStr(`${offStr} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const blob = new Blob(parts, { type: 'application/pdf' });
  const finalName = sanitizePdfFilename(fileName);
  return new File([blob], finalName, { type: 'application/pdf' });
}

/**
 * Renders formatted multi-line text (Applications / Letters, English or Devanagari Hindi) onto crisp A4 PDF pages.
 */
export async function buildPdfFromText({ title = 'Application / Letter', bodyText = '', fileName = '' } = {}) {
  const cleanBody = String(bodyText || '').replace(/\r\n/g, '\n').trim();
  if (!cleanBody) throw new Error('Application text is empty.');

  const pageW = 1240;
  const pageH = 1754;
  const marginX = 96;
  const maxTextWidth = pageW - marginX * 2;
  const lineHeight = 42;

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = pageW;
  measureCanvas.height = pageH;
  const mctx = measureCanvas.getContext('2d');
  mctx.font = '27px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  const wrappedLines = [];
  for (const para of cleanBody.split('\n')) {
    const trimmed = para.trimEnd();
    if (!trimmed) {
      wrappedLines.push('');
      continue;
    }
    let current = '';
    for (const word of trimmed.split(/\s+/)) {
      const cand = current ? `${current} ${word}` : word;
      if (mctx.measureText(cand).width <= maxTextWidth) {
        current = cand;
      } else {
        if (current) wrappedLines.push(current);
        current = word;
      }
    }
    if (current) wrappedLines.push(current);
  }

  const linesPerPage = 32;
  const pageChunks = [];
  for (let i = 0; i < wrappedLines.length; i += linesPerPage) {
    pageChunks.push(wrappedLines.slice(i, i + linesPerPage));
  }
  if (!pageChunks.length) pageChunks.push(['']);

  const enc = new TextEncoder();
  const parts = [];
  let offset = 0;
  const pushBytes = (u8) => {
    parts.push(u8);
    offset += u8.length;
  };
  const pushStr = (s) => pushBytes(enc.encode(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');
  const offsets = [0];
  const startObj = (objNum) => {
    offsets[objNum] = offset;
    pushStr(`${objNum} 0 obj\n`);
  };

  const renderedPages = [];
  for (let p = 0; p < pageChunks.length; p++) {
    const canvas = document.createElement('canvas');
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageW, pageH);

    let y = 110;
    if (p === 0 && title) {
      ctx.fillStyle = '#6D28D9';
      ctx.font = 'bold 24px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      ctx.fillText(String(title).slice(0, 64), marginX, y);
      y += 18;
      ctx.strokeStyle = '#DDD6FE';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(marginX, y);
      ctx.lineTo(pageW - marginX, y);
      ctx.stroke();
      y += 56;
    }

    ctx.fillStyle = '#1E293B';
    ctx.font = '27px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    for (const line of pageChunks[p]) {
      if (line) ctx.fillText(line, marginX, y);
      y += lineHeight;
    }
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.88));
    renderedPages.push({
      jpegBytes: new Uint8Array(await blob.arrayBuffer()),
      width: pageW,
      height: pageH,
    });
  }

  const pageCount = renderedPages.length;
  const pageObjNums = renderedPages.map((_, i) => 3 + i * 3);
  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`);

  for (let i = 0; i < pageCount; i++) {
    const pg = renderedPages[i];
    const pageNum = 3 + i * 3;
    const contentNum = 4 + i * 3;
    const imgNum = 5 + i * 3;
    const streamStr = `q\n595.00 0 0 842.00 0.00 0.00 cm\n/Im0 Do\nQ\n`;
    const streamBytes = enc.encode(streamStr);

    startObj(pageNum);
    pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${imgNum} 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`);
    startObj(contentNum);
    pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('\nendstream\nendobj\n');
    startObj(imgNum);
    pushStr(`<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpegBytes.length} >>\nstream\n`);
    pushBytes(pg.jpegBytes);
    pushStr('\nendstream\nendobj\n');
  }

  const totalObjs = 2 + pageCount * 3;
  const xrefOffset = offset;
  pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
  for (let n = 1; n <= totalObjs; n++) {
    pushStr(`${String(offsets[n] || 0).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const subjectLine = cleanBody.split('\n').find((l) => /^subject\s*:/i.test(l.trim())) || title || 'Letter';
  const autoName = `Application_${subjectLine.replace(/^subject\s*:\s*/i, '').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_').slice(0, 40) || 'Letter'}.pdf`;
  return new File([new Blob(parts, { type: 'application/pdf' })], sanitizePdfFilename(fileName || autoName), { type: 'application/pdf' });
}
