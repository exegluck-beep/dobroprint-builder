/**
 * ДоброПринт — Конструктор Gang Sheet
 * Полностью клиентский конструктор: загрузка PNG, размеры, компоновка листа,
 * расчёт цены, экспорт листа в PNG (300 DPI), отмена/повтор, заказ (демо-режим).
 */

(function () {
  'use strict';

  var CFG = Object.assign({
    sheetWidthCm: 57,
    pricePerMeter: 750,
    minOrderCm: 50,
    minOrderPrice: 750,
    maxFileSize: 52428800,
    preferredDpi: 300
  }, window.PRINT_CONFIG || {});

  var SHEET_W = CFG.sheetWidthCm;
  var PX_PER_CM = 96 / 2.54;
  var EXPORT_DPI = CFG.preferredDpi || 300;
  var PX_PER_CM_PRINT = EXPORT_DPI / 2.54;
  var GAP_CM = 0.3;
  var MAX_SHEET_H_CM = 200;
  var MAX_QTY = 999;
  var MAX_UNDO = 50;
  // Ограничения canvas для телефонов (iOS Safari не даёт canvas больше ~16,7 МП)
  var MAX_PREVIEW_PIXELS = 8000000;
  var MAX_EXPORT_PIXELS = 12000000;

  // ── Утилиты ──
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
  function round1(v) { return Math.round(v * 10) / 10; }
  function fmt(v) { return String(round1(v)); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }
  function isEditable(el) {
    if (!el) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || el.isContentEditable;
  }

  // ── Ошибки ──
  var uploadErrorsEl = document.getElementById('uploadErrors');
  function showError(msg) {
    if (!uploadErrorsEl) return;
    var div = document.createElement('div');
    div.className = 'upload-error';
    div.textContent = msg;
    uploadErrorsEl.appendChild(div);
    uploadErrorsEl.classList.add('upload-errors--visible');
  }
  function clearErrors() {
    if (!uploadErrorsEl) return;
    uploadErrorsEl.innerHTML = '';
    uploadErrorsEl.classList.remove('upload-errors--visible');
  }

  // ── DOM ──
  var dropZone      = document.getElementById('dropZone');
  var fileInput     = document.getElementById('fileInput');
  var imageList     = document.getElementById('imageList');
  var emptyEl       = imageList.querySelector('.image-list__empty');
  var canvas        = document.getElementById('sheetCanvas');
  var ctx           = canvas.getContext('2d');
  var canvasEmpty   = document.getElementById('canvasEmpty');
  var canvasArea    = document.getElementById('canvasArea');
  var artboard      = document.getElementById('artboard');
  var artboardLabel = document.getElementById('artboardLabel');
  var totalPriceEl  = document.getElementById('totalPrice');
  var sheetMetaEl   = document.getElementById('sheetMeta');
  var layerCount    = document.getElementById('layerCount');
  var clearAllBtn   = document.getElementById('clearAll');
  var orderBtn      = document.getElementById('orderBtn');
  var orderOverlay  = document.getElementById('orderOverlay');
  var orderModal    = document.getElementById('orderModal');
  var modalClose    = document.getElementById('modalClose');
  var orderForm     = document.getElementById('orderForm');
  var orderSummary  = document.getElementById('orderSummary');
  var orderStatus   = document.getElementById('orderStatus');
  var zoomInBtn     = document.getElementById('zoomIn');
  var zoomOutBtn    = document.getElementById('zoomOut');
  var zoomLevelEl   = document.getElementById('zoomLevel');
  var zoomFitBtn    = document.getElementById('zoomFit');
  var zoomRealBtn   = document.getElementById('zoomReal');
  var undoBtn       = document.getElementById('undoBtn');
  var redoBtn       = document.getElementById('redoBtn');
  var exportBtn     = document.getElementById('exportBtn');

  // ── Состояние ──
  // items — только сериализуемые данные. Картинки и файлы лежат в assets по id.
  var items = [];
  var assets = new Map(); // id -> { img, src, file }
  var nextId = 0;

  var zoom = 1;
  var panX = 0, panY = 0;
  var lastPlaced = [];
  var lastTotalH = 0;
  var exporting = false;
  var spaceDown = false;
  var drag = null;

  // ── История (отмена / повтор) ──
  var history = [];
  var historyIndex = -1;

  function snapshot() { return JSON.stringify(items); }

  function resetHistory() {
    history = [snapshot()];
    historyIndex = 0;
    updateHistoryButtons();
  }

  function commit() {
    var snap = snapshot();
    if (history[historyIndex] === snap) return;
    history = history.slice(0, historyIndex + 1);
    history.push(snap);
    if (history.length > MAX_UNDO + 1) history.shift();
    historyIndex = history.length - 1;
    updateHistoryButtons();
  }

  function restore(snap) {
    var data;
    try { data = JSON.parse(snap); } catch (err) { data = []; }
    items = (Array.isArray(data) ? data : []).filter(function (it) { return assets.has(it.id); });
    items.forEach(function (it) { nextId = Math.max(nextId, it.id + 1); });
  }

  function updateHistoryButtons() {
    undoBtn.disabled = historyIndex <= 0;
    redoBtn.disabled = historyIndex >= history.length - 1;
  }

  function undo() {
    if (historyIndex <= 0) return;
    historyIndex--;
    restore(history[historyIndex]);
    renderAll(false);
  }

  function redo() {
    if (historyIndex >= history.length - 1) return;
    historyIndex++;
    restore(history[historyIndex]);
    renderAll(false);
  }

  // ── Компоновка (полки + ручные координаты) ──
  function packItems() {
    var placed = [];
    var auto = [];

    items.forEach(function (it) {
      var manual = it.xPos !== null || it.yPos !== null;
      for (var q = 0; q < it.qty; q++) {
        if (manual && q === 0) {
          // Первая копия — на заданных вручную координатах, остальные копии встают в авто-компоновку
          placed.push(Object.assign({}, it, {
            xPos: clamp(it.xPos === null ? 0 : it.xPos, 0, Math.max(0, SHEET_W - it.wCm)),
            yPos: Math.max(0, it.yPos === null ? 0 : it.yPos)
          }));
        } else {
          auto.push(Object.assign({}, it));
        }
      }
    });

    auto.sort(function (a, b) { return (b.hCm - a.hCm) || (b.wCm - a.wCm); });

    var rowX = 0, rowY = 0, rowH = 0, rowCount = 0;
    auto.forEach(function (it) {
      if (rowCount > 0 && rowX + it.wCm > SHEET_W + 1e-9) {
        rowY += rowH + GAP_CM;
        rowX = 0;
        rowH = 0;
        rowCount = 0;
      }
      it.xPos = rowX;
      it.yPos = rowY;
      rowX += it.wCm + GAP_CM;
      rowH = Math.max(rowH, it.hCm);
      rowCount++;
      placed.push(it);
    });

    return placed;
  }

  function totalHeight(placed) {
    var maxY = 0;
    placed.forEach(function (it) {
      var bottom = it.yPos + it.hCm;
      if (bottom > maxY) maxY = bottom;
    });
    return maxY;
  }

  function calcPrice(lengthCm) {
    var meters = Math.max(1, Math.ceil(lengthCm / 100 - 1e-9));
    var price = Math.max(CFG.minOrderPrice, meters * CFG.pricePerMeter);
    return { meters: meters, price: price };
  }

  function allUploaded() {
    return items.length > 0 && items.every(function (i) { return i.uploadState === 'done'; });
  }

  function syncControls() {
    clearAllBtn.disabled = items.length === 0;
    exportBtn.disabled = items.length === 0 || exporting;
    orderBtn.disabled = !allUploaded();
    updateHistoryButtons();
  }

  // ── Загрузка файлов ──
  dropZone.addEventListener('click', function (e) {
    if (e.target === fileInput) return;
    fileInput.click();
  });
  dropZone.addEventListener('dragover', function (e) {
    e.preventDefault();
    dropZone.classList.add('drop-zone--active');
  });
  dropZone.addEventListener('dragleave', function () {
    dropZone.classList.remove('drop-zone--active');
  });
  dropZone.addEventListener('drop', function (e) {
    e.preventDefault();
    dropZone.classList.remove('drop-zone--active');
    handleFiles(e.dataTransfer.files);
  });
  fileInput.addEventListener('change', function () {
    handleFiles(fileInput.files);
    fileInput.value = '';
  });

  canvasArea.addEventListener('dragover', function (e) {
    e.preventDefault();
    dropZone.classList.add('drop-zone--active');
  });
  canvasArea.addEventListener('dragleave', function () {
    dropZone.classList.remove('drop-zone--active');
  });
  canvasArea.addEventListener('drop', function (e) {
    e.preventDefault();
    dropZone.classList.remove('drop-zone--active');
    handleFiles(e.dataTransfer.files);
  });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  function handleFiles(files) {
    clearErrors();
    if (!files || !files.length) return;
    Array.prototype.forEach.call(files, function (file) {
      var isPng = file.type === 'image/png' || /\.png$/i.test(file.name);
      if (!isPng) {
        showError('Неверный формат: ' + file.name + '. Только PNG.');
        return;
      }
      if (file.size > CFG.maxFileSize) {
        showError('Файл слишком большой (' + file.name + '). Макс. ' + Math.round(CFG.maxFileSize / 1024 / 1024) + ' МБ.');
        return;
      }
      addImage(file);
    });
  }

  function addImage(file) {
    var id = nextId++;
    var reader = new FileReader();
    reader.onerror = function () {
      showError('Не удалось прочитать файл ' + file.name + '.');
    };
    reader.onload = function (ev) {
      var img = new Image();
      img.onerror = function () {
        showError('Не удалось открыть изображение ' + file.name + '.');
      };
      img.onload = function () {
        var hasTrans = checkTransparency(img);

        var wCm = round1(img.naturalWidth / (EXPORT_DPI / 2.54));
        wCm = clamp(wCm, 1, SHEET_W);
        var hCm = round1(wCm * img.naturalHeight / img.naturalWidth);
        hCm = Math.max(1, hCm);
        if (hCm > MAX_SHEET_H_CM) {
          hCm = MAX_SHEET_H_CM;
          wCm = clamp(round1(hCm * img.naturalWidth / img.naturalHeight), 1, SHEET_W);
        }

        assets.set(id, { img: img, src: ev.target.result, file: file });
        items.push({
          id: id,
          name: file.name,
          wCm: wCm,
          hCm: hCm,
          qty: 1,
          xPos: null,
          yPos: null,
          rotation: 0,
          flipH: false,
          flipV: false,
          naturalW: img.naturalWidth,
          naturalH: img.naturalHeight,
          hasTransparency: hasTrans,
          uploadState: 'done',
          uploadProgress: 100
        });
        commit();
        renderList();
        renderCanvas();
        fitToView();
        if (typeof ymGoal === 'function') ymGoal('builder_upload', { file: file.name });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function checkTransparency(img) {
    try {
      var max = 128;
      var s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      var w = Math.max(1, Math.round(img.naturalWidth * s));
      var h = Math.max(1, Math.round(img.naturalHeight * s));
      var c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      var cx = c.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0, w, h);
      var data = cx.getImageData(0, 0, w, h).data;
      for (var i = 3; i < data.length; i += 4) {
        if (data[i] < 250) return true;
      }
      return false;
    } catch (err) {
      return true;
    }
  }

  function itemWarnings(item) {
    var list = [];
    if (!item.hasTransparency) {
      list.push('Фон не прозрачный. Рекомендуется PNG с прозрачным фоном.');
    }
    var basePx = (item.rotation % 180 === 0) ? item.naturalW : item.naturalH;
    var dpi = basePx / (item.wCm / 2.54);
    if (dpi < EXPORT_DPI - 5) {
      list.push('Разрешение при ширине ' + fmt(item.wCm) + ' см: ' + Math.round(dpi) + ' DPI. Нужно от ' + EXPORT_DPI + ' DPI.');
    }
    return list;
  }

  // ── Список изображений ──
  function buildItemEl(item) {
    var el = document.createElement('div');
    el.className = 'image-item';
    el.dataset.id = item.id;

    var warnings = itemWarnings(item);
    var warnHtml = warnings.length
      ? '<div class="image-item__warn" title="' + escapeHtml(warnings.join(' ')) + '">⚠</div>'
      : '';

    var manualX = item.xPos !== null;
    var manualY = item.yPos !== null;

    el.innerHTML =
      '<div class="image-item__thumb">' +
        '<img src="' + assets.get(item.id).src + '" alt="' + escapeHtml(item.name) + '">' +
        '<div class="upload-status upload-status--done"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg></div>' +
        warnHtml +
      '</div>' +
      '<div class="image-item__info">' +
        '<div class="image-item__name" title="' + escapeHtml(item.name) + '">' + escapeHtml(item.name.replace(/\.png$/i, '')) + '</div>' +
        '<div class="image-item__dims">' + item.naturalW + '&times;' + item.naturalH + '</div>' +
        '<div class="image-item__actions">' +
          '<button type="button" class="action-btn" data-id="' + item.id + '" data-action="rotate" aria-label="Поворот 90°" title="Поворот 90°">' +
            '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>' +
          '</button>' +
          '<button type="button" class="action-btn" data-id="' + item.id + '" data-action="flipH" aria-label="Отразить по горизонтали" title="Отразить по горизонтали">' +
            '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18"/><path d="M8 7l-4 5 4 5z"/><path d="M16 7l4 5-4 5z"/></svg>' +
          '</button>' +
          '<button type="button" class="action-btn" data-id="' + item.id + '" data-action="flipV" aria-label="Отразить по вертикали" title="Отразить по вертикали">' +
            '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h18"/><path d="M7 8l5-4 5 4z"/><path d="M7 16l5 4 5-4z"/></svg>' +
          '</button>' +
        '</div>' +
      '</div>' +
      '<button type="button" class="image-item__remove" data-id="' + item.id + '" data-action="remove" aria-label="Удалить" title="Удалить">' +
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
      '</button>' +
      '<div class="image-item__controls">' +
        '<div class="image-item__size">' +
          '<input type="number" step="0.5" value="' + fmt(item.wCm) + '" min="1" max="' + SHEET_W + '" data-id="' + item.id + '" data-field="w" aria-label="Ширина, см" title="Ширина, см">' +
          '<span>&times;</span>' +
          '<input type="number" step="0.5" value="' + fmt(item.hCm) + '" min="1" max="' + MAX_SHEET_H_CM + '" data-id="' + item.id + '" data-field="h" aria-label="Высота, см" title="Высота, см">' +
        '</div>' +
        '<div class="image-item__pos">' +
          '<label>X: <input type="number" step="0.5" value="' + (manualX ? fmt(item.xPos) : '') + '" placeholder="авто" min="0" max="' + SHEET_W + '" data-id="' + item.id + '" data-field="x" aria-label="X, см"></label>' +
          '<label>Y: <input type="number" step="0.5" value="' + (manualY ? fmt(item.yPos) : '') + '" placeholder="авто" min="0" max="' + MAX_SHEET_H_CM + '" data-id="' + item.id + '" data-field="y" aria-label="Y, см"></label>' +
        '</div>' +
        '<div class="image-item__qty">' +
          '<button type="button" data-id="' + item.id + '" data-action="dec" aria-label="Уменьшить количество">&minus;</button>' +
          '<input type="number" class="image-item__qty-input" step="1" value="' + item.qty + '" min="1" max="' + MAX_QTY + '" data-id="' + item.id + '" data-field="qty" aria-label="Количество">' +
          '<button type="button" data-id="' + item.id + '" data-action="inc" aria-label="Увеличить количество">+</button>' +
        '</div>' +
      '</div>';
    return el;
  }

  function renderList() {
    var frag = document.createDocumentFragment();
    var totalItems = 0;

    items.forEach(function (item) {
      totalItems += item.qty;
      frag.appendChild(buildItemEl(item));
    });

    if (emptyEl) {
      emptyEl.style.display = items.length === 0 ? 'block' : 'none';
      imageList.replaceChildren(frag, emptyEl);
    } else {
      imageList.replaceChildren(frag);
    }

    layerCount.textContent = totalItems;
    syncControls();
  }

  // ── События списка (делегирование) ──
  imageList.addEventListener('change', function (e) {
    var input = e.target.closest ? e.target.closest('input[data-field]') : null;
    if (!input) return;
    var item = items.find(function (i) { return i.id === Number(input.dataset.id); });
    if (!item) return;

    var field = input.dataset.field;
    var raw = input.value.trim();
    var num = raw === '' ? NaN : parseFloat(raw.replace(',', '.'));

    if (field === 'w') {
      item.wCm = clamp(round1(isFinite(num) ? num : item.wCm), 1, SHEET_W);
      if (item.xPos !== null) item.xPos = clamp(item.xPos, 0, Math.max(0, SHEET_W - item.wCm));
    } else if (field === 'h') {
      item.hCm = clamp(round1(isFinite(num) ? num : item.hCm), 1, MAX_SHEET_H_CM);
      if (item.yPos !== null) item.yPos = clamp(item.yPos, 0, Math.max(0, MAX_SHEET_H_CM - item.hCm));
    } else if (field === 'qty') {
      item.qty = clamp(Math.round(isFinite(num) ? num : item.qty), 1, MAX_QTY);
    } else if (field === 'x') {
      if (raw === '') {
        item.xPos = null;
        if (item.yPos !== null) item.yPos = clamp(item.yPos, 0, MAX_SHEET_H_CM);
      } else {
        item.xPos = clamp(round1(isFinite(num) ? num : 0), 0, Math.max(0, SHEET_W - item.wCm));
        if (item.yPos === null) item.yPos = 0;
      }
    } else if (field === 'y') {
      if (raw === '') {
        item.yPos = null;
        if (item.xPos !== null) item.xPos = clamp(item.xPos, 0, SHEET_W);
      } else {
        item.yPos = clamp(round1(isFinite(num) ? num : 0), 0, Math.max(0, MAX_SHEET_H_CM - item.hCm));
        if (item.xPos === null) item.xPos = 0;
      }
    }

    if (item.xPos === null && item.yPos === null) {
      // полностью автоматическая позиция
    } else if (item.xPos === null) {
      item.xPos = 0;
    } else if (item.yPos === null) {
      item.yPos = 0;
    }

    commit();
    renderList();
    renderCanvas();
  });

  imageList.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn) return;
    var item = items.find(function (i) { return i.id === Number(btn.dataset.id); });
    if (!item) return;
    var action = btn.dataset.action;

    if (action === 'inc') {
      item.qty = Math.min(MAX_QTY, item.qty + 1);
    } else if (action === 'dec') {
      if (item.qty <= 1) return;
      item.qty = item.qty - 1;
    } else if (action === 'remove') {
      items = items.filter(function (i) { return i.id !== item.id; });
    } else if (action === 'rotate') {
      item.rotation = (item.rotation + 90) % 360;
      var tmp = item.wCm;
      item.wCm = clamp(item.hCm, 1, SHEET_W);
      item.hCm = clamp(tmp, 1, MAX_SHEET_H_CM);
      if (item.xPos !== null) item.xPos = clamp(item.xPos, 0, Math.max(0, SHEET_W - item.wCm));
      if (item.yPos !== null) item.yPos = clamp(item.yPos, 0, Math.max(0, MAX_SHEET_H_CM - item.hCm));
    } else if (action === 'flipH') {
      item.flipH = !item.flipH;
    } else if (action === 'flipV') {
      item.flipV = !item.flipV;
    } else {
      return;
    }

    commit();
    renderList();
    renderCanvas();
    updatePriceDom();
  });

  // ── Отрисовка ──
  function drawItem(g, item, scale, opts) {
    var asset = assets.get(item.id);
    if (!asset) return;
    var x = item.xPos * scale;
    var y = item.yPos * scale;
    var w = item.wCm * scale;
    var h = item.hCm * scale;

    g.save();
    g.translate(x + w / 2, y + h / 2);
    if (item.rotation) g.rotate(item.rotation * Math.PI / 180);
    if (item.flipH) g.scale(-1, 1);
    if (item.flipV) g.scale(1, -1);

    if (opts.checker) {
      var cs = opts.checkerSize || 6;
      g.beginPath();
      g.rect(-w / 2, -h / 2, w, h);
      g.clip();
      for (var cy = 0; cy < h; cy += cs) {
        for (var cx = 0; cx < w; cx += cs) {
          g.fillStyle = ((Math.floor(cx / cs) + Math.floor(cy / cs)) % 2) ? '#f0f0f0' : '#fafafa';
          g.fillRect(-w / 2 + cx, -h / 2 + cy, cs, cs);
        }
      }
    }

    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(asset.img, -w / 2, -h / 2, w, h);
    g.restore();

    if (opts.border) {
      g.strokeStyle = 'rgba(99, 102, 241, 0.25)';
      g.lineWidth = opts.borderWidth || 1;
      g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
  }

  function renderCanvas() {
    var hasImages = items.length > 0;
    canvasEmpty.classList.toggle('canvas-empty--hidden', hasImages);
    artboard.style.display = hasImages ? '' : 'none';

    if (!hasImages) {
      canvas.width = 0;
      canvas.height = 0;
      lastPlaced = [];
      lastTotalH = 0;
      updatePrice(0);
      canvasArea.classList.remove('builder-canvas-area--panable');
      return;
    }

    var placed = packItems();
    var totalH = Math.max(totalHeight(placed), 0.1);
    lastPlaced = placed;
    lastTotalH = totalH;

    // На телефонах уменьшаем разрешение превью, чтобы не упереться в лимит canvas
    var pScale = PX_PER_CM;
    var previewPixels = (SHEET_W * PX_PER_CM) * (totalH * PX_PER_CM);
    if (previewPixels > MAX_PREVIEW_PIXELS) {
      pScale = Math.sqrt(MAX_PREVIEW_PIXELS / (SHEET_W * totalH));
    }

    var cW = Math.round(SHEET_W * pScale);
    var cH = Math.max(1, Math.round(totalH * pScale));

    canvas.width = cW;
    canvas.height = cH;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cW, cH);

    // Сетка 1 см
    ctx.strokeStyle = 'rgba(0,0,0,0.04)';
    ctx.lineWidth = 0.5;
    for (var x = 0; x <= SHEET_W; x++) {
      ctx.beginPath();
      ctx.moveTo(x * pScale, 0);
      ctx.lineTo(x * pScale, cH);
      ctx.stroke();
    }
    for (var y = 0; y <= totalH; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * pScale);
      ctx.lineTo(cW, y * pScale);
      ctx.stroke();
    }

    placed.forEach(function (item) {
      drawItem(ctx, item, pScale, { checker: true, checkerSize: 6, border: true, borderWidth: 1 });
    });

    // Линейки в сантиметрах
    var fontFamily = getComputedStyle(document.body).getPropertyValue('--font-heading').trim() || 'sans-serif';
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.font = Math.max(10, pScale * 0.3) + 'px ' + fontFamily;
    ctx.textBaseline = 'top';
    for (var rx = 0; rx <= SHEET_W; rx++) {
      var px = rx * pScale;
      var tickH = (rx % 5 === 0) ? 10 : 5;
      ctx.fillRect(px, 0, 1, tickH);
      ctx.fillText(rx + ' см', px + 2, 2);
    }
    ctx.textBaseline = 'middle';
    for (var ry = 0; ry <= totalH; ry++) {
      var py = ry * pScale;
      var tickW = (ry % 5 === 0) ? 10 : 5;
      ctx.fillRect(0, py, tickW, 1);
      ctx.save();
      ctx.translate(3, py);
      ctx.fillText(ry + ' см', 0, 0);
      ctx.restore();
    }

    artboardLabel.textContent = SHEET_W + ' × ' + totalH.toFixed(1) + ' см';
    updatePrice(totalH);
    canvasArea.classList.toggle('builder-canvas-area--panable', items.length > 0);
  }

  function updatePrice(lengthCm) {
    var price = lengthCm > 0 ? calcPrice(lengthCm).price : 0;
    totalPriceEl.textContent = price.toLocaleString('ru-RU') + ' ₽';
    sheetMetaEl.textContent = SHEET_W + ' × ' + lengthCm.toFixed(1) + ' см';
    totalPriceEl.title = lengthCm > 0 && lengthCm < CFG.minOrderCm
      ? 'Минимальная длина заказа — ' + CFG.minOrderCm + ' см'
      : '';
    syncControls();
  }

  function updatePriceDom() {
    var totalH = lastTotalH;
    if (totalH > 0) updatePrice(totalH);
  }

  function renderAll(fit) {
    renderList();
    renderCanvas();
    if (fit) fitToView();
  }

  // ── Масштаб и перемещение вида ──
  function setZoom(z) {
    zoom = clamp(z, 0.08, 5);
    var pct = Math.round(zoom * 100);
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
    artboard.style.transform = 'translate(calc(-50% + ' + panX + 'px), calc(-50% + ' + panY + 'px)) scale(' + zoom + ')';
  }

  function fitToView() {
    if (!canvas.width) return;
    var area = canvasArea.getBoundingClientRect();
    var pad = 60;
    var scaleX = (area.width - pad * 2) / canvas.width;
    var scaleY = (area.height - pad * 2) / canvas.height;
    var fitZoom = Math.min(scaleX, scaleY, 2);
    if (!isFinite(fitZoom) || fitZoom <= 0) fitZoom = 0.08;
    panX = 0;
    panY = 0;
    setZoom(fitZoom);
  }

  function setRealScale() {
    panX = 0;
    panY = 0;
    setZoom(1);
  }

  zoomInBtn.addEventListener('click', function () { setZoom(zoom * 1.25); });
  zoomOutBtn.addEventListener('click', function () { setZoom(zoom / 1.25); });
  zoomFitBtn.addEventListener('click', fitToView);
  zoomLevelEl.addEventListener('click', setRealScale);
  zoomRealBtn.addEventListener('click', setRealScale);

  canvasArea.addEventListener('wheel', function (e) {
    e.preventDefault();
    var delta = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom(zoom * delta);
  }, { passive: false });

  // ── Перетаскивание принтов и панорамирование (мышь + сенсор) ──
  function clientToSheet(e) {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || lastTotalH <= 0) return null;
    return {
      cmX: (e.clientX - rect.left) / rect.width * SHEET_W,
      cmY: (e.clientY - rect.top) / rect.height * lastTotalH
    };
  }

  function hitTest(cmX, cmY) {
    for (var i = lastPlaced.length - 1; i >= 0; i--) {
      var p = lastPlaced[i];
      if (cmX >= p.xPos && cmX <= p.xPos + p.wCm && cmY >= p.yPos && cmY <= p.yPos + p.hCm) {
        return p;
      }
    }
    return null;
  }

  function syncPosInputs(item) {
    var inputs = imageList.querySelectorAll('input[data-id="' + item.id + '"][data-field]');
    Array.prototype.forEach.call(inputs, function (inp) {
      if (inp.dataset.field === 'x') inp.value = item.xPos === null ? '' : fmt(item.xPos);
      if (inp.dataset.field === 'y') inp.value = item.yPos === null ? '' : fmt(item.yPos);
    });
  }

  canvasArea.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 && e.button !== 1) return;
    if (e.target.closest && e.target.closest('.zoom-controls, button, a, input, label')) return;

    var pt = clientToSheet(e);
    var placement = null;
    if (!spaceDown && e.button === 0 && pt) placement = hitTest(pt.cmX, pt.cmY);

    var targetItem = null;
    if (placement) {
      targetItem = items.find(function (i) { return i.id === placement.id; });
    }

    e.preventDefault();
    if (canvasArea.setPointerCapture) {
      try { canvasArea.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }

    if (targetItem) {
      drag = {
        type: 'item',
        item: targetItem,
        startCm: pt,
        startX: placement.xPos,
        startY: placement.yPos,
        moved: false,
        pointerId: e.pointerId
      };
      canvasArea.classList.add('builder-canvas-area--item-drag');
    } else {
      drag = {
        type: 'pan',
        startX: e.clientX - panX,
        startY: e.clientY - panY,
        pointerId: e.pointerId
      };
      canvasArea.classList.add('builder-canvas-area--panning');
    }
  });

  window.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.type === 'pan') {
      panX = e.clientX - drag.startX;
      panY = e.clientY - drag.startY;
      updateArtboardTransform();
      return;
    }
    var pt = clientToSheet(e);
    if (!pt) return;
    var it = drag.item;
    it.xPos = clamp(round1(drag.startX + (pt.cmX - drag.startCm.cmX)), 0, Math.max(0, SHEET_W - it.wCm));
    it.yPos = clamp(round1(drag.startY + (pt.cmY - drag.startCm.cmY)), 0, Math.max(0, MAX_SHEET_H_CM - it.hCm));
    drag.moved = true;
    renderCanvas();
    syncPosInputs(it);
  });

  function endDrag(e) {
    if (!drag) return;
    if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
    var wasItemDrag = drag.type === 'item' && drag.moved;
    drag = null;
    canvasArea.classList.remove('builder-canvas-area--panning', 'builder-canvas-area--item-drag');
    if (wasItemDrag) {
      commit();
      renderList();
      renderCanvas();
    }
  }
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  document.addEventListener('keydown', function (e) {
    if (e.code === 'Space' && !isEditable(e.target)) {
      e.preventDefault();
      spaceDown = true;
      if (items.length) canvasArea.classList.add('builder-canvas-area--panable');
    }
    if (e.key === 'Escape' && orderModal.classList.contains('modal--open')) closeModal();
    if ((e.ctrlKey || e.metaKey) && !isEditable(e.target)) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    }
  });
  document.addEventListener('keyup', function (e) {
    if (e.code === 'Space') {
      spaceDown = false;
      canvasArea.classList.remove('builder-canvas-area--panning');
    }
  });

  // ── Кнопки управления ──
  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);

  clearAllBtn.addEventListener('click', function () {
    if (items.length === 0) return;
    if (!window.confirm('Удалить все изображения?')) return;
    items = [];
    commit();
    renderAll(false);
  });

  // ── Экспорт листа в PNG (300 DPI, прозрачный фон) ──
  var crcTable = null;
  function crc32(u8) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) crc = crcTable[(crc ^ u8[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  // ZIP без сжатия: нужен, чтобы отдать несколько PNG одним файлом
  function makeZip(files) {
    var chunks = [];
    var central = [];
    var offset = 0;
    files.forEach(function (f) {
      var nameBytes = new TextEncoder().encode(f.name);
      var data = f.data;
      var crc = crc32(data);
      var local = new Uint8Array(30 + nameBytes.length);
      var dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, 0, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      chunks.push(local, data);
      central.push({ nameBytes: nameBytes, crc: crc, size: data.length, offset: offset });
      offset += local.length + data.length;
    });
    var cdParts = [];
    var cdSize = 0;
    central.forEach(function (c) {
      var cd = new Uint8Array(46 + c.nameBytes.length);
      var dv = new DataView(cd.buffer);
      dv.setUint32(0, 0x02014b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 20, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, 0, true);
      dv.setUint16(14, 0, true);
      dv.setUint32(16, c.crc, true);
      dv.setUint32(20, c.size, true);
      dv.setUint32(24, c.size, true);
      dv.setUint16(28, c.nameBytes.length, true);
      dv.setUint16(30, 0, true);
      dv.setUint16(32, 0, true);
      dv.setUint16(34, 0, true);
      dv.setUint16(36, 0, true);
      dv.setUint32(38, 0, true);
      dv.setUint32(42, c.offset, true);
      cd.set(c.nameBytes, 46);
      cdParts.push(cd);
      cdSize += cd.length;
    });
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, central.length, true);
    ev.setUint16(10, central.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    return new Blob(chunks.concat(cdParts, [eocd]), { type: 'application/zip' });
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }

  function renderExportSlice(placed, printW, y0, sliceH) {
    return new Promise(function (resolve, reject) {
      try {
        var pCanvas = document.createElement('canvas');
        pCanvas.width = printW;
        pCanvas.height = sliceH;
        var g = pCanvas.getContext('2d');
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.translate(0, -y0);
        // Фон прозрачный: печатаем только сами принты
        placed.forEach(function (item) {
          drawItem(g, item, PX_PER_CM_PRINT, { checker: false, border: false });
        });
        pCanvas.toBlob(function (blob) {
          if (!blob) reject(new Error('браузер не смог создать PNG'));
          else resolve(blob);
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    });
  }

  function exportSheet() {
    if (exporting || items.length === 0) return;

    var placed = packItems();
    var totalH = Math.max(totalHeight(placed), 0.1);
    if (totalH > MAX_SHEET_H_CM) {
      showError('Лист длиннее ' + MAX_SHEET_H_CM + ' см. Экспорт невозможен — уменьшите длину листа.');
      return;
    }

    var printW = Math.round(SHEET_W * PX_PER_CM_PRINT);
    var printH = Math.max(1, Math.round(totalH * PX_PER_CM_PRINT));
    var baseName = 'gangsheet_' + SHEET_W + 'x' + totalH.toFixed(1) + 'cm_' + EXPORT_DPI + 'dpi';

    exporting = true;
    exportBtn.disabled = true;
    var labelNode = Array.prototype.find.call(exportBtn.childNodes, function (n) {
      return n.nodeType === 3 && n.textContent.trim().length > 0;
    });
    var prevLabel = labelNode ? labelNode.textContent : '';
    if (labelNode) labelNode.textContent = ' Готовим…';

    function finish() {
      exporting = false;
      if (labelNode) labelNode.textContent = prevLabel;
      syncControls();
    }

    function fail(err) {
      showError('Не удалось экспортировать лист: ' + (err && err.message ? err.message : 'ошибка'));
      finish();
    }

    // Большой лист не влезает в canvas на телефонах: режем на части и пакуем в ZIP
    if (printW * printH > MAX_EXPORT_PIXELS) {
      var rowsPerPart = Math.max(1, Math.floor(MAX_EXPORT_PIXELS / printW));
      var partsCount = Math.ceil(printH / rowsPerPart);
      var files = [];
      var chain = Promise.resolve();
      for (var i = 0; i < partsCount; i++) {
        (function (index) {
          var y0 = index * rowsPerPart;
          var sliceH = Math.min(rowsPerPart, printH - y0);
          chain = chain.then(function () {
            if (labelNode) labelNode.textContent = ' Часть ' + (index + 1) + '/' + partsCount + '…';
            return renderExportSlice(placed, printW, y0, sliceH).then(function (blob) {
              return blob.arrayBuffer().then(function (buf) {
                files.push({ name: baseName + '_part' + (index + 1) + '.png', data: new Uint8Array(buf) });
              });
            });
          });
        })(i);
      }
      chain.then(function () {
        triggerDownload(makeZip(files), baseName + '_parts.zip');
        if (typeof ymGoal === 'function') ymGoal('builder_export');
        finish();
      }).catch(fail);
      return;
    }

    renderExportSlice(placed, printW, 0, printH).then(function (blob) {
      triggerDownload(blob, baseName + '.png');
      if (typeof ymGoal === 'function') ymGoal('builder_export');
      finish();
    }).catch(fail);
  }

  exportBtn.addEventListener('click', exportSheet);

  // ── Окно заказа ──
  function openModal() {
    var placed = packItems();
    var totalH = totalHeight(placed);
    var p = calcPrice(totalH);
    var totalItems = 0;
    items.forEach(function (i) { totalItems += i.qty; });

    var minNote = totalH < CFG.minOrderCm
      ? '<div class="order-summary__row" style="color: var(--color-error);"><span>Минимальная длина:</span><span>' + CFG.minOrderCm + ' см</span></div>'
      : '';

    orderSummary.innerHTML =
      '<div class="order-summary__row"><span>Изображений:</span><span>' + totalItems + '</span></div>' +
      '<div class="order-summary__row"><span>Размер листа:</span><span>' + SHEET_W + ' × ' + totalH.toFixed(1) + ' см</span></div>' +
      '<div class="order-summary__row"><span>Длина:</span><span>' + (totalH / 100).toFixed(2) + ' м</span></div>' +
      minNote +
      '<div class="order-summary__row order-summary__row--total"><span>Стоимость:</span><span>' + p.price.toLocaleString('ru-RU') + ' ₽</span></div>';

    var priceValueEl = document.getElementById('orderPriceValue');
    if (priceValueEl) priceValueEl.textContent = p.price.toLocaleString('ru-RU') + ' ₽';

    orderStatus.textContent = '';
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

  orderForm.addEventListener('submit', function (e) {
    e.preventDefault();

    if (!allUploaded()) {
      orderStatus.style.color = 'var(--color-error)';
      orderStatus.textContent = 'Дождитесь загрузки всех файлов';
      return;
    }

    var placed = packItems();
    var totalH = totalHeight(placed);
    var p = calcPrice(totalH);

    if (totalH < CFG.minOrderCm) {
      orderStatus.style.color = 'var(--color-error)';
      orderStatus.textContent = 'Минимальная длина листа ' + CFG.minOrderCm + ' см. Сейчас: ' + totalH.toFixed(1) + ' см.';
      return;
    }
    if (p.price < CFG.minOrderPrice) {
      orderStatus.style.color = 'var(--color-error)';
      orderStatus.textContent = 'Минимальная сумма заказа ' + CFG.minOrderPrice + ' ₽. Сейчас: ' + p.price.toLocaleString('ru-RU') + ' ₽.';
      return;
    }

    var btn = orderForm.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Сохраняем…';
    orderStatus.textContent = '';

    var layout = placed.map(function (item) {
      return {
        fileId: 'local-' + item.id,
        name: item.name,
        xCm: item.xPos,
        yCm: item.yPos,
        wCm: item.wCm,
        hCm: item.hCm,
        rotation: item.rotation,
        flipH: item.flipH,
        flipV: item.flipV
      };
    });

    var payload = {
      orderDate: new Date().toISOString(),
      customer: {
        name: orderForm.querySelector('#orderName').value.trim(),
        email: orderForm.querySelector('#orderEmail').value.trim(),
        phone: orderForm.querySelector('#orderPhone').value.trim(),
        comment: orderForm.querySelector('#orderComment').value.trim()
      },
      images: items.map(function (i) {
        return {
          fileId: 'local-' + i.id,
          name: i.name,
          wCm: i.wCm,
          hCm: i.hCm,
          qty: i.qty,
          rotation: i.rotation,
          flipH: i.flipH,
          flipV: i.flipV,
          naturalW: i.naturalW,
          naturalH: i.naturalH,
          hasTransparency: i.hasTransparency
        };
      }),
      layout: layout,
      sheetWidthCm: SHEET_W,
      sheetHeightCm: parseFloat(totalH.toFixed(1)),
      gapCm: GAP_CM,
      pricePerMeter: CFG.pricePerMeter,
      totalPrice: p.price
    };

    try {
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'order_' + Date.now() + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 30000);

      orderStatus.style.color = 'var(--color-accent, #2f6bff)';
      orderStatus.textContent = 'Демо-режим: заказ сохранён в файл JSON. Длина листа: ' + SHEET_W + ' × ' + totalH.toFixed(1) + ' см, стоимость: ' + p.price.toLocaleString('ru-RU') + ' ₽.';
    } catch (err) {
      orderStatus.style.color = 'var(--color-error)';
      orderStatus.textContent = 'Не удалось сохранить заказ: ' + (err && err.message ? err.message : 'ошибка');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Сохранить заказ';
    }
  });

  // ── Старт ──
  resetHistory();
  renderList();
  renderCanvas();
  updateArtboardTransform();
  window.addEventListener('resize', function () {
    if (items.length) fitToView();
  });
})();
