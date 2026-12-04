/* 화면 동작: 바탕·레이어 이미지 읽기, 레이어 배치(드래그)·순서, 미리보기, 자동 저장, 복사 */
(function () {
  'use strict';

  const C = window.DotCore;
  const $ = id => document.getElementById(id);
  const MAX_CELLS = 512;
  const MAX_PIXELS = 4096 * 4096;
  const STORE_KEY = 'dot2arca';

  /*
   * 레이어: {
   *   id, name,
   *   src, blob, fileName,      원본 픽셀·파일 (예시 레이어는 src 없이 preset 격자)
   *   preset,                   원본 없이 바로 쓰는 격자 (예시용)
   *   dot, auto, trim,          도트 크기, 도트 자동, 투명 여백 잘라내기
   *   x, y,                     바탕 위 위치 (칸)
   *   open, visible,            결과에서 처음부터 펼침, 배치 화면에서 보이기
   *   full, box, grid, thumb,   계산값: 전체 격자, 그림 상자, 실제 쓰는 격자, 미리보기 그림
   *   err, cov                  계산값: 문제, 누를 수 있는 칸 {total, free}
   * }
   * state.layers 순서 = 뒤 → 앞 (목록에는 거꾸로 보여 줌)
   */
  const state = {
    src: null, srcBlob: null, srcName: '',
    g: null, dot: 1, baseThumb: '',
    layers: [],
    sel: 0,            // 선택한 레이어 id (0 = 없음)
    view: 'edit',
    code: ''
  };
  let uid = 1;

  const say = t => { $('msg').textContent = t; };
  const stat = (label, value) => `<span>${label} <b>${value}</b></span>`;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const byId = id => state.layers.find(l => l.id === id);
  const cur = () => byId(state.sel);

  /* ---------- 설정 저장 (localStorage) ---------- */
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch (e) { return {}; } },
    set(v) { try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch (e) { /* 사생활 모드 등 */ } }
  };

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
      openNew: $('openNew').checked,
      hide: document.querySelector('input[name=hide]:checked').value,
      fillOn: $('fillOn').checked,
      fillColor: $('fillColor').value,
      fill: $('fillOn').checked ? parseInt($('fillColor').value.slice(1), 16) : null
    };
  }

  function saveOpts(o) {
    const { alpha, maxw, merge, mode, hint, hintColor, openNew, hide, fillOn, fillColor } = o;
    store.set({ alpha, maxw, merge, mode, hint, hintColor, openNew, hide, fillOn, fillColor });
  }

  function loadOpts() {
    const s = store.get();
    if (s.alpha) $('alpha').value = s.alpha;
    if (s.maxw) $('maxw').value = s.maxw;
    if (typeof s.merge === 'boolean') $('merge').checked = s.merge;
    if (s.mode === 'grad' || s.mode === 'block') document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
    if (typeof s.hint === 'boolean') $('hint').checked = s.hint;
    if (/^#[0-9a-f]{6}$/i.test(s.hintColor || '')) $('hintColor').value = s.hintColor;
    if (typeof s.openNew === 'boolean') $('openNew').checked = s.openNew;
    if (s.hide === 'push' || s.hide === 'cover') document.querySelector(`input[name=hide][value=${s.hide}]`).checked = true;
    if (typeof s.fillOn === 'boolean') $('fillOn').checked = s.fillOn;
    if (/^#[0-9a-f]{6}$/i.test(s.fillColor || '')) $('fillColor').value = s.fillColor;
  }

  /* ---------- 작업 저장 (IndexedDB: 이미지 원본 파일째) ---------- */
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

  function snapshot() {
    return {
      v: 2,
      base: state.srcBlob ? { blob: state.srcBlob, name: state.srcName } : null,
      auto: $('auto').checked,
      dot: parseInt($('dot').value, 10) || 1,
      sel: state.layers.findIndex(l => l.id === state.sel),
      layers: state.layers.map(l => ({
        name: l.name, blob: l.blob || null, fileName: l.fileName, preset: l.blob ? null : l.preset,
        dot: l.dot, auto: l.auto, trim: l.trim, x: l.x, y: l.y, open: l.open, visible: l.visible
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

  window.addEventListener('pagehide', () => { if (saveTimer) saveNow(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && saveTimer) saveNow(); });

  async function restore() {
    let w = null;
    try { w = await work.load(); } catch (e) { /* IndexedDB 못 씀 */ }
    if (!w || w.v !== 2) { sample(); restoring = false; return; }
    try {
      if (w.base) {
        state.src = await readImage(w.base.blob);
        state.srcBlob = w.base.blob; state.srcName = w.base.name;
        $('fname').textContent = `${w.base.name} · ${state.src.w}×${state.src.h}px`;
      } else {
        state.src = C.sampleImage(); state.srcBlob = null; state.srcName = '';
        $('fname').textContent = '예시 도트(16×16, 8배 확대본)를 쓰는 중';
      }
      $('auto').checked = w.auto !== false;
      $('dot').value = w.dot || 1;
      state.layers = [];
      for (const s of w.layers || []) {
        let src = null;
        if (s.blob) { try { src = await readImage(s.blob); } catch (e) { continue; } }
        else if (!s.preset) continue;
        state.layers.push(newLayer({ ...s, src }));
      }
      state.sel = (state.layers[w.sel] || {}).id || 0;
      recompute();
      if (state.layers.length) say(`저장해 둔 작업을 불러왔어요 (레이어 ${state.layers.length}개).`);
    } catch (e) {
      sample();
    }
    restoring = false;
  }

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

  /** 칸 격자 → 미리보기용 PNG 주소 */
  function gridURL(L) {
    const c = document.createElement('canvas');
    c.width = L.W; c.height = L.H;
    const x = c.getContext('2d');
    const im = x.createImageData(L.W, L.H);
    for (let i = 0; i < L.px.length; i++) {
      const k = L.px[i];
      if (k < 0) continue;
      im.data[i * 4] = k >> 16 & 255; im.data[i * 4 + 1] = k >> 8 & 255; im.data[i * 4 + 2] = k & 255; im.data[i * 4 + 3] = 255;
    }
    x.putImageData(im, 0, 0);
    return c.toDataURL();
  }

  const baseName = f => (f.name || '붙여넣은 이미지').replace(/\.[a-z0-9]+$/i, '');

  async function loadBase(file) {
    try {
      const s = await readImage(file);
      state.src = s;
      state.srcBlob = file; state.srcName = file.name || '붙여넣은 이미지';
      $('fname').textContent = `${state.srcName} · ${s.w}×${s.h}px`;
      $('auto').checked = true;
      recompute();
      const out = state.layers.filter(l => l.err);
      if (out.length) say(`새 바탕보다 큰 레이어 ${out.length}개는 코드에서 빠졌어요: ${out.map(l => l.name).join(', ')}`);
    } catch (e) { say(e.message); }
  }

  /* ---------- 레이어 ---------- */
  function newLayer(s) {
    return {
      id: uid++, name: s.name || '레이어', src: s.src || null, blob: s.blob || null, fileName: s.fileName || '',
      preset: s.preset || null, dot: s.dot || 1, auto: s.auto !== false, trim: s.trim !== false,
      x: s.x | 0, y: s.y | 0, open: !!s.open, visible: s.visible !== false,
      full: null, box: null, grid: null, thumb: '', err: '', cov: null
    };
  }

  /**
   * 레이어 도트 크기. 자동이면: 레이어 자체 감지값이 바탕 도트의 배수면 바탕과 같은 배율로 본다
   * (단색 덩어리가 많으면 감지값이 실제보다 크게 나오기 때문). 아니면 자체 감지값.
   */
  function layerDot(l, alpha) {
    if (!l.auto) return l.dot;
    const own = C.detectDot(l.src, alpha), base = state.dot;
    return own % base === 0 ? base : own;
  }

  /** 크기 문제 설명. 괜찮으면 '' */
  function sizeProblem(L) {
    const { W, H } = state.g;
    const wo = L.W > W, ho = L.H > H;
    if (!wo && !ho) return '';
    return wo && ho ? '가로·세로 모두' : wo ? '가로가' : '세로가';
  }

  /** 원본 → 격자, 잘라내기, 크기 확인 */
  function derive(l, alpha) {
    l.err = '';
    let full = null;
    if (l.src) {
      l.dot = layerDot(l, alpha);
      const L = C.reduce(l.src, l.dot, alpha);
      if (L.W && L.H) full = L;
    } else full = l.preset;
    if (!full) { l.err = '도트 크기가 이미지보다 커요'; l.grid = null; return; }
    l.full = full;
    l.box = C.trimBox(full) || { x: 0, y: 0, w: full.W, h: full.H };
    l.grid = l.trim ? C.crop(full, l.box) : full;
    l.thumb = gridURL(l.grid);
    const p = sizeProblem(full);
    if (p) { l.err = `${p} 바탕보다 커서 빠짐`; return; }
    l.x = clamp(l.x, 0, state.g.W - l.grid.W);
    l.y = clamp(l.y, 0, state.g.H - l.grid.H);
  }

  function sizeAlert(name, L, dot) {
    const { W, H } = state.g;
    alert(`"${name}" 레이어는 ${sizeProblem(L)} 바탕보다 커서 올릴 수 없어요.\n\n` +
      `레이어: 가로 ${L.W}칸 × 세로 ${L.H}칸\n바탕: 가로 ${W}칸 × 세로 ${H}칸\n(레이어 도트 한 칸 ${dot}px 기준)\n\n` +
      `레이어는 바탕 크기 이하로, 바탕과 같은 배율로 저장한 이미지를 올려 주세요.`);
  }

  async function addLayers(files) {
    if (!state.g) return;
    const o = opts();
    let added = 0;
    for (const f of files) {
      let src;
      try { src = await readImage(f); } catch (e) { say(e.message); continue; }
      const l = newLayer({ name: baseName(f), src, blob: f, fileName: `${f.name || '붙여넣은 이미지'} · ${src.w}×${src.h}px`, open: o.openNew });
      derive(l, o.alpha);
      if (!l.grid) { say(`"${l.name}": ${l.err}`); continue; }
      if (l.err) { sizeAlert(l.name, l.full, l.dot); continue; }
      // 바탕과 같은 크기로 그린 레이어는 그 자리에, 아니면 가운데에
      const { W, H } = state.g;
      if (l.full.W === W && l.full.H === H) { l.x = l.trim ? l.box.x : 0; l.y = l.trim ? l.box.y : 0; }
      else { l.x = (W - l.grid.W) >> 1; l.y = (H - l.grid.H) >> 1; }
      state.layers.push(l);
      state.sel = l.id;
      added++;
    }
    if (added) { fillProps(); render(); say(`레이어 ${added}개를 맨 앞에 추가했어요. 배치 화면에서 끌어서 자리를 잡으세요.`); }
  }

  function deleteLayer() {
    const i = state.layers.findIndex(l => l.id === state.sel);
    if (i < 0) return;
    state.layers.splice(i, 1);
    const next = state.layers[Math.min(i, state.layers.length - 1)];
    state.sel = next ? next.id : 0;
    fillProps(); render();
  }

  function reorder(how) {
    const a = state.layers, i = a.findIndex(l => l.id === state.sel);
    if (i < 0) return;
    const j = { front: a.length - 1, up: Math.min(a.length - 1, i + 1), down: Math.max(0, i - 1), back: 0 }[how];
    if (j === i) return;
    const [l] = a.splice(i, 1);
    a.splice(j, 0, l);
    render();
  }

  function moveTo(l, x, y) {
    const { W, H } = state.g;
    x = clamp(x, 0, W - l.grid.W); y = clamp(y, 0, H - l.grid.H);
    if (x === l.x && y === l.y) return false;
    l.x = x; l.y = y;
    return true;
  }

  /* ---------- 계산·그리기 ---------- */

  /** 바탕·축소 설정이 바뀌었을 때 */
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
    state.baseThumb = gridURL(g);
    state.layers.forEach(l => derive(l, o.alpha));
    fillProps();
    render();
  }

  const usable = () => state.layers.filter(l => l.grid && !l.err);

  /** 코드·미리보기·목록을 다시 만든다 */
  function render() {
    const o = opts();
    showHide(o);
    saveOpts(o);
    persist();
    if (!state.g) return;
    const g = state.g;
    const ok = usable();
    const cov = C.coverage(ok, g.W, g.H);
    const r = C.build(g, o, ok);
    state.layers.forEach(l => { l.cov = null; l.stuck = 0; l.filled = 0; });
    ok.forEach((l, i) => { l.cov = cov[i]; l.stuck = r.stuck[i]; l.filled = r.filled[i]; });
    state.code = r.html;
    $('code').value = r.html;
    if (state.view === 'edit') {
      $('pv').innerHTML = C.build(g, o, []).html;
      attachOverlay();
    } else $('pv').innerHTML = r.html;

    renderList();

    const colors = C.countColors(g.px);
    const kb = new Blob([r.html]).size / 1024;
    $('stats').innerHTML =
      stat('칸', `${g.W}×${g.H}`) + stat('도트 크기', state.dot + 'px') + stat('색', colors.size) +
      stat('줄', r.rows) + stat('레이어', r.details) +
      stat('코드', `${r.html.length.toLocaleString()}자 · ${kb < 1 ? kb.toFixed(2) : kb.toFixed(1)}KB`);
    const top = [...colors].sort((a, b) => b[1] - a[1]);
    $('pal').innerHTML = top.slice(0, 48).map(([k]) => `<i style="background:${C.hex(k)}" title="${C.hex(k)}"></i>`).join('') +
      (top.length > 48 ? `<span>외 ${top.length - 48}색</span>` : '');
    if (kb > 400) say('코드가 꽤 길어요. 아카 글자 수 제한에 걸리면 그라디언트 방식이나 더 작은 원본을 써 보세요.');
  }

  const HIDE_HINT = {
    push: '아카는 글을 올릴 때 &lt;details&gt;의 open을 지워요. 그래서 레이어를 처음부터 보이게 그려 두고, 누르면 생기는 빈 칸으로 그림을 자리 밖으로 밀어내 숨겨요. 숨기면 뒤의 투명한 자리도 그대로 투명해요. overflow:hidden을 쓰니 <b>서식 테스트 코드</b>의 E가 아카에서 되는지 한 번 확인하세요.',
    cover: '레이어를 바탕에 미리 그려 두고, 누르면 그 자리를 원래 그림으로 덮어 숨겨요. 바탕이 투명한 자리는 덮을 그림이 없어서 배경색으로 덮어요. 밀어내기(E)가 아카에서 안 될 때만 쓰세요.'
  };
  /** 숨기는 방식 설명과 배경색 칸 */
  function showHide(o) {
    $('hideHint').innerHTML = HIDE_HINT[o.hide];
    $('fillRow').hidden = o.hide !== 'cover';
  }

  /** 레이어 상태 한 줄 */
  function layerStatus(l) {
    if (l.err) return { t: l.err, bad: true };
    const size = `${l.grid.W}×${l.grid.H}칸${l.open ? ' · 처음에 보임' : ''}`;
    if (!l.cov) return { t: size };
    if (l.stuck && l.cov.free) return { t: `${size} · 투명 바탕 위 ${l.stuck}칸은 숨겨지지 않음`, warn: true };
    if (l.filled && l.cov.free === l.cov.total) return { t: `${size} · 숨길 때 ${l.filled}칸은 배경색` };
    if (l.cov.free === 0) return { t: '누를 수 없음 · 앞 레이어에 완전히 가려짐', bad: true };
    if (l.cov.free < l.cov.total) return { t: `${size} · 누를 수 있는 칸 ${l.cov.free}/${l.cov.total}`, warn: true };
    return { t: size };
  }

  const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2" opacity=".35"/><path d="M4 20 20 4" stroke="currentColor" stroke-width="2"/></svg>';

  function renderList() {
    const front = [...state.layers].reverse();
    $('lempty').hidden = front.length > 0;
    $('layers').innerHTML = front.map(l => {
      const s = layerStatus(l);
      return `<li class="ly${l.id === state.sel ? ' sel' : ''}">` +
        `<button type="button" class="eye" data-eye="${l.id}" aria-pressed="${l.visible}" title="배치 화면에서 ${l.visible ? '숨기기' : '보이기'}">${l.visible ? EYE : EYE_OFF}</button>` +
        `<button type="button" class="pick" data-id="${l.id}">` +
        `<span class="th">${l.thumb ? `<img src="${l.thumb}" alt="">` : ''}</span>` +
        `<span class="tx"><span class="t">${C.esc(l.name || '이름 없음')}</span><span class="m${s.bad ? ' bad' : s.warn ? ' warn' : ''}">${s.t}</span></span>` +
        `</button></li>`;
    }).join('') +
      `<li class="ly base"><span class="eye"></span><span class="pick"><span class="th">${state.baseThumb ? `<img src="${state.baseThumb}" alt="">` : ''}</span>` +
      `<span class="tx"><span class="t">바탕</span><span class="m">${state.g ? `${state.g.W}×${state.g.H}칸 · 맨 뒤 고정` : ''}</span></span></span></li>`;
  }

  function fillProps() {
    const l = cur();
    $('lprops').hidden = !l;
    if (!l) return;
    $('lName').value = l.name;
    $('lX').value = l.x; $('lY').value = l.y;
    $('lSize').textContent = l.grid ? `· ${l.grid.W}×${l.grid.H}칸` : '';
    $('lDot').value = l.dot; $('lDot').disabled = !l.src;
    $('lAuto').checked = l.auto; $('lAuto').disabled = !l.src;
    $('lTrim').checked = l.trim;
    $('lOpen').checked = l.open;
  }

  function select(id) {
    if (state.sel === id) return;
    state.sel = id;
    fillProps(); renderList(); drawOverlay(); persist();
  }

  /* ---------- 배치 화면 (드래그) ---------- */
  let drag = null;

  function attachOverlay() {
    const host = $('pv').firstElementChild;
    if (!host) return;
    host.style.position = 'relative';
    const ov = document.createElement('div');
    ov.className = 'ov';
    ov.id = 'ov';
    ov.style.aspectRatio = `${state.g.W} / ${state.g.H}`;   // 바탕 그림 부분만 덮음
    host.appendChild(ov);
    ov.addEventListener('pointerdown', onDown);
    ov.addEventListener('pointermove', onMove);
    ov.addEventListener('pointerup', onUp);
    ov.addEventListener('pointercancel', onUp);
    drawOverlay();
  }

  const P = (n, d) => (n / d * 100) + '%';

  function placeEl(el, l) {
    const { W, H } = state.g;
    el.style.left = P(l.x, W); el.style.top = P(l.y, H);
    el.style.width = P(l.grid.W, W); el.style.height = P(l.grid.H, H);
  }

  function drawOverlay() {
    const ov = $('ov');
    if (!ov) return;
    ov.textContent = '';
    for (const l of usable()) {
      const el = document.createElement('div');
      const s = layerStatus(l);
      el.className = 'lyr' + (l.id === state.sel ? ' sel' : '') + (s.bad ? ' bad' : '') + (l.visible ? '' : ' off');
      el.dataset.id = l.id;
      if (l.visible) { const im = new Image(); im.src = l.thumb; im.alt = ''; im.draggable = false; el.appendChild(im); }
      if (l.id === state.sel || s.bad) {
        const tag = document.createElement('span');
        tag.textContent = s.bad ? `${l.name} · 누를 수 없음` : l.name;
        el.appendChild(tag);
      }
      placeEl(el, l);
      ov.appendChild(el);
    }
  }

  function cellAt(e) {
    const b = $('ov').getBoundingClientRect();
    return {
      x: Math.floor((e.clientX - b.left) / b.width * state.g.W),
      y: Math.floor((e.clientY - b.top) / b.height * state.g.H)
    };
  }

  /** 그 칸에 있는 맨 앞 레이어 (배치 화면에서 숨긴 레이어는 빼고) */
  function hitLayer(c) {
    const ok = usable();
    for (let i = ok.length - 1; i >= 0; i--) {
      const l = ok[i];
      if (l.visible && c.x >= l.x && c.x < l.x + l.grid.W && c.y >= l.y && c.y < l.y + l.grid.H) return l;
    }
    return null;
  }

  function onDown(e) {
    if (e.button !== 0) return;
    const c = cellAt(e);
    const l = hitLayer(c);
    if (!l) { select(0); return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    select(l.id);
    drag = { id: l.id, dx: c.x - l.x, dy: c.y - l.y, moved: false };
    $('ov').classList.add('dragging');
  }

  function onMove(e) {
    if (!drag) return;
    const l = byId(drag.id);
    const c = cellAt(e);
    if (!moveTo(l, c.x - drag.dx, c.y - drag.dy)) return;
    drag.moved = true;
    const el = $('ov').querySelector(`[data-id="${l.id}"]`);
    if (el) placeEl(el, l);
    $('lX').value = l.x; $('lY').value = l.y;
  }

  function onUp() {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    $('ov') && $('ov').classList.remove('dragging');
    if (moved) render();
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
    $('fname').textContent = '예시 도트(16×16, 8배 확대본)를 쓰는 중';
    $('auto').checked = true;
    const preset = C.sampleLayer();
    const box = C.trimBox(preset);
    state.layers = [newLayer({ name: '눈 감기 / 뜨기', preset, auto: false, trim: true, x: box.x, y: box.y })];
    state.sel = state.layers[0].id;
    recompute();
  }

  /* ---------- 이벤트 ---------- */
  $('file').addEventListener('change', e => { if (e.target.files[0]) loadBase(e.target.files[0]); e.target.value = ''; });
  $('lfile').addEventListener('change', e => { addLayers([...e.target.files]); e.target.value = ''; });

  // 레이어 카드 위에 놓으면 레이어 추가, 그 밖은 바탕 바꾸기
  const layerCard = $('layers').closest('.card');
  const drop = $('drop');
  const dropTarget = e => (e.target.closest && e.target.closest('.card') === layerCard) ? layerCard : drop;
  document.addEventListener('dragover', e => {
    e.preventDefault();
    const t = dropTarget(e);
    drop.classList.toggle('on', t === drop);
    layerCard.classList.toggle('on', t === layerCard);
  });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) { drop.classList.remove('on'); layerCard.classList.remove('on'); } });
  document.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('on'); layerCard.classList.remove('on');
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])];
    if (!files.length) return;
    if (dropTarget(e) === layerCard) addLayers(files); else loadBase(files[0]);
  });
  document.addEventListener('paste', e => {
    const it = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.type.startsWith('image/'));
    if (it) loadBase(it.getAsFile());
  });

  $('dot').addEventListener('input', () => { $('auto').checked = false; recompute(); });
  ['auto', 'alpha'].forEach(id => $(id).addEventListener('input', recompute));
  ['maxw', 'merge', 'hint', 'hintColor', 'fillOn', 'fillColor'].forEach(id => $(id).addEventListener('input', render));
  document.querySelectorAll('input[name=mode], input[name=hide]').forEach(r => r.addEventListener('change', render));

  const VIEW_HINT = {
    edit: '레이어를 끌어서 옮기세요. 방향키로 1칸씩 움직여요.',
    test: '아카에서처럼 그림을 눌러 보세요.'
  };
  $('viewHint').textContent = VIEW_HINT.edit;
  document.querySelectorAll('input[name=view]').forEach(r => r.addEventListener('change', () => {
    state.view = document.querySelector('input[name=view]:checked').value;
    $('viewHint').textContent = VIEW_HINT[state.view];
    render();
  }));

  // 레이어 목록
  $('layers').addEventListener('click', e => {
    const eye = e.target.closest('[data-eye]');
    if (eye) { const l = byId(+eye.dataset.eye); l.visible = !l.visible; render(); return; }
    const pick = e.target.closest('[data-id]');
    if (pick) select(+pick.dataset.id);
  });
  document.querySelectorAll('[data-ord]').forEach(b => b.addEventListener('click', () => reorder(b.dataset.ord)));

  // 레이어 속성
  $('lName').addEventListener('input', () => { const l = cur(); if (l) { l.name = $('lName').value; render(); } });
  ['lX', 'lY'].forEach(id => $(id).addEventListener('input', () => {
    const l = cur(); if (!l || !l.grid || l.err) return;
    const v = id => { const n = parseInt($(id).value, 10); return Number.isFinite(n) ? n : 0; };
    moveTo(l, v('lX'), v('lY'));
    render();
  }));
  ['lX', 'lY'].forEach(id => $(id).addEventListener('change', fillProps));   // 범위 밖 값은 고쳐서 보여 줌
  $('lDot').addEventListener('change', () => {
    const l = cur(); if (!l || !l.src) return;
    const before = { dot: l.dot, auto: l.auto };
    l.dot = Math.max(1, parseInt($('lDot').value, 10) || 1); l.auto = false;
    derive(l, opts().alpha);
    if (l.err && l.full) {
      sizeAlert(l.name, l.full, l.dot);
      Object.assign(l, before);
      derive(l, opts().alpha);
    }
    fillProps(); render();
  });
  $('lAuto').addEventListener('change', () => {
    const l = cur(); if (!l) return;
    l.auto = $('lAuto').checked;
    derive(l, opts().alpha); fillProps(); render();
  });
  $('lTrim').addEventListener('change', () => {
    const l = cur(); if (!l || !l.box) return;
    // 보이는 그림이 제자리에 있도록 위치를 그림 상자만큼 옮긴다
    const on = $('lTrim').checked;
    l.trim = on;
    l.x += on ? l.box.x : -l.box.x;
    l.y += on ? l.box.y : -l.box.y;
    derive(l, opts().alpha); fillProps(); render();
  });
  $('lOpen').addEventListener('change', () => { const l = cur(); if (l) { l.open = $('lOpen').checked; render(); } });
  $('lDel').addEventListener('click', deleteLayer);
  const setAllOpen = open => {
    if (!state.layers.length) return;
    state.layers.forEach(l => { l.open = open; });
    fillProps(); render();
    say(open ? '모든 레이어가 처음부터 보여요. 누르면 숨겨져요. 눌러 보기에서 확인해 보세요.' : '모든 레이어가 처음엔 숨어 있어요. 누르면 나타나요.');
  };
  $('openAll').addEventListener('click', () => setAllOpen(true));
  $('closeAll').addEventListener('click', () => setAllOpen(false));
  $('openNew').addEventListener('change', () => saveOpts(opts()));

  // 키보드: 방향키 이동, Delete 삭제
  document.addEventListener('keydown', e => {
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    const l = cur();
    if (!l || !l.grid || l.err) return;
    const step = e.shiftKey ? 5 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (d) {
      e.preventDefault();
      if (moveTo(l, l.x + d[0], l.y + d[1])) { fillProps(); render(); }
    } else if (e.key === 'Delete') deleteLayer();
  });

  $('copyBtn').addEventListener('click', async () => {
    if (!state.code) return;
    $('code').value = state.code;
    say(await copy(state.code) ? `복사했어요 (${state.code.length.toLocaleString()}자). 아카 HTML 편집 모드에 붙여 넣으세요.` : '복사가 막혔어요. 코드 칸을 직접 선택해 복사하세요.');
  });
  $('resetBtn').addEventListener('click', () => {
    if (!confirm('지금 작업(바탕 이미지와 레이어)을 지우고 예시로 되돌릴까요?')) return;
    work.clear().catch(() => {});
    sample();
    say('예시로 되돌렸어요.');
  });
  $('saveBtn').addEventListener('click', () => { if (state.code) download(state.code, 'arca-dot.txt'); });
  $('testBtn').addEventListener('click', async () => {
    const t = C.testCode(opts());
    $('code').value = t;
    say(await copy(t)
      ? '테스트 코드를 복사했어요. 아카에 글을 올린 뒤(작성 화면 말고 올라간 글에서) A~E가 되는지 확인하세요. (다시 이미지 코드를 보려면 설정을 아무거나 바꾸세요)'
      : '테스트 코드를 코드 칸에 넣었어요. 직접 복사하세요.');
  });

  loadOpts();
  restore();
})();
