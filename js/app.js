/* 화면 동작: 이미지 읽기, 설정, 미리보기, 표시/숨기기 영역 편집, 복사 */
(function () {
  'use strict';

  const C = window.DotCore;
  const $ = id => document.getElementById(id);
  const MAX_CELLS = 512;
  const MAX_PIXELS = 4096 * 4096;
  const STORE_KEY = 'dot2arca';

  const state = {
    src: null,        // 바탕 원본 픽셀 { w, h, d }
    srcBlob: null,    // 바탕 원본 파일 (작업 저장용, 예시면 null)
    srcName: '',
    g: null,          // 칸 격자 { W, H, px }
    dot: 1,
    regions: [],      // { id, name, x0, y0, x1, y1, kind, layerSrc, layerBlob, layerName, layer, layerErr, content, html, open }
    sel: -1,
    view: 'edit',
    code: ''
  };
  let uid = 1;

  /* ---------- 저장 ---------- */
  // 설정값은 localStorage, 이미지가 들어가는 작업(바탕·영역·레이어)은 용량 큰 IndexedDB
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch (e) { return {}; } },
    set(v) { try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch (e) { /* 사생활 모드 등 */ } }
  };

  const work = (() => {
    const DB = 'dot2arca', ST = 'work', KEY = 'current';
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const q = indexedDB.open(DB, 1);
      q.onupgradeneeded = () => q.result.createObjectStore(ST);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    }));
    const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
      const t = db.transaction(ST, mode);
      const q = fn(t.objectStore(ST));
      t.oncomplete = () => res(q.result);
      t.onerror = () => rej(t.error);
    }));
    return {
      load: () => tx('readonly', s => s.get(KEY)),
      save: v => tx('readwrite', s => s.put(v, KEY)),
      clear: () => tx('readwrite', s => s.delete(KEY))
    };
  })();

  let restoring = true, saveTimer = 0;

  /** 지금 작업을 저장 가능한 형태로 (이미지는 원본 파일 그대로) */
  function snapshot() {
    return {
      v: 1,
      base: state.srcBlob ? { blob: state.srcBlob, name: state.srcName } : null,
      auto: $('auto').checked,
      dot: parseInt($('dot').value, 10) || 1,
      sel: state.sel,
      regions: state.regions.map(r => ({
        name: r.name, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1, kind: r.kind,
        content: r.content, html: r.html, open: r.open, layerName: r.layerName,
        layerBlob: r.layerBlob || null,
        layerGrid: !r.layerBlob && r.layer ? { W: r.layer.W, H: r.layer.H, px: r.layer.px } : null
      }))
    };
  }

  function saveNow() {
    clearTimeout(saveTimer); saveTimer = 0;
    work.save(snapshot()).catch(() => say('작업을 저장하지 못했어요. (사생활 보호 모드이거나 저장 공간이 부족해요)'));
  }

  function persist() {
    if (restoring) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 250);
  }

  // 저장 대기 중에 새로고침·탭 닫기를 하면 바로 저장
  window.addEventListener('pagehide', () => { if (saveTimer) saveNow(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && saveTimer) saveNow(); });

  /** 저장된 작업 불러오기. 없거나 깨졌으면 예시 */
  async function restore() {
    let w = null;
    try { w = await work.load(); } catch (e) { /* IndexedDB 못 씀 */ }
    if (!w || w.v !== 1) { sample(); restoring = false; return; }
    try {
      if (w.base) {
        state.src = await readImage(w.base.blob);
        state.srcBlob = w.base.blob; state.srcName = w.base.name;
        $('fname').textContent = `${w.base.name} · ${state.src.w}×${state.src.h}px`;
      } else {
        state.src = C.sampleImage(); state.srcBlob = null;
        $('fname').textContent = '예시 도트(16×16, 8배 확대본)를 쓰는 중';
      }
      $('auto').checked = w.auto !== false;
      $('dot').value = w.dot || 1;
      state.regions = [];
      for (const s of w.regions || []) {
        let layerSrc = null, layerErr = '';
        if (s.layerBlob) {
          try { layerSrc = await readImage(s.layerBlob); } catch (e) { layerErr = '저장된 레이어를 읽지 못했어요'; }
        }
        state.regions.push({
          id: uid++, name: s.name, x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, kind: s.kind === 'text' ? 'text' : 'layer',
          layerSrc, layerBlob: s.layerBlob || null, layerName: s.layerName || '', layer: s.layerGrid || null, layerErr,
          content: s.content || '', html: !!s.html, open: !!s.open
        });
      }
      state.sel = Math.min(Number.isInteger(w.sel) ? w.sel : -1, state.regions.length - 1);
      recompute();
      if (state.regions.length) say(`저장해 둔 작업을 불러왔어요 (영역 ${state.regions.length}개).`);
    } catch (e) {
      sample();
    }
    restoring = false;
  }

  function opts() {
    return {
      auto: $('auto').checked,
      dot: Math.max(1, parseInt($('dot').value, 10) || 1),
      alpha: +$('alpha').value,
      maxw: Math.max(16, parseInt($('maxw').value, 10) || 480),
      merge: $('merge').checked,
      mode: document.querySelector('input[name=mode]:checked').value,
      hint: $('hint').checked,
      hintColor: $('hintColor').value,
      boxBg: $('boxBg').value,
      boxFg: $('boxFg').value,
      boxFont: Math.max(8, Math.min(40, parseInt($('boxFont').value, 10) || 15))
    };
  }

  function saveOpts(o) {
    const { alpha, maxw, merge, mode, hint, hintColor, boxBg, boxFg, boxFont } = o;
    store.set({ alpha, maxw, merge, mode, hint, hintColor, boxBg, boxFg, boxFont });
  }

  function loadOpts() {
    const s = store.get();
    if (s.alpha) $('alpha').value = s.alpha;
    if (s.maxw) $('maxw').value = s.maxw;
    if (typeof s.merge === 'boolean') $('merge').checked = s.merge;
    if (s.mode === 'grad' || s.mode === 'block') document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
    if (typeof s.hint === 'boolean') $('hint').checked = s.hint;
    for (const k of ['hintColor', 'boxBg', 'boxFg']) if (/^#[0-9a-f]{6}$/i.test(s[k] || '')) $(k).value = s[k];
    if (s.boxFont) $('boxFont').value = s.boxFont;
  }

  const say = t => { $('msg').textContent = t; };
  const stat = (label, value) => `<span>${label} <b>${value}</b></span>`;

  /* ---------- 이미지 읽기 ---------- */
  function readImage(file) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//.test(file.type)) { reject(new Error('이미지 파일만 올릴 수 있어요.')); return; }
      const url = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => {
        URL.revokeObjectURL(url);
        const w = im.naturalWidth, h = im.naturalHeight;
        if (w * h > MAX_PIXELS) { reject(new Error('이미지가 너무 커요 (4096×4096 이하).')); return; }
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.imageSmoothingEnabled = false;
        x.drawImage(im, 0, 0);
        resolve({ w, h, d: x.getImageData(0, 0, w, h).data });
      };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지를 읽지 못했어요.')); };
      im.src = url;
    });
  }

  async function loadBase(file, name) {
    try {
      const s = await readImage(file);
      state.src = s;
      state.srcBlob = file; state.srcName = name || file.name || '붙여넣은 이미지';
      state.regions = []; state.sel = -1;
      $('fname').textContent = `${name || file.name || '붙여넣은 이미지'} · ${s.w}×${s.h}px`;
      $('auto').checked = true;
      renderList(); fillEditor();
      recompute();
    } catch (e) { say(e.message); }
  }

  /** 레이어 원본을 바탕과 같은 격자로 줄임 */
  function reduceLayer(r, o) {
    if (!state.g) return;
    const { W, H } = state.g;
    if (!r.layerSrc) {
      // 원본 없이 격자만 있는 레이어(예시)는 크기만 확인
      if (r.layer && (r.layer.W !== W || r.layer.H !== H)) r.layer = null;
      return;
    }
    r.layer = null; r.layerErr = '';
    const s = r.layerSrc;
    const sameSize = s.w === state.src.w && s.h === state.src.h;
    const dot = sameSize ? state.dot : C.detectDot(s, o.alpha);
    const L = C.reduce(s, dot, o.alpha);
    if (L.W !== W || L.H !== H) {
      r.layerErr = `레이어가 ${L.W}×${L.H}칸이라 바탕(${W}×${H}칸)과 안 맞아요`;
      return;
    }
    r.layer = L;
  }

  /* ---------- 계산·그리기 ---------- */

  /** 원본·축소 설정이 바뀌었을 때: 격자를 다시 만들고 그린다 */
  function recompute() {
    const o = opts();
    $('alphaV').textContent = o.alpha;
    if (!state.src) return;
    let dot = o.dot;
    if (o.auto) { dot = C.detectDot(state.src, o.alpha); $('dot').value = dot; }
    const g = C.reduce(state.src, dot, o.alpha);
    if (!g.W || !g.H) { say('도트 크기가 이미지보다 커요.'); return; }
    if (g.W > MAX_CELLS || g.H > MAX_CELLS) {
      say(`${g.W}×${g.H}칸은 너무 커요. 도트 한 칸 크기를 확인하거나 ${MAX_CELLS}칸 이하 이미지를 쓰세요.`);
      return;
    }
    state.g = g; state.dot = dot;
    state.regions = state.regions.map(r => C.clampRegion(r, g.W, g.H)).filter(Boolean);
    state.regions.forEach(r => reduceLayer(r, o));
    renderList(); fillEditor();
    render();
  }

  /** 코드와 미리보기를 다시 만든다 */
  function render() {
    const o = opts();
    saveOpts(o);
    persist();
    if (!state.g) return;
    const g = state.g;
    const r = C.build(g, o, state.regions);
    state.code = r.html;
    $('code').value = r.html;
    $('pv').innerHTML = r.html;
    if (state.view === 'edit') attachOverlay();

    const colors = C.countColors(g.px);
    const kb = new Blob([r.html]).size / 1024;
    $('stats').innerHTML =
      stat('칸', `${g.W}×${g.H}`) + stat('도트 크기', state.dot + 'px') + stat('색', colors.size) +
      stat('줄', r.rows) + stat('구간', r.runs.toLocaleString()) + stat('영역', r.details) +
      stat('코드', `${r.html.length.toLocaleString()}자 · ${kb < 1 ? kb.toFixed(2) : kb.toFixed(1)}KB`);
    const top = [...colors].sort((a, b) => b[1] - a[1]);
    $('pal').innerHTML = top.slice(0, 48).map(([k]) => `<i style="background:${C.hex(k)}" title="${C.hex(k)}"></i>`).join('') +
      (top.length > 48 ? `<span>외 ${top.length - 48}색</span>` : '');
    say(kb > 400 ? '코드가 꽤 길어요. 아카 글자 수 제한에 걸리면 그라디언트 방식이나 더 작은 원본을 써 보세요.' : '');
  }

  /* ---------- 영역 지정 덧판 ---------- */
  let drag = null;

  function attachOverlay() {
    const host = $('pv').firstElementChild;
    if (!host) return;
    host.style.position = 'relative';
    const ov = document.createElement('div');
    ov.className = 'ov';
    ov.id = 'ov';
    ov.style.height = 'auto';
    ov.style.bottom = 'auto';
    ov.style.aspectRatio = `${state.g.W} / ${state.g.H}`;   // 바탕 그림 부분만 덮음
    host.appendChild(ov);
    ov.addEventListener('pointerdown', onDown);
    ov.addEventListener('pointermove', onMove);
    ov.addEventListener('pointerup', onUp);
    ov.addEventListener('pointercancel', () => { drag = null; drawBoxes(); });
    drawBoxes();
  }

  const box = (x0, y0, x1, y1, cls, label) => {
    const { W, H } = state.g;
    const p = (n, d) => (n / d * 100) + '%';
    return `<div class="rg ${cls}" style="left:${p(x0, W)};top:${p(y0, H)};width:${p(x1 - x0, W)};height:${p(y1 - y0, H)}">${label ? `<span>${label}</span>` : ''}</div>`;
  };

  function drawBoxes() {
    const ov = $('ov');
    if (!ov) return;
    let h = state.regions.map((r, i) => box(r.x0, r.y0, r.x1, r.y1, i === state.sel ? 'sel' : '', i + 1)).join('');
    if (drag && drag.moved) {
      const a = drag.a, b = drag.b;
      h += box(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x) + 1, Math.max(a.y, b.y) + 1, 'drag', '');
    }
    ov.innerHTML = h;
  }

  function cellAt(e) {
    const b = $('ov').getBoundingClientRect();
    const { W, H } = state.g;
    return {
      x: Math.max(0, Math.min(W - 1, Math.floor((e.clientX - b.left) / b.width * W))),
      y: Math.max(0, Math.min(H - 1, Math.floor((e.clientY - b.top) / b.height * H)))
    };
  }

  function onDown(e) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const c = cellAt(e);
    drag = { a: c, b: c, moved: false };
  }

  function onMove(e) {
    if (!drag) return;
    const c = cellAt(e);
    if (c.x !== drag.b.x || c.y !== drag.b.y) { drag.b = c; drag.moved = true; drawBoxes(); }
  }

  function onUp(e) {
    if (!drag) return;
    const { a, b, moved } = drag;
    drag = null;
    if (!moved) {
      // 그냥 누름: 위에 있는(나중) 영역부터 찾아 선택, 없으면 한 칸짜리 영역
      for (let i = state.regions.length - 1; i >= 0; i--) {
        const r = state.regions[i];
        if (a.x >= r.x0 && a.x < r.x1 && a.y >= r.y0 && a.y < r.y1) { select(i); return; }
      }
    }
    addRegion(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x) + 1, Math.max(a.y, b.y) + 1);
  }

  /* ---------- 영역 목록·편집 ---------- */
  function addRegion(x0, y0, x1, y1) {
    const n = state.regions.length + 1;
    state.regions.push({ id: uid++, name: `영역 ${n} 표시 / 숨기기`, x0, y0, x1, y1, kind: 'layer', layerSrc: null, layerBlob: null, layerName: '', layer: null, layerErr: '', content: '', html: false, open: false });
    select(state.regions.length - 1);
    render();
  }

  function select(i) {
    state.sel = i;
    renderList(); fillEditor(); drawBoxes();
    persist();
  }

  function renderList() {
    const rs = state.regions;
    $('rcount').textContent = rs.length + '개';
    $('rempty').hidden = rs.length > 0;
    $('rlist').innerHTML = rs.map((r, i) => {
      const need = r.kind === 'layer' ? (r.layerErr ? '레이어 크기 안 맞음' : r.layer ? '' : '레이어 없음') : (r.content ? '' : '글 없음');
      return `<li><button type="button" data-i="${i}" class="${i === state.sel ? 'sel' : ''}">` +
        `<span class="n">${i + 1}</span><span class="t">${C.esc(r.name || '이름 없음')}</span>` +
        `<span class="m${need ? ' warn' : ''}">${need || `${r.x1 - r.x0}×${r.y1 - r.y0}`}</span></button></li>`;
    }).join('');
  }

  function cur() { return state.regions[state.sel]; }

  function fillEditor() {
    const r = cur();
    $('red').hidden = !r;
    if (!r) return;
    $('rName').value = r.name;
    $('rX').value = r.x0; $('rY').value = r.y0;
    $('rW').value = r.x1 - r.x0; $('rH').value = r.y1 - r.y0;
    document.querySelector(`input[name=rKind][value=${r.kind}]`).checked = true;
    $('rFname').textContent = r.layerErr || (r.layerName ? r.layerName : '아직 없음');
    $('rContent').value = r.content;
    $('rHtml').checked = r.html;
    $('rOpen').checked = r.open;
    $('rLayerBox').hidden = r.kind !== 'layer';
    $('rTextBox').hidden = r.kind !== 'text';
  }

  /** 편집 칸 → 영역 */
  function readEditor() {
    const r = cur();
    if (!r || !state.g) return;
    const int = (id, d) => { const v = parseInt($(id).value, 10); return Number.isFinite(v) ? v : d; };
    const x0 = int('rX', r.x0), y0 = int('rY', r.y0);
    const c = C.clampRegion({ x0, y0, x1: x0 + Math.max(1, int('rW', 1)), y1: y0 + Math.max(1, int('rH', 1)) }, state.g.W, state.g.H);
    Object.assign(r, {
      name: $('rName').value,
      x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1,
      kind: document.querySelector('input[name=rKind]:checked').value,
      content: $('rContent').value,
      html: $('rHtml').checked,
      open: $('rOpen').checked
    });
    $('rLayerBox').hidden = r.kind !== 'layer';
    $('rTextBox').hidden = r.kind !== 'text';
    renderList();
    render();
  }

  function deleteRegion() {
    if (state.sel < 0) return;
    state.regions.splice(state.sel, 1);
    state.sel = Math.min(state.sel, state.regions.length - 1);
    renderList(); fillEditor(); render();
  }

  async function loadLayer(file) {
    const r = cur();
    if (!r) return;
    try {
      r.layerSrc = await readImage(file);
      r.layerBlob = file;
      r.layerName = `${file.name || '붙여넣은 이미지'} · ${r.layerSrc.w}×${r.layerSrc.h}px`;
      r.kind = 'layer';
      reduceLayer(r, opts());
      if (r.layerErr) say(r.layerErr);
      renderList(); fillEditor(); render();
    } catch (e) { say(e.message); }
  }

  /* ---------- 복사·저장 ---------- */
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      const t = $('code'); t.value = text; t.focus(); t.select();
      try { return document.execCommand('copy'); } catch (e2) { return false; }
    }
  }

  function download(text, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------- 예시 ---------- */
  function sample() {
    state.src = C.sampleImage();
    state.srcBlob = null; state.srcName = '';
    state.sel = -1;
    $('fname').textContent = '예시 도트(16×16, 8배 확대본)를 쓰는 중';
    state.regions = [{
      id: uid++, name: '눈 감기 / 뜨기', x0: 4, y0: 4, x1: 12, y1: 7, kind: 'layer',
      layerSrc: null, layerBlob: null, layerName: '예시 레이어 (눈 감기)', layer: C.sampleLayer(), layerErr: '', content: '', html: false, open: false
    }];
    recompute();
  }

  /* ---------- 이벤트 ---------- */
  $('file').addEventListener('change', e => { if (e.target.files[0]) loadBase(e.target.files[0]); e.target.value = ''; });
  $('rFile').addEventListener('change', e => { if (e.target.files[0]) loadLayer(e.target.files[0]); e.target.value = ''; });

  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('on'); }));
  ['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); if (ev === 'drop' || !e.relatedTarget) drop.classList.remove('on'); }));
  document.addEventListener('drop', e => {
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (!f) return;
    // 레이어 올리는 칸 위에 놓으면 레이어로, 아니면 바탕으로
    if (e.target.closest && e.target.closest('#rLayerBox') && cur()) loadLayer(f); else loadBase(f);
  });
  document.addEventListener('paste', e => {
    const it = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.type.startsWith('image/'));
    if (it) loadBase(it.getAsFile());
  });

  $('dot').addEventListener('input', () => { $('auto').checked = false; recompute(); });
  ['auto', 'alpha'].forEach(id => $(id).addEventListener('input', recompute));
  ['maxw', 'merge', 'hint', 'hintColor', 'boxBg', 'boxFg', 'boxFont'].forEach(id => $(id).addEventListener('input', render));
  document.querySelectorAll('input[name=mode]').forEach(r => r.addEventListener('change', render));

  document.querySelectorAll('input[name=view]').forEach(r => r.addEventListener('change', () => {
    state.view = document.querySelector('input[name=view]:checked').value;
    $('viewHint').textContent = state.view === 'edit'
      ? '그림 위를 끌어서 누를 영역을 만드세요.'
      : '아카에서처럼 그림을 눌러 보세요.';
    render();
  }));

  $('rlist').addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) select(+b.dataset.i); });
  ['rName', 'rX', 'rY', 'rW', 'rH', 'rContent', 'rHtml', 'rOpen'].forEach(id => $(id).addEventListener('input', readEditor));
  document.querySelectorAll('input[name=rKind]').forEach(r => r.addEventListener('change', readEditor));
  $('rDel').addEventListener('click', deleteRegion);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Delete' || state.sel < 0) return;
    if (e.target.closest('input, textarea, select')) return;
    deleteRegion();
  });

  $('copyBtn').addEventListener('click', async () => {
    if (!state.code) return;
    $('code').value = state.code;
    say(await copy(state.code) ? `복사했어요 (${state.code.length.toLocaleString()}자). 아카 HTML 편집 모드에 붙여 넣으세요.` : '복사가 막혔어요. 코드 칸을 직접 선택해 복사하세요.');
  });
  $('resetBtn').addEventListener('click', () => {
    if (!confirm('지금 작업(바탕 이미지와 영역)을 지우고 예시로 되돌릴까요?')) return;
    work.clear().catch(() => {});
    sample();
    say('예시로 되돌렸어요.');
  });
  $('saveBtn').addEventListener('click', () => { if (state.code) download(state.code, 'arca-dot.txt'); });
  $('testBtn').addEventListener('click', async () => {
    const t = C.testCode(opts());
    $('code').value = t;
    say(await copy(t)
      ? '테스트 코드를 복사했어요. 아카에 올려서 A~D가 되는지 확인하세요. (다시 이미지 코드를 보려면 설정을 아무거나 바꾸세요)'
      : '테스트 코드를 코드 칸에 넣었어요. 직접 복사하세요.');
  });

  loadOpts();
  restore();
})();
