/* 도트 → 아카 HTML 변환 핵심 로직 (DOM 없음, 브라우저·Node 둘 다에서 동작)
 *
 * 결과 HTML은 아카 본문에 들어가므로 인라인 style만 쓴다.
 * 높이는 "padding-top: % " 트릭으로 잡는다. 세로 %도 부모 너비 기준이라
 * 한 줄 높이 = h / W * 100% 로 정사각 칸이 유지된다.
 */
(function (root) {
  'use strict';

  const gcd = (a, b) => { while (b) { const t = a % b; a = b; b = t; } return a; };

  /** 픽셀을 정수 색 키로. 투명은 -1 */
  const keyAt = (d, i, th) => d[i + 3] < th ? -1 : (d[i] << 16 | d[i + 1] << 8 | d[i + 2]);

  const num = v => String(+v.toFixed(4));
  const pct = (n, W) => num(n / W * 100);

  function hex(k) {
    let s = k.toString(16).padStart(6, '0');
    if (s[0] === s[1] && s[2] === s[3] && s[4] === s[5]) s = s[0] + s[2] + s[4];
    return '#' + s;
  }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /** 확대 저장된 도트의 한 칸 크기 추정: 모든 가로·세로 색 구간 길이의 최대공약수 */
  function detectDot(s, th) {
    const { w, h, d } = s;
    let g = 0;
    for (let y = 0; y < h; y++) {
      let run = 1, prev = keyAt(d, y * w * 4, th);
      for (let x = 1; x <= w; x++) {
        const cur = x < w ? keyAt(d, (y * w + x) * 4, th) : NaN;
        if (cur === prev) run++;
        else { g = gcd(g, run); if (g === 1) return 1; run = 1; prev = cur; }
      }
    }
    for (let x = 0; x < w; x++) {
      let run = 1, prev = keyAt(d, x * 4, th);
      for (let y = 1; y <= h; y++) {
        const cur = y < h ? keyAt(d, (y * w + x) * 4, th) : NaN;
        if (cur === prev) run++;
        else { g = gcd(g, run); if (g === 1) return 1; run = 1; prev = cur; }
      }
    }
    return g || 1;
  }

  /** 원본 픽셀 → 칸 격자 (각 칸의 가운데 픽셀 색을 씀) */
  function reduce(s, dot, th) {
    const W = Math.floor(s.w / dot), H = Math.floor(s.h / dot), o = dot >> 1;
    const px = new Int32Array(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        px[y * W + x] = keyAt(s.d, ((y * dot + o) * s.w + (x * dot + o)) * 4, th);
    return { W, H, px };
  }

  function countColors(px) {
    const m = new Map();
    for (const k of px) if (k >= 0) m.set(k, (m.get(k) || 0) + 1);
    return m;
  }

  function sameRow(px, W, a, b) {
    for (let x = 0; x < W; x++) if (px[a * W + x] !== px[b * W + x]) return false;
    return true;
  }

  /** 한 줄을 [색, 길이] 구간 목록으로 */
  function rowRuns(px, W, y) {
    const runs = [];
    let c = px[y * W], n = 1;
    for (let x = 1; x < W; x++) {
      const v = px[y * W + x];
      if (v === c) n++; else { runs.push([c, n]); c = v; n = 1; }
    }
    runs.push([c, n]);
    return runs;
  }

  /** h줄 높이의 한 줄(같은 줄 합치기 포함)을 HTML로 */
  function rowHTML(runs, h, W, mode) {
    const ph = pct(h, W);
    if (runs.length === 1 && runs[0][0] < 0) return `<div style="padding:${ph}% 0 0"> </div>`;
    if (mode === 'grad') {
      let bg;
      if (runs.length === 1) bg = 'background:' + hex(runs[0][0]);
      else {
        // 경계 위치는 한 번만: 첫 색 "#a 끝%", 중간 "#b 0 끝%"(0은 앞 위치로 당겨져 딱 끊김), 마지막 "#z 0"
        let pos = 0;
        const last = runs.length - 1;
        const stops = runs.map(([c, n], i) => {
          pos += n;
          const col = c < 0 ? 'transparent' : hex(c);
          const end = String(+(pos / W * 100).toFixed(2)) + '%';
          return i === 0 ? `${col} ${end}` : i === last ? `${col} 0` : `${col} 0 ${end}`;
        });
        bg = `background-image:linear-gradient(90deg,${stops.join(',')})`;
      }
      return `<div style="padding:${ph}% 0 0;${bg}"> </div>`;
    }
    let pos = 0;
    const cells = runs.map(([c, n]) => {
      const a = +(pos / W * 100).toFixed(4); pos += n;
      const wv = num(+(pos / W * 100).toFixed(4) - a);
      return `<div style="display:inline-block;vertical-align:top;width:${wv}%;padding:${ph}% 0 0${c < 0 ? '' : ';background:' + hex(c)}"> </div>`;
    });
    return `<div style="white-space:nowrap">${cells.join('')}</div>`;
  }

  /* ---------- 눌러서 표시/숨기기 (details) ----------
   *
   * 원리 (원문 게시글과 같은 구조):
   *  - 바탕 그림 아래에 높이 0짜리 래퍼를 영역마다 하나씩 쌓는다 (위아래 padding GAP%).
   *  - 래퍼 안 summary는 투명한 inline-block. margin-top:-A%로 그림 위 사각형까지 끌어올리고
   *    margin-bottom:+A%로 상쇄해서 줄 높이는 사각형 높이만큼만 차지한다.
   *  - 펼친 내용(겹침 레이어·글 상자)은 다시 음수 margin-top으로 그림 위 제자리로 올린다.
   *  - inline-block은 블록 배경보다 나중에 칠해지므로 투명 summary가 늘 레이어 위에 있어서
   *    같은 자리를 다시 누르면 닫힌다. 그래서 레이어 안에는 inline-block(블록 방식 칸)을 쓰면 안 되고
   *    항상 그라디언트 줄로 그린다.
   */
  const GAP = 0.25;
  const WRAP_STYLE = `display:block;box-sizing:content-box;width:100%;height:0;margin:0;padding:${GAP}% 0;border:0;font-size:0;line-height:0;text-align:left`;

  /** 영역 좌표를 격자 안으로 맞춤. x1·y1은 끝(포함 안 함). 비면 null */
  function clampRegion(r, W, H) {
    const x0 = Math.max(0, Math.min(W - 1, Math.floor(r.x0)));
    const y0 = Math.max(0, Math.min(H - 1, Math.floor(r.y0)));
    const x1 = Math.max(x0 + 1, Math.min(W, Math.floor(r.x1)));
    const y1 = Math.max(y0 + 1, Math.min(H, Math.floor(r.y1)));
    if (!Number.isFinite(x0 + y0 + x1 + y1)) return null;
    return { ...r, x0, y0, x1, y1 };
  }

  /** 레이어 격자에서 그릴 게 있는 줄 범위 [top, bottom). 다 투명하면 null */
  function opaqueRows(L) {
    let top = -1, bottom = -1;
    for (let y = 0; y < L.H; y++) {
      for (let x = 0; x < L.W; x++) if (L.px[y * L.W + x] >= 0) { if (top < 0) top = y; bottom = y + 1; break; }
    }
    return top < 0 ? null : [top, bottom];
  }

  /** 레이어(겹침 그림)를 그라디언트 줄로. 결과 높이 합 = (bottom-top)/W*100% */
  function layerRows(L, top, bottom, merge) {
    const out = [];
    let y = top;
    while (y < bottom) {
      let h = 1;
      if (merge) while (y + h < bottom && sameRow(L.px, L.W, y, y + h)) h++;
      out.push(rowHTML(rowRuns(L.px, L.W, y), h, L.W, 'grad'));
      y += h;
    }
    return out.join('');
  }

  /** 펼친 내용. contentTop = 내용 블록이 놓이는 원래 위치(%) */
  function contentHTML(r, W, contentTop, o) {
    if (r.kind === 'layer') {
      if (!r.layer || r.layer.W !== W) return '';
      const span = opaqueRows(r.layer);
      if (!span) return '';
      const mt = num(contentTop - span[0] / W * 100);
      return `<div style="display:block;margin:-${mt}% 0 0;padding:0;border:0">${layerRows(r.layer, span[0], span[1], o.merge)}</div>`;
    }
    // 글 상자: 사각형 바로 아래에 겹쳐서 띄움 (그림 밖으로 넘치면 아래 본문 위로 겹친다)
    const raw = r.content || '';
    const inner = r.html ? raw : esc(raw).replace(/\r?\n/g, '<br>');
    const fs = Math.max(8, Math.min(40, +o.boxFont || 15));
    const mt = num(contentTop - r.y1 / W * 100);
    const left = Math.min(r.x0 / W * 100, 60);
    return `<div style="display:block;box-sizing:border-box;width:${num(Math.max((r.x1 - r.x0) / W * 100, 40))}%;margin:-${mt}% 0 0 ${num(left)}%;padding:10px 12px;border:0;font-size:${fs}px;line-height:1.6;white-space:normal;word-break:keep-all;overflow-wrap:anywhere;background:${o.boxBg};color:${o.boxFg}">${inner || ' '}</div>`;
  }

  /** 영역 하나 → 래퍼 HTML. i = 몇 번째 영역인지 (위치 계산용) */
  function regionHTML(r, i, W, H, o) {
    const imgH = H / W * 100;
    const start = imgH + i * GAP * 2 + GAP;          // 이 래퍼의 내용이 시작하는 위치
    const top = r.y0 / W * 100;
    const h = (r.y1 - r.y0) / W * 100;
    const A = num(start - top);
    const hint = o.hint ? `;outline:2px dashed ${o.hintColor};outline-offset:-2px` : '';
    const label = esc(r.name || '표시 / 숨기기');
    return `<div style="${WRAP_STYLE}"><details${r.open ? ' open' : ''}>` +
      `<summary style="display:inline-block;vertical-align:top;box-sizing:content-box;width:${pct(r.x1 - r.x0, W)}%;height:0;margin:-${A}% 0 ${A}% ${pct(r.x0, W)}%;padding:${num(h)}% 0 0;border:0;background:transparent;font-size:0;line-height:0;cursor:pointer;list-style:none${hint}">${label}</summary>` +
      contentHTML(r, W, start + h, o) + '</details></div>';
  }

  /**
   * 격자 → 아카용 HTML
   * o: { mode:'grad'|'block', maxw, merge, hint, hintColor, boxBg, boxFg, boxFont }
   * regions: [{ name, x0, y0, x1, y1, kind:'layer'|'text', layer:{W,H,px}, content, html, open }]
   */
  function build(g, o, regions) {
    const { W, H, px } = g;
    const parts = [`<div style="width:100%;max-width:${o.maxw}px;margin:0 auto;padding:0;border:0;font-size:0;line-height:0">`];
    let y = 0, rows = 0, runsTotal = 0;
    while (y < H) {
      let h = 1;
      if (o.merge) while (y + h < H && sameRow(px, W, y, y + h)) h++;
      const runs = rowRuns(px, W, y);
      parts.push(rowHTML(runs, h, W, o.mode));
      rows++; runsTotal += runs.length; y += h;
    }
    const list = (regions || []).map(r => clampRegion(r, W, H)).filter(Boolean);
    list.forEach((r, i) => parts.push(regionHTML(r, i, W, H, o)));
    parts.push('</div>');
    return { html: parts.join(''), rows, runs: runsTotal, details: list.length };
  }

  /** 아카 서식이 바뀌었는지 확인하는 작은 테스트 코드 */
  function testCode(o) {
    const g = { W: 4, H: 2, px: new Int32Array([0xff3d7f, 0xff3d7f, 0x2a1a4a, -1, 0x3a8dde, -1, 0xffd23f, 0xffd23f]) };
    const layer = { W: 4, H: 2, px: new Int32Array([-1, -1, -1, 0x22cc88, -1, 0x22cc88, -1, -1]) };
    const base = { ...o, maxw: 160, merge: true, hint: true };
    const label = t => `<p><strong>${t}</strong></p>`;
    return label('A. 블록 방식: 아래에 색 칸이 보이면 정상') + build(g, { ...base, mode: 'block' }).html +
      '<p><br></p>' + label('B. 그라디언트 방식: 아래에 색 칸이 보이면 정상') + build(g, { ...base, mode: 'grad' }).html +
      '<p><br></p>' + label('C. 레이어: 오른쪽 아래 노랑 칸을 누를 때마다 초록 칸 두 개가 나타났다 사라지면 정상') +
      build(g, { ...base, mode: 'grad' }, [{ name: '레이어 테스트', x0: 2, y0: 1, x1: 4, y1: 2, kind: 'layer', layer }]).html +
      '<p><br></p>' + label('D. 글 상자: 왼쪽 위 분홍 칸을 누르면 글이 나오면 정상') +
      build(g, { ...base, mode: 'grad' }, [{ name: '글 테스트', x0: 0, y0: 0, x1: 2, y1: 1, kind: 'text', content: '펼치기 성공!' }]).html +
      '<p><br></p><p><br></p>';
  }

  /** 테스트·예시용 16×16 도트 (8배 확대본) */
  function sampleImage() {
    const map = [
      '......aaaa......', '....aabbbbaa....', '...abbbbbbbba...', '..abbbbbbbbbba..',
      '..abbwwbbwwbba..', '.abbbwkbbwkbbba.', '.abbbwkbbwkbbba.', '.abbbbbbbbbbbba.',
      '.abbpbbbbbbpbba.', '.abbbbbkkbbbbba.', '.abbbbbbbbbbbba.', '.abbbbbbbbbbbba.',
      '.abbbbbbbbbbbba.', '.abbabbbaabbbba.', '.aba.abba.abba..', '..a...aa...aa...'
    ];
    const pal = { a: [42, 26, 74], b: [255, 61, 127], w: [255, 255, 255], k: [24, 23, 28], p: [255, 168, 196] };
    const S = 8, n = 16, w = n * S;
    const d = new Uint8ClampedArray(w * w * 4);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const c = pal[map[(y / S) | 0][(x / S) | 0]];
      if (!c) continue;
      const i = (y * w + x) * 4;
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
    return { w, h: w, d };
  }

  /** 예시 레이어: 눈 감기 (16×16 격자) */
  function sampleLayer() {
    const W = 16, H = 16, px = new Int32Array(W * H).fill(-1);
    const set = (x, y, c) => { px[y * W + x] = c; };
    for (const x of [5, 6, 9, 10]) { set(x, 4, 0xff3d7f); set(x, 5, 0xff3d7f); set(x, 6, 0x18171c); }
    return { W, H, px };
  }

  const api = { hex, esc, detectDot, reduce, countColors, clampRegion, build, testCode, sampleImage, sampleLayer };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DotCore = api;
})(this);
