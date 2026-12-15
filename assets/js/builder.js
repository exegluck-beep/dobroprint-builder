/**
 * DoorPrint — Gang Sheet Builder
 * Chunked upload: files upload one-by-one immediately, order sends only metadata
 */

(function () {
  'use strict';

  const CFG = window.PRINT_CONFIG;
  const SHEET_W = CFG.sheetWidthCm;
  const PX_PER_CM = 96 / 2.54;
  const PX_PER_CM_PRINT = 300 / 2.54;
  const GAP_CM = 0.3;

  // UI error display
  const uploadErrorsEl = document.getElementById('uploadErrors');
  function showError(msg) {
    if (uploadErrorsEl) {
      uploadErrorsEl.innerHTML = `<div class="upload-error">${msg}</div>`;
      uploadErrorsEl.classList.add('upload-errors--visible');
      uploadErrorsEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
  function clearErrors() {
    if (uploadErrorsEl) {
      uploadErrorsEl.innerHTML = '';
      uploadErrorsEl.classList.remove('upload-errors--visible');
    }
  }

  // State
  let images = [];
  let nextId = 0;
  let zoom = 1;
  let panX = 0, panY = 0;
  let isPanning = false;
  let panStart = { x: 0, y: 0 };

  // DOM
  const dropZone     = document.getElementById('dropZone');
  const fileInput     = document.getElementById('fileInput');
  const imageList     = document.getElementById('imageList');
  const canvas        = document.getElementById('sheetCanvas');
  const ctx           = canvas.getContext('2d');
  const canvasEmpty   = document.getElementById('canvasEmpty');
  const canvasArea    = document.getElementById('canvasArea');
  const artboard      = document.getElementById('artboard');
  const artboardLabel = document.getElementById('artboardLabel');
  const totalPriceEl  = document.getElementById('totalPrice');
  const sheetMetaEl   = document.getElementById('sheetMeta');
  const layerCount    = document.getElementById('layerCount');
  const clearAllBtn   = document.getElementById('clearAll');
  const orderBtn      = document.getElementById('orderBtn');
  const orderOverlay  = document.getElementById('orderOverlay');
  const orderModal    = document.getElementById('orderModal');
  const modalClose    = document.getElementById('modalClose');
  const orderForm     = document.getElementById('orderForm');
  const orderSummary  = document.getElementById('orderSummary');
  const orderStatus   = document.getElementById('orderStatus');
  const zoomInBtn     = document.getElementById('zoomIn');
  const zoomOutBtn    = document.getElementById('zoomOut');
  const zoomLevelEl   = document.getElementById('zoomLevel');
  const zoomFitBtn    = document.getElementById('zoomFit');
  const zoomRealBtn   = document.getElementById('zoomReal');
  const undoBtn       = document.getElementById('undoBtn');
  const redoBtn       = document.getElementById('redoBtn');
  const exportBtn     = document.getElementById('exportBtn');

  // ── Undo / Redo ──
  let undoStack = [];
  let redoStack = [];
  const MAX_UNDO = 50;
  let savingState = false;

  function saveState() {
    if (savingState) return;
    savingState = true;
    undoStack.push(JSON.stringify(images.map(i => ({ ...i }))));
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack = [];
    savingState = false;
  }

  function undo() {
    if (undoStack.length > 1) {
      redoStack.push(undoStack.pop());
      const prev = JSON.parse(undoStack.pop());
      images = prev.map(i => ({ ...i }));
      renderAll();
    }
  }

  function redo() {
    if (redoStack.length > 0) {
      undoStack.push(redoStack.pop());
      const next = JSON.parse(undoStack.pop());
      images = next.map(i => ({ ...i }));
      renderAll();
    }
  }

  function renderAll() {
    renderList();
    renderCanvas();
    fitToView();
    saveState();
  }

  // ── File Upload (chunked — one at a time) ──
  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drop-zone--active'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drop-zone--active'));
  dropZone.addEventListener('drop', (e) => { e.preventDefault(); dropZone.classList.remove('drop-zone--active'); handleFiles(e.dataTransfer.files); });
  fileInput.addEventListener('change', () => { handleFiles(fileInput.files); fileInput.value = ''; });

  canvasArea.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drop-zone--active'); });
  canvasArea.addEventListener('dragleave', () => dropZone.classList.remove('drop-zone--active'));
  canvasArea.addEventListener('drop', (e) => { e.preventDefault(); dropZone.classList.remove('drop-zone--active'); handleFiles(e.dataTransfer.files); });

  function handleFiles(files) {
    clearErrors();
    Array.from(files).forEach(file => {
      if (!file.type.startsWith('image/png')) {
        showError(`Неверный формат: ${file.name}. Только PNG.`);
        return;
      }
      if (file.size > CFG.maxFileSize) {
        showError(`Файл слишком большой (${file.name}). Макс. ${Math.round(CFG.maxFileSize / 1024 / 1024)}MB.`);
        return;
      }
      if (typeof ymGoal === 'function') ymGoal('builder_upload', { file: file.name });
      addImage(file);
    });
  }

  function addImage(file) {
    const id = nextId++;
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const hasTrans = checkTransparency(img);

        let wCm = Math.min(SHEET_W, Math.round(img.naturalWidth / (CFG.preferredDpi / 2.54)));
        if (wCm < 1) wCm = 5;
        if (wCm > SHEET_W) wCm = SHEET_W;
        const ratio = img.naturalHeight / img.naturalWidth;
        let hCm = Math.round(wCm * ratio);
        if (hCm < 1) hCm = 1;

        const item = {
          id, file, img, name: file.name,
          wCm, hCm, qty: 1,
          rotation: 0,
          flipH: false,
          flipV: false,
          naturalW: img.naturalWidth, naturalH: img.naturalHeight,
          fileId: null,
          uploadState: 'uploading',
          uploadProgress: 0,
          hasTransparency: hasTrans,
        };
        images.push(item);
        renderList();
        renderCanvas();
        fitToView();

        uploadFile(item);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  function checkTransparency(img) {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const cctx = c.getContext('2d');
    cctx.drawImage(img, 0, 0);
    const data = cctx.getImageData(0, 0, img.naturalWidth, img.naturalHeight).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true;
    }
    return false;
  }

  function uploadFile(item) {
    // Local demo mode: no server available — mark file as uploaded instantly
    item.fileId = 'local-' + item.id;
    item.uploadState = 'done';
    item.uploadProgress = 100;
    updateItemProgress(item);
    updateOrderBtn();
  }

  function retryUpload(id) {
    const item = images.find(i => i.id === id);
    if (!item) return;
    item.uploadState = 'uploading';
    item.uploadProgress = 0;
    item.uploadError = null;
    renderList();
    uploadFile(item);
  }

  function updateItemProgress(item) {
    const el = document.querySelector(`.image-item[data-id="${item.id}"]`);
    if (!el) return;
    const bar = el.querySelector('.upload-progress__fill');
    const status = el.querySelector('.upload-status');
    if (bar) bar.style.width = item.uploadProgress + '%';
    if (status) {
      if (item.uploadState === 'done') {
        status.className = 'upload-status upload-status--done';
        status.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>';
      } else if (item.uploadState === 'error') {
        status.className = 'upload-status upload-status--error';
        status.textContent = '!';
        status.title = item.uploadError || 'Error';
      }
    }
  }

  function allUploaded() {
    return images.length > 0 && images.every(i => i.uploadState === 'done');
  }

  function updateOrderBtn() {
    const ready = allUploaded();
    orderBtn.disabled = !ready;
    if (images.length > 0 && !ready) {
      const uploading = images.filter(i => i.uploadState === 'uploading').length;
      const errors = images.filter(i => i.uploadState === 'error').length;
      if (errors > 0) {
        orderBtn.title = `${errors} файл(ов) с ошибкой загрузки`;
      } else if (uploading > 0) {
        orderBtn.title = `Загрузка файлов... (${uploading})`;
      }
    } else {
      orderBtn.title = '';
    }
  }

  // ── Image List ──
  function renderList() {
    const emptyEl = document.querySelector('.image-list__empty');
    if (emptyEl) emptyEl.style.display = images.length === 0 ? 'block' : 'none';
    imageList.innerHTML = '';
    let totalItems = 0;

    images.forEach((item) => {
      totalItems += item.qty;
      const el = document.createElement('div');
      el.className = 'image-item';
      el.dataset.id = item.id;

      let statusHtml = '';
      if (item.uploadState === 'uploading') {
        statusHtml = `<div class="upload-status upload-status--uploading"></div>`;
      } else if (item.uploadState === 'done') {
        statusHtml = `<div class="upload-status upload-status--done"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg></div>`;
      } else if (item.uploadState === 'error') {
        statusHtml = `<div class="upload-status upload-status--error" title="${item.uploadError || 'Error'}">!</div>`;
      }

      let progressHtml = '';
      if (item.uploadState === 'uploading') {
        progressHtml = `<div class="upload-progress"><div class="upload-progress__fill" style="width:${item.uploadProgress}%"></div></div>`;
      } else if (item.uploadState === 'error') {
        progressHtml = `<div class="upload-error-row"><span class="upload-error-text">${item.uploadError || 'Ошибка'}</span><button type="button" class="upload-retry-btn" data-id="${item.id}" data-action="retry">Повторить</button></div>`;
      }

      let transparencyWarning = '';
      if (!item.hasTransparency) {
        transparencyWarning = `<div class="image-item__warn" title="Рекомендуется PNG с прозрачным фоном">⚠</div>`;
      }

      el.innerHTML = `
        <div class="image-item__thumb">
          <img src="${item.img.src}" alt="${item.name}">
          ${statusHtml}
          ${transparencyWarning}
        </div>
        <div class="image-item__info">
          <div class="image-item__name" title="${item.name}">${item.name.replace(/\.png$/i, '')}</div>
          <div class="image-item__dims">${item.naturalW}&times;${item.naturalH}</div>
          ${progressHtml}
          <div class="image-item__actions">
            <button type="button" class="action-btn" data-id="${item.id}" data-action="rotate" aria-label="Поворот 90°" title="Поворот 90°">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="13 6 18 12 13 18"/></polyline></svg>
            </button>
            <button type="button" class="action-btn" data-id="${item.id}" data-action="flipH" aria-label="Отзернуть по горизонтали" title="Отзернуть по горизонтали">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h14M21 12l-7 7"/></svg>
            </button>
            <button type="button" class="action-btn" data-id="${item.id}" data-action="flipV" aria-label="Отзернуть по вертикали" title="Отзернуть по вертикали">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v14M12 12l7 -7"/></svg>
            </button>
          </div>
        </div>
        <div class="image-item__size">
          <input type="number" value="${item.wCm}" min="1" max="${SHEET_W}" data-id="${item.id}" data-field="w" aria-label="Ш">
          <span>&times;</span>
          <input type="number" value="${item.hCm}" min="1" max="300" data-id="${item.id}" data-field="h" aria-label="В">
          <div class="image-item__pos">
            <label>X: <input type="number" value="${item.xPos || 0}" min="0" max="${SHEET_W}" data-id="${item.id}" data-field="x" aria-label="X"></label>
            <label>Y: <input type="number" value="${item.yPos || 0}" min="0" max="9999" data-id="${item.id}" data-field="y" aria-label="Y"></label>
          </div>
        </div>
        <div class="image-item__qty">
          <button type="button" data-id="${item.id}" data-action="dec">&minus;</button>
          <input type="number" class="image-item__qty-input" value="${item.qty}" min="1" max="999" data-id="${item.id}" data-field="qty" aria-label="Кол-во">
          <button type="button" data-id="${item.id}" data-action="inc">+</button>
        </div>
        <button class="image-item__remove" data-id="${item.id}" data-action="remove" aria-label="Удалить">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      `;
      imageList.appendChild(el);
    });

    // Events
    imageList.querySelectorAll('input[data-field]').forEach(input => {
      input.addEventListener('change', (e) => {
        const id = parseInt(e.target.dataset.id);
        const field = e.target.dataset.field;
        const item = images.find(i => i.id === id);
        if (!item) return;
        let val = parseInt(e.target.value) || 1;
        if (field === 'w') { val = Math.max(1, Math.min(SHEET_W, val)); item.wCm = val; }
        else if (field === 'h') { val = Math.max(1, Math.min(300, val)); item.hCm = val; }
        else if (field === 'qty') { val = Math.max(1, Math.min(999, val)); item.qty = val; }
        else if (field === 'x') { val = Math.max(0, Math.min(SHEET_W, val)); item.xPos = val; }
        else if (field === 'y') { val = Math.max(0, val); item.yPos = val; }
        e.target.value = val;
        if (field === 'qty') { renderList(); }
        renderCanvas();
      });
    });

    imageList.querySelectorAll('button[data-action]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const id = parseInt(e.currentTarget.dataset.id);
        const action = e.currentTarget.dataset.action;
        const item = images.find(i => i.id === id);
        if (!item) return;
        if (action === 'inc') { item.qty++; renderList(); renderCanvas(); saveState(); }
        if (action === 'dec' && item.qty > 1) { item.qty--; renderList(); renderCanvas(); saveState(); }
        if (action === 'remove') { images = images.filter(i => i.id !== id); renderList(); renderCanvas(); updateOrderBtn(); saveState(); }
        if (action === 'retry') { retryUpload(id); }
        if (action === 'rotate') {
          item.rotation = (item.rotation + 90) % 360;
          if (item.rotation === 90 || item.rotation === 270) {
            const tmp = item.wCm; item.wCm = item.hCm; item.hCm = tmp;
          }
          renderList(); renderCanvas(); saveState();
        }
        if (action === 'flipH') { item.flipH = !item.flipH; renderList(); renderCanvas(); saveState(); }
        if (action === 'flipV') { item.flipV = !item.flipV; renderList(); renderCanvas(); saveState(); }
      });
    });

    // Undo / Redo
    if (undoBtn) {
      undoBtn.disabled = undoStack.length <= 1;
      undoBtn.addEventListener('click', undo);
    }
    if (redoBtn) {
      redoBtn.disabled = redoStack.length === 0;
      redoBtn.addEventListener('click', redo);
    }

    layerCount.textContent = totalItems;
    clearAllBtn.disabled = images.length === 0;
    updateOrderBtn();
  }

  // ── Packing (shelf packing with manual coordinates) ──
  function packImages() {
    const items = [];
    images.forEach(item => { for (let q = 0; q < item.qty; q++) items.push({ ...item, _q: q }); });

    // Separate manual-positioned and auto-packed items
    const manual = items.filter(it => it.xPos !== undefined && it.yPos !== undefined);
    const auto = items.filter(it => it.xPos === undefined || it.yPos === undefined);

    // Auto-pack items using shelf algorithm
    const rows = [];
    let row = { items: [], x: 0, maxH: 0 };
    auto.sort((a, b) => b.hCm - a.hCm);

    let rowY = 0;
    auto.forEach(item => {
      if (row.x + item.wCm <= SHEET_W && row.items.length > 0) {
        row.items.push({ ...item, xPos: row.x, yPos: rowY });
        row.x += item.wCm + GAP_CM;
        row.maxH = Math.max(row.maxH, item.hCm);
      } else if (item.wCm <= SHEET_W) {
        if (row.items.length > 0) {
          rows.push(row);
          rowY += row.maxH + GAP_CM;
        }
        row = { items: [{ ...item, xPos: 0, yPos: rowY }], x: item.wCm + GAP_CM, maxH: item.hCm };
      }
    });
    if (row.items.length > 0) rows.push(row);

    // Flatten: manual items keep their coordinates; auto items get packed coordinates
    const all = [];
    rows.forEach(row => row.items.forEach(it => all.push(it)));
    manual.forEach(it => all.push(it));

    return all;
  }

  function getTotalHeight(items) {
    let maxY = 0;
    items.forEach(it => {
      const bottom = (it.yPos || 0) + it.hCm;
      if (bottom > maxY) maxY = bottom;
    });
    return maxY;
  }

  // ── Canvas Rendering (screen preview only, 96 DPI) ──
  function renderCanvas() {
    const hasImages = images.length > 0;
    canvasEmpty.classList.toggle('canvas-empty--hidden', hasImages);
    artboard.style.display = hasImages ? '' : 'none';

    if (!hasImages) {
      canvas.width = 0; canvas.height = 0;
      updatePrice(0);
      return;
    }

    const rows = packImages();
    const totalH = getTotalHeight(rows);
    const cW = SHEET_W * PX_PER_CM;
    const cH = totalH * PX_PER_CM;

    canvas.width = cW;
    canvas.height = cH;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cW, cH);

    // Grid
    ctx.strokeStyle = 'rgba(0,0,0,0.04)';
    ctx.lineWidth = 0.5;
    for (let x = 0; x <= SHEET_W; x++) {
      ctx.beginPath(); ctx.moveTo(x * PX_PER_CM, 0); ctx.lineTo(x * PX_PER_CM, cH); ctx.stroke();
    }
    for (let y = 0; y <= totalH; y++) {
      ctx.beginPath(); ctx.moveTo(0, y * PX_PER_CM); ctx.lineTo(cW, y * PX_PER_CM); ctx.stroke();
    }

    // Draw images
    rows.forEach(item => {
      const x = item.xPos * PX_PER_CM;
      const y = item.yPos * PX_PER_CM;
      const w = item.wCm * PX_PER_CM;
      const h = item.hCm * PX_PER_CM;

        ctx.save();
        ctx.translate(x + w/2, y + h/2);

        if (item.rotation !== 0) {
          ctx.rotate((item.rotation * Math.PI) / 180);
        }
        if (item.flipH) ctx.scale(-1, 1);
        if (item.flipV) ctx.scale(1, -1);

        // Checkerboard for transparency visualization
        const cs = 6;
        ctx.beginPath(); ctx.rect(-w/2, -h/2, w, h); ctx.clip();
        for (let cy = 0; cy < h; cy += cs) {
          for (let cx = 0; cx < w; cx += cs) {
            ctx.fillStyle = ((Math.floor(cx/cs) + Math.floor(cy/cs)) % 2) ? '#f0f0f0' : '#fafafa';
            ctx.fillRect(-w/2 + cx, -h/2 + cy, cs, cs);
          }
        }

        ctx.drawImage(item.img, -w/2, -h/2, w, h);
        ctx.restore();

        ctx.strokeStyle = 'rgba(99, 102, 241, 0.25)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    });

    // Rulers — prominent centimeter markings on both axes
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.font = `${Math.max(10, PX_PER_CM * 0.3)}px ${getComputedStyle(document.body).getPropertyValue('--font-heading')}`;
    ctx.textBaseline = 'top';
    for (let x = 0; x <= SHEET_W; x++) {
      const px = x * PX_PER_CM;
      const tickH = (x % 5 === 0) ? 10 : 5;
      ctx.fillRect(px, 0, 1, tickH);
      ctx.fillText(x + ' см', px + 2, 2);
    }
    ctx.textBaseline = 'middle';
    for (let y = 0; y <= totalH; y++) {
      const py = y * PX_PER_CM;
      const tickW = (y % 5 === 0) ? 10 : 5;
      ctx.fillRect(0, py, tickW, 1);
      ctx.save(); ctx.translate(3, py); ctx.fillText(y + ' см', 0, 0); ctx.restore();
    }

    artboardLabel.textContent = `${SHEET_W} \u00d7 ${totalH.toFixed(1)} \u0441\u043c`;
    updatePrice(totalH);
    canvasArea.classList.toggle('builder-canvas-area--panable', images.length > 0);
  }

  function updatePrice(lengthCm) {
    const meters = Math.ceil(lengthCm / 100);
    const price = meters * CFG.pricePerMeter;
    totalPriceEl.textContent = `${price.toLocaleString('ru-RU')} \u20bd`;
    sheetMetaEl.textContent = `${SHEET_W} \u00d7 ${lengthCm.toFixed(1)} \u0441\u043c`;
    updateOrderBtn();
  }

  // ── Zoom & Pan ──
  function setZoom(z) {
    zoom = Math.max(0.08, Math.min(5, z));
    const pct = Math.round(zoom * 100);
    if (pct === 100) {
      zoomLevelEl.textContent = '1:1';
      zoomLevelEl.title = 'Реальный масштаб';
    } else {
      zoomLevelEl.textContent = pct + '%';
      zoomLevelEl.title = 'Клик = реальный масштаб 1:1';
    }
    updateArtboardTransform();
  }

  function updateArtboardTransform() {
    artboard.style.transform = `translate(calc(-50% + ${panX}px), calc(-50% + ${panY}px)) scale(${zoom})`;
  }

  function fitToView() {
    if (!canvas.width) return;
    const area = canvasArea.getBoundingClientRect();
    const pad = 60;
    const scaleX = (area.width - pad * 2) / canvas.width;
    const scaleY = (area.height - pad * 2) / canvas.height;
    const fitZoom = Math.min(scaleX, scaleY, 2);
    panX = 0; panY = 0;
    setZoom(fitZoom);
  }

  function setRealScale() {
    panX = 0; panY = 0;
    setZoom(1);
  }

  zoomInBtn.addEventListener('click', () => setZoom(zoom * 1.25));
  zoomOutBtn.addEventListener('click', () => setZoom(zoom / 1.25));
  zoomFitBtn.addEventListener('click', fitToView);
  zoomLevelEl.addEventListener('click', setRealScale);
  zoomRealBtn.addEventListener('click', setRealScale);

  canvasArea.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom(zoom * delta);
  }, { passive: false });

  let spaceDown = false;
  document.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); spaceDown = true; canvasArea.classList.add('builder-canvas-area--panning'); } });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceDown = false; canvasArea.classList.remove('builder-canvas-area--panning'); } });

  canvasArea.addEventListener('mousedown', (e) => {
    if (e.button === 0 || spaceDown) {
      e.preventDefault();
      isPanning = true;
      panStart = { x: e.clientX - panX, y: e.clientY - panY };
      canvasArea.classList.add('builder-canvas-area--panning');
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (!isPanning) return;
    panX = e.clientX - panStart.x;
    panY = e.clientY - panStart.y;
    updateArtboardTransform();
  });

  window.addEventListener('mouseup', () => {
    if (isPanning) {
      isPanning = false;
      canvasArea.classList.remove('builder-canvas-area--panning');
    }
  });

  // ── Clear ──
  clearAllBtn.addEventListener('click', () => {
    if (confirm('Удалить все изображения?')) {
      images = [];
      renderList();
      renderCanvas();
    }
  });

    // ── Export sheet as high-res PNG (300 DPI) ──
    exportBtn.addEventListener('click', () => exportSheet());

    function exportSheet() {
      if (images.length === 0) return;

      const rows = packImages();
      const totalH = getTotalHeight(rows);

      const printW = Math.round(SHEET_W * PX_PER_CM_PRINT);
      const printH = Math.round(totalH * PX_PER_CM_PRINT);

      const pCanvas = document.createElement('canvas');
      pCanvas.width = printW;
      pCanvas.height = printH;
      const pCtx = pCanvas.getContext('2d');

      // White background
      pCtx.fillStyle = '#ffffff';
      pCtx.fillRect(0, 0, printW, printH);

      // Grid
      pCtx.strokeStyle = 'rgba(0,0,0,0.04)';
      pCtx.lineWidth = 0.5;
      for (let x = 0; x <= SHEET_W; x++) {
        pCtx.beginPath();
        pCtx.moveTo(x * PX_PER_CM_PRINT, 0);
        pCtx.lineTo(x * PX_PER_CM_PRINT, printH);
        pCtx.stroke();
      }
      for (let y = 0; y <= totalH; y++) {
        pCtx.beginPath();
        pCtx.moveTo(0, y * PX_PER_CM_PRINT);
        pCtx.lineTo(printW, y * PX_PER_CM_PRINT);
        pCtx.stroke();
      }

      // Draw images
      rows.forEach(item => {
        const x = item.xPos * PX_PER_CM_PRINT;
        const y = item.yPos * PX_PER_CM_PRINT;
        const w = item.wCm * PX_PER_CM_PRINT;
        const h = item.hCm * PX_PER_CM_PRINT;

          pCtx.save();
          pCtx.translate(x + w/2, y + h/2);

          if (item.rotation !== 0) {
            pCtx.rotate((item.rotation * Math.PI) / 180);
          }
          if (item.flipH) pCtx.scale(-1, 1);
          if (item.flipV) pCtx.scale(1, -1);

          // Checkerboard for transparency visualization
          const cs = 12;
          pCtx.beginPath(); pCtx.rect(-w/2, -h/2, w, h); pCtx.clip();
          for (let cy = 0; cy < h; cy += cs) {
            for (let cx = 0; cx < w; cx += cs) {
              pCtx.fillStyle = ((Math.floor(cx/cs) + Math.floor(cy/cs)) % 2) ? '#f0f0f0' : '#fafafa';
              pCtx.fillRect(-w/2 + cx, -h/2 + cy, cs, cs);
            }
          }

          pCtx.drawImage(item.img, -w/2, -h/2, w, h);
          pCtx.restore();

          // Border
          pCtx.strokeStyle = 'rgba(99, 102, 241, 0.25)';
          pCtx.lineWidth = 2;
          pCtx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      });

      // Rulers
      pCtx.fillStyle = 'rgba(0,0,0,0.45)';
      pCtx.font = '12px sans-serif';
      pCtx.textBaseline = 'top';
      for (let x = 0; x <= SHEET_W; x++) {
        const px = x * PX_PER_CM_PRINT;
        const tickH = (x % 5 === 0) ? 10 : 5;
        pCtx.fillRect(px, 0, 1, tickH);
        pCtx.fillText(x + ' см', px + 2, 2);
      }
      pCtx.textBaseline = 'middle';
      for (let y = 0; y <= totalH; y++) {
        const py = y * PX_PER_CM_PRINT;
        const tickW = (y % 5 === 0) ? 10 : 5;
        pCtx.fillRect(0, py, tickW, 1);
        pCtx.save(); pCtx.translate(3, py); pCtx.fillText(y + ' см', 0, 0); pCtx.restore();
      }

      // Download
      const link = document.createElement('a');
      link.download = `gangsheet_${Date.now()}.png`;
      link.href = pCanvas.toDataURL('image/png');
      link.click();
    }

  // ── Order Modal ──
  function openModal() {
    const rows = packImages();
    const totalH = getTotalHeight(rows);
    const price = Math.ceil(totalH / 100) * CFG.pricePerMeter;
    let totalItems = 0;
    images.forEach(i => totalItems += i.qty);

    orderSummary.innerHTML = `
      <div class="order-summary__row"><span>Изображений:</span><span>${totalItems}</span></div>
      <div class="order-summary__row"><span>Размер листа:</span><span>${SHEET_W} \u00d7 ${totalH.toFixed(1)} \u0441\u043c</span></div>
      <div class="order-summary__row"><span>Длина:</span><span>${(totalH / 100).toFixed(2)} \u043c</span></div>
      <div class="order-summary__row order-summary__row--total"><span>Стоимость:</span><span>${price.toLocaleString('ru-RU')} \u20bd</span></div>
    `;
    const priceValueEl = document.getElementById('orderPriceValue');
    if (priceValueEl) priceValueEl.textContent = price.toLocaleString('ru-RU') + ' \u20bd';

    orderOverlay.classList.add('modal-overlay--open');
    orderModal.classList.add('modal--open');
    document.body.style.overflow = 'hidden';
  }

  function closeModal() {
    orderOverlay.classList.remove('modal-overlay--open');
    orderModal.classList.remove('modal--open');
    document.body.style.overflow = '';
    orderStatus.textContent = '';
  }

  orderBtn.addEventListener('click', openModal);
  modalClose.addEventListener('click', closeModal);
  orderOverlay.addEventListener('click', closeModal);

  // ── Order Submit (metadata only — files already uploaded) ──
  orderForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    if (!allUploaded()) {
      orderStatus.style.color = 'var(--color-error)';
      orderStatus.textContent = 'Дождитесь загрузки всех файлов';
      return;
    }

    // Minimum order enforcement (inline calc)
    const totalH = getTotalHeight(packImages());
    const price = Math.ceil(totalH / 100) * CFG.pricePerMeter;
    if (totalH < CFG.minOrderCm) {
      orderStatus.style.color = 'var(--color-error)';
      orderStatus.textContent = `Минимальная длина листа ${CFG.minOrderCm} см. Сейчас: ${totalH.toFixed(1)} см.`;
      return;
    }
    if (price < CFG.minOrderPrice) {
      orderStatus.style.color = 'var(--color-error)';
      orderStatus.textContent = `Минимальная сумма заказа ${CFG.minOrderPrice} ₽. Сейчас: ${price.toLocaleString('ru-RU')} ₽.`;
      return;
    }

    const btn = orderForm.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Оплата...';
    orderStatus.textContent = '';

    const rows = packImages();
    const totalPrice = Math.ceil(totalH / 100) * CFG.pricePerMeter;

    // Build layout: packing result with positions for server-side assembly
    const layout = [];
    rows.forEach(item => {
      layout.push({
        fileId: item.fileId,
        name: item.name,
        xCm: item.xPos,
        yCm: item.yPos,
        wCm: item.wCm,
        hCm: item.hCm,
      });
    });

    const payload = {
      orderDate: new Date().toISOString(),
      customer: {
        name: orderForm.querySelector('#orderName').value.trim(),
        email: orderForm.querySelector('#orderEmail').value.trim(),
        phone: orderForm.querySelector('#orderPhone').value.trim(),
        comment: orderForm.querySelector('#orderComment').value.trim(),
      },
      images: images.map(i => ({
        fileId: i.fileId,
        name: i.name,
        wCm: i.wCm,
        hCm: i.hCm,
        qty: i.qty,
        rotation: i.rotation,
        flipH: i.flipH,
        flipV: i.flipV,
        naturalW: i.naturalW,
        naturalH: i.naturalH,
        hasTransparency: i.hasTransparency,
      })),
      layout: layout,
      sheetWidthCm: SHEET_W,
      sheetHeightCm: parseFloat(totalH.toFixed(1)),
      gapCm: GAP_CM,
      pricePerMeter: CFG.pricePerMeter,
      totalPrice: Math.ceil(totalH / 100) * CFG.pricePerMeter,
    };

    // Save order as JSON file
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `order_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);

    orderStatus.style.color = 'var(--color-accent, #2f6bff)';
    orderStatus.textContent = 'Заказ сохранён в файл JSON. Длина листа: ' + sheetMetaEl.textContent + ', стоимость: ' + totalPriceEl.textContent + '.';
    btn.disabled = false;
    btn.textContent = 'Оплата';
  });

  // ── Init ──
  renderList();
  renderCanvas();
  updateArtboardTransform();
  window.addEventListener('resize', () => { if (images.length) fitToView(); });
})();
