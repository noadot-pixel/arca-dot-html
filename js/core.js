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

  /**
   * h줄 높이의 한 줄(같은 줄 합치기 포함)을 HTML로.
   * bleed: 그라디언트 줄을 아래로 1px 더 칠하고 그만큼 margin으로 당긴다 (크기는 그대로).
   *   그라디언트 배경은 위아래 가장자리가 반투명하게 칠해져서 줄 사이로 밑의 그림이 비치는데,
   *   다음 줄이 이 1px 위를 덮으므로 틈이 사라진다. 마지막 줄에는 쓰지 않는다.
   */
  function rowHTML(runs, h, W, mode, bleed) {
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
      return bleed
        ? `<div style="padding:${ph}% 0 1px;margin-bottom:-1px;${bg}"> </div>`
        : `<div style="padding:${ph}% 0 0;${bg}"> </div>`;
    }
    let pos = 0;
    const cells = runs.map(([c, n]) => {
      const a = +(pos / W * 100).toFixed(4); pos += n;
      const wv = num(+(pos / W * 100).toFixed(4) - a);
      return `<div style="display:inline-block;vertical-align:top;width:${wv}%;padding:${ph}% 0 0${c < 0 ? '' : ';background:' + hex(c)}"> </div>`;
    });
    return `<div style="white-space:nowrap">${cells.join('')}</div>`;
  }

  /* ---------- 레이어 격자 다루기 ---------- */

  /** 그림이 있는(불투명) 칸을 감싸는 상자 {x, y, w, h}. 다 투명하면 null */
  function trimBox(L) {
    let x0 = L.W, y0 = L.H, x1 = -1, y1 = -1;
    for (let y = 0; y < L.H; y++)
      for (let x = 0; x < L.W; x++)
        if (L.px[y * L.W + x] >= 0) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  /** 격자의 일부 {x, y, w, h}를 잘라 새 격자로 */
  function crop(L, b) {
    const px = new Int32Array(b.w * b.h);
    for (let y = 0; y < b.h; y++)
      for (let x = 0; x < b.w; x++) px[y * b.w + x] = L.px[(b.y + y) * L.W + b.x + x];
    return { W: b.w, H: b.h, px };
  }

  /**
   * 레이어마다 "실제로 누를 수 있는 칸 수"를 센다.
   * 누르는 자리(summary)는 뒤에 오는 레이어(=앞 레이어)가 위에 놓이므로
   * 앞 레이어 상자에 덮인 칸은 뒤 레이어를 누를 수 없다.
   * layers: 뒤→앞 순서 [{ x, y, grid:{W,H} }], 반환: [{ total, free }]
   */
  function coverage(layers, W, H) {
    const mask = new Uint8Array(W * H);
    const out = new Array(layers.length);
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      const x0 = Math.max(0, l.x), y0 = Math.max(0, l.y);
      const x1 = Math.min(W, l.x + l.grid.W), y1 = Math.min(H, l.y + l.grid.H);
      let total = 0, free = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          total++;
          if (!mask[y * W + x]) { free++; mask[y * W + x] = 1; }
        }
      out[i] = { total, free };
    }
    return out;
  }

  /* ---------- 눌러서 표시/숨기기 (details) ----------
   *
   * 원리 (원문 게시글과 같은 구조):
   *  - 바탕 그림 아래에 높이 0짜리 래퍼를 레이어마다 하나씩 쌓는다 (위아래 padding GAP%).
   *  - 래퍼 안 summary는 투명한 inline-block. margin-top:-A%로 그림 위 레이어 자리까지 끌어올리고
   *    margin-bottom:+A%로 상쇄해서 줄 높이는 레이어 높이만큼만 차지한다.
   *  - 펼친 레이어 그림은 다시 음수 margin-top으로 그림 위 제자리로 올린다.
   *  - inline-block은 블록 배경보다 나중에 칠해지므로 투명 summary가 늘 레이어 그림 위에 있어서
   *    같은 자리를 다시 누르면 닫힌다. 그래서 레이어 안에는 inline-block(블록 방식 칸)을 쓰면 안 되고
   *    항상 그라디언트 줄로 그린다.
   *  - 나중에 나오는 레이어가 그림도, 누르는 자리도 위에 온다 → 배열 순서 = 뒤에서 앞으로.
   */
  const GAP = 0.25;
  const WRAP_STYLE = `display:block;box-sizing:content-box;width:100%;height:0;margin:0;padding:${GAP}% 0;border:0;font-size:0;line-height:0;text-align:left`;

  /** 바탕 너비 W 안 x 위치에 놓인 레이어의 한 줄(ly) 색 구간 */
  function placedRuns(L, x, W, ly) {
    const runs = [];
    const push = (c, n) => {
      if (n <= 0) return;
      const last = runs[runs.length - 1];
      if (last && last[0] === c) last[1] += n; else runs.push([c, n]);
    };
    push(-1, x);
    for (const [c, n] of rowRuns(L.px, L.W, ly)) push(c, n);
    push(-1, W - x - L.W);
    return runs;
  }

  /**
   * 레이어마다 누르면 그릴 내용(바뀌는 칸만)을 계산한다.
   *
   * 아카는 글을 올릴 때 <details>의 open 속성을 지운다. 그래서 "처음부터 보이는" 레이어(open)는
   * 바탕 그림에 미리 그려 두고(baked), 누르면 그 레이어 뒤에 있던 그림으로 덮어 숨긴다.
   *  - 처음에 숨은 레이어: 누르면 레이어 색을 그린다.
   *  - 처음에 보이는 레이어: 누르면 그 아래 그림(바탕 + 더 뒤의 '처음에 보임' 레이어)을 그린다.
   *  - 앞쪽의 '처음에 보임' 레이어에 가려진 칸은 처음 화면에서 안 보이므로 건드리지 않는다.
   *  - 바탕이 투명한 칸은 덮을 그림이 없다 → fill(배경색 키)이 있으면 그 색으로 덮고, 없으면 stuck 으로 센다.
   * 반환: { baked:{W,H,px}, contents:[{W,H,px}], stuck:[칸 수], filled:[칸 수] }
   */
  function plan(g, layers, fill) {
    const { W, H } = g;
    const n = layers.length;
    const each = (l, fn) => {
      const L = l.grid;
      for (let y = 0; y < L.H; y++)
        for (let x = 0; x < L.W; x++) {
          const k = L.px[y * L.W + x];
          if (k >= 0) fn(y * L.W + x, (l.y + y) * W + l.x + x, k);
        }
    };
    // 앞쪽(뒤에 나오는) '처음에 보임' 레이어에 덮인 칸
    const front = new Uint8Array(W * H);
    const covered = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      const l = layers[i], m = new Uint8Array(l.grid.W * l.grid.H);
      each(l, (j, p) => { m[j] = front[p]; });
      covered[i] = m;
      if (l.open) each(l, (j, p) => { front[p] = 1; });
    }
    // 처음 화면 전체 (바탕 + '처음에 보임' 레이어 전부)
    const final = Int32Array.from(g.px);
    for (const l of layers) if (l.open) each(l, (j, p, k) => { final[p] = k; });

    // 뒤에서 앞으로 쌓으며 내용 계산
    const baked = Int32Array.from(g.px);
    const contents = new Array(n), stuck = new Array(n).fill(0), filled = new Array(n).fill(0);
    const useFill = Number.isInteger(fill) && fill >= 0;
    for (let i = 0; i < n; i++) {
      const l = layers[i], L = l.grid;
      if (!l.open) {
        const px = new Int32Array(L.W * L.H).fill(-1);
        each(l, (j, p, k) => { if (!covered[i][j]) px[j] = k; });
        contents[i] = { x: l.x, y: l.y, W: L.W, H: L.H, px };
        continue;
      }
      // 숨기기 덮개: 레이어 칸에서 한 칸씩 넓혀 그린다.
      // 바탕 줄과 덮개 줄의 칸 경계가 화면 픽셀에 맞춰지며 1px 미만씩 어긋나서
      // 그 틈으로 미리 그려 둔 레이어 색이 비치는 것을 막는다. 넓힌 칸은 원래 보이던 색 그대로.
      const x0 = Math.max(0, l.x - 1), y0 = Math.max(0, l.y - 1);
      const x1 = Math.min(W, l.x + L.W + 1), y1 = Math.min(H, l.y + L.H + 1);
      const RW = x1 - x0, RH = y1 - y0;
      const own = new Uint8Array(RW * RH), near = new Uint8Array(RW * RH);
      each(l, (j, p) => {
        const gx = p % W - x0, gy = (p / W | 0) - y0;
        own[gy * RW + gx] = covered[i][j] ? 0 : 1;
        if (covered[i][j]) return;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx, ny = gy + dy;
            if (nx >= 0 && ny >= 0 && nx < RW && ny < RH) near[ny * RW + nx] = 1;
          }
      });
      const px = new Int32Array(RW * RH).fill(-1);
      for (let y = 0; y < RH; y++)
        for (let x = 0; x < RW; x++) {
          const q = y * RW + x;
          if (!near[q]) continue;
          const p = (y0 + y) * W + x0 + x;
          let v = own[q] ? baked[p] : final[p];   // 레이어 칸은 그 아래 그림, 둘레는 보이던 그대로
          if (v < 0) {
            if (useFill) { v = fill; if (own[q]) filled[i]++; }
            else if (own[q]) stuck[i]++;
          }
          px[q] = v;
        }
      each(l, (j, p, k) => { baked[p] = k; });
      contents[i] = { x: x0, y: y0, W: RW, H: RH, px };
    }
    return { baked: { W, H, px: baked }, contents, stuck, filled };
  }

  /** 레이어 하나 → 래퍼 HTML. i = 몇 번째 레이어인지 (위치 계산용), L = 누르면 그릴 내용 {x,y,W,H,px} */
  function layerHTML(l, i, W, H, o, L) {
    const imgH = H / W * 100;
    const start = imgH + i * GAP * 2 + GAP;          // 이 래퍼의 내용이 시작하는 위치
    const h = l.grid.H / W * 100;                    // 누르는 자리 = 레이어 크기
    const A = num(start - l.y / W * 100);
    const hint = o.hint ? `;outline:2px dashed ${o.hintColor};outline-offset:-2px` : '';
    const label = esc(l.name || '표시 / 숨기기');

    // 펼친 그림: 그릴 게 있는 줄만, 같은 줄은 합쳐서
    const empty = y => { for (let x = 0; x < L.W; x++) if (L.px[y * L.W + x] >= 0) return false; return true; };
    let top = 0, bottom = L.H;
    while (top < bottom && empty(top)) top++;
    while (bottom > top && empty(bottom - 1)) bottom--;
    const rows = [];
    for (let y = top; y < bottom;) {
      let n = 1;
      if (o.merge) while (y + n < bottom && sameRow(L.px, L.W, y, y + n)) n++;
      rows.push(rowHTML(placedRuns(L, L.x, W, y), n, W, 'grad', y + n < bottom));
      y += n;
    }
    const body = rows.length
      ? `<div style="display:block;margin:-${num(start + h - (L.y + top) / W * 100)}% 0 0;padding:0;border:0">${rows.join('')}</div>`
      : '';

    return `<div style="${WRAP_STYLE}"><details>` +
      `<summary style="display:inline-block;vertical-align:top;box-sizing:content-box;width:${pct(l.grid.W, W)}%;height:0;margin:-${A}% 0 ${A}% ${pct(l.x, W)}%;padding:${num(h)}% 0 0;border:0;background:transparent;font-size:0;line-height:0;cursor:pointer;list-style:none${hint}">${label}</summary>` +
      body + '</details></div>';
  }

  /**
   * '처음부터 보이는' 레이어 → 밀어내기 방식 래퍼 HTML.
   *
   * 레이어 자리 크기의 overflow:hidden 상자 안에 [details(summary + 빈 칸)] 다음 레이어 그림을 둔다.
   *  - 닫힘(처음 상태): summary 높이만큼 내려온 그림을 margin-top:-h%로 상자 맨 위에 올려 보인다.
   *  - 펼침(누름): details 안의 빈 칸(높이 2h)이 그림을 상자 밖 아래로 밀어내서 잘려 사라진다.
   * 바탕에 아무것도 미리 그리지 않으므로 숨기면 뒤의 바탕·레이어가 그대로(투명 포함) 보인다.
   */
  function layerPushHTML(l, i, W, H, o) {
    const L = l.grid;
    const imgH = H / W * 100;
    const start = imgH + i * GAP * 2 + GAP;
    const h = L.H / W * 100;
    const A = start - l.y / W * 100;
    const hint = o.hint ? `;outline:2px dashed ${o.hintColor};outline-offset:-2px` : '';
    const label = esc(l.name || '표시 / 숨기기');

    const empty = y => { for (let x = 0; x < L.W; x++) if (L.px[y * L.W + x] >= 0) return false; return true; };
    let top = 0, bottom = L.H;
    while (top < bottom && empty(top)) top++;
    while (bottom > top && empty(bottom - 1)) bottom--;
    const rows = [];
    for (let y = top; y < bottom;) {
      let n = 1;
      if (o.merge) while (y + n < bottom && sameRow(L.px, L.W, y, y + n)) n++;
      rows.push(rowHTML(placedRuns(L, l.x, W, y), n, W, 'grad', y + n < bottom));
      y += n;
    }
    const body = rows.length
      ? `<div style="display:block;margin:-${num(h - top / W * 100)}% 0 0;padding:0;border:0">${rows.join('')}</div>`
      : '';

    return `<div style="${WRAP_STYLE}">` +
      `<div style="display:block;box-sizing:content-box;width:100%;height:0;margin:-${num(A)}% 0 ${num(A - h)}%;padding:0 0 ${num(h)}%;border:0;overflow:hidden">` +
      `<details style="display:block;margin:0;padding:0;border:0">` +
      `<summary style="display:inline-block;vertical-align:top;box-sizing:content-box;width:${pct(L.W, W)}%;height:0;margin:0 0 0 ${pct(l.x, W)}%;padding:${num(h)}% 0 0;border:0;background:transparent;font-size:0;line-height:0;cursor:pointer;list-style:none${hint}">${label}</summary>` +
      `<div style="padding:${num(h * 2)}% 0 0"> </div></details>` +
      body + '</div></div>';
  }

  /** 레이어가 바탕 안에 온전히 들어가는지 */
  const fits = (l, W, H) => l.grid && l.grid.W >= 1 && l.grid.H >= 1 &&
    l.x >= 0 && l.y >= 0 && l.x + l.grid.W <= W && l.y + l.grid.H <= H;

  /**
   * 격자 → 아카용 HTML
   * o: { mode:'grad'|'block', maxw, merge, hint, hintColor, fill(투명 자리 덮을 색 키, 없으면 null) }
   * layers: 뒤→앞 순서 [{ name, x, y, grid:{W,H,px}, open }]  (바탕 밖으로 나가는 레이어는 빠진다)
   */
  function build(g, o, layers) {
    const { W, H } = g;
    const list = (layers || []).filter(l => fits(l, W, H));
    // push(기본): 처음부터 보이는 레이어를 밀어내기로 숨김 → 바탕은 그대로, 덮을 계산이 필요 없다.
    // cover: overflow를 못 쓰는 경우용. 바탕에 미리 그리고 누르면 원래 그림으로 덮는다.
    const push = o.hide !== 'cover';
    const p = push
      ? { baked: g, contents: list.map(l => ({ x: l.x, y: l.y, ...l.grid })), stuck: list.map(() => 0), filled: list.map(() => 0) }
      : plan(g, list, o.fill);
    const px = p.baked.px;
    const parts = [`<div style="width:100%;max-width:${o.maxw}px;margin:0 auto;padding:0;border:0;font-size:0;line-height:0">`];
    let y = 0, rows = 0, runsTotal = 0;
    while (y < H) {
      let h = 1;
      if (o.merge) while (y + h < H && sameRow(px, W, y, y + h)) h++;
      const runs = rowRuns(px, W, y);
      parts.push(rowHTML(runs, h, W, o.mode, y + h < H));
      rows++; runsTotal += runs.length; y += h;
    }
    list.forEach((l, i) => parts.push(push && l.open ? layerPushHTML(l, i, W, H, o) : layerHTML(l, i, W, H, o, p.contents[i])));
    parts.push('</div>');
    return { html: parts.join(''), rows, runs: runsTotal, details: list.length, stuck: p.stuck, filled: p.filled };
  }

  /** 아카 서식이 바뀌었는지 확인하는 작은 테스트 코드 */
  function testCode(o) {
    const g = { W: 4, H: 2, px: new Int32Array([0xff3d7f, 0xff3d7f, 0x2a1a4a, -1, 0x3a8dde, -1, 0xffd23f, 0xffd23f]) };
    const base = { ...o, maxw: 160, merge: true, hint: true };
    const label = t => `<p><strong>${t}</strong></p>`;
    const green = { W: 2, H: 1, px: new Int32Array([0x22cc88, 0x22cc88]) };
    const white = { W: 1, H: 1, px: new Int32Array([0xffffff]) };
    return label('A. 블록 방식: 아래에 색 칸이 보이면 정상') + build(g, { ...base, mode: 'block' }).html +
      '<p><br></p>' + label('B. 그라디언트 방식: 아래에 색 칸이 보이면 정상') + build(g, { ...base, mode: 'grad' }).html +
      '<p><br></p>' + label('C. 레이어: 오른쪽 아래 노랑 칸 두 개를 누를 때마다 초록으로 바뀌었다 돌아오면 정상') +
      build(g, { ...base, mode: 'grad' }, [{ name: '레이어 테스트', x: 2, y: 1, grid: green }]).html +
      '<p><br></p>' + label('D. 레이어 순서: 왼쪽 위 칸을 누르면 흰색, 바로 옆 칸을 누르면 초록 두 칸이 나오면 정상 (흰색이 앞)') +
      build(g, { ...base, mode: 'grad' }, [{ name: '뒤', x: 0, y: 0, grid: green }, { name: '앞', x: 0, y: 0, grid: white }]).html +
      '<p><br></p>' + label('E. 처음부터 보임 (밀어내기): 오른쪽 위 두 칸이 처음부터 초록이고, 누르면 사라지고 원래의 보라 칸과 빈(투명) 칸이 보이면 정상. 아래로 초록이 삐져나오면 overflow가 막힌 것이니 숨기는 방식을 "덮기"로 바꾸세요') +
      build(g, { ...base, mode: 'grad', hide: 'push' }, [{ name: '밀어내기 테스트', x: 2, y: 0, grid: green, open: true }]).html +
      '<p><br></p>' + label('F. 처음부터 보임 (덮기): 오른쪽 아래 두 칸이 처음부터 초록이고, 누르면 노랑으로 바뀌면 정상') +
      build(g, { ...base, mode: 'grad', hide: 'cover' }, [{ name: '덮기 테스트', x: 2, y: 1, grid: green, open: true }]).html +
      '<p><br></p>' + label('G. (PC) 마우스 올리기 - SVG: 오른쪽 두 칸 자리에 마우스를 올리면 초록이 되고, 빼면 돌아오면 정상') +
      svgTest(g, '<g opacity="0"><set attributeName="opacity" to="1" begin="mouseover" end="mouseout"/><rect x="2" y="0" width="2" height="2" fill="#22cc88"/></g>') +
      '<p><br></p>' + label('H. (PC) 마우스 올리기 - SVG 다른 자리: 왼쪽 위 두 칸에 마우스를 올리면 오른쪽 아래가 흰색이 되면 정상 (G는 되는데 H만 안 되면 id가 지워진 것)') +
      svgTest(g, '<rect id="dot2arcaHz" x="0" y="0" width="2" height="1" fill="transparent"/><g opacity="0"><set attributeName="opacity" to="1" begin="dot2arcaHz.mouseover" end="dot2arcaHz.mouseout"/><rect x="2" y="1" width="2" height="1" fill="#ffffff"/></g>') +
      '<p><br></p>' + label('I. (PC) 커서 그림: 왼쪽 칸 위에서 커서가 분홍 하트(PNG), 오른쪽 칸 위에서 초록 네모(SVG)로 바뀌면 정상') +
      `<div style="width:100%;max-width:160px;margin:0 auto;font-size:0;line-height:0;white-space:nowrap">` +
      `<div style="display:inline-block;vertical-align:top;width:50%;padding:25% 0 0;background:#3a8dde;cursor:url(${CURSOR_PNG}) 8 8,pointer"> </div>` +
      `<div style="display:inline-block;vertical-align:top;width:50%;padding:25% 0 0;background:#ffd23f;cursor:url(${CURSOR_SVG}) 8 8,pointer"> </div></div>` +
      '<p><br></p><p><br></p>';
  }

  /* 서식 테스트 G~I용 (마우스 올리기는 PC에서만) */
  const CURSOR_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAASUlEQVR42mNgQAMS4jL/kTEhcQaqGQCT+G9bj4IJiVNuAC4FxOLhYAChQMSFiY4Fog0g1iCiUyLZBuAyiGiNVDMA3SAGcgEhAwALdnkIWUcqUAAAAABJRU5ErkJggg==';
  const CURSOR_SVG = 'data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%2716%27%20height=%2716%27%3E%3Crect%20x=%272%27%20y=%272%27%20width=%2712%27%20height=%2712%27%20fill=%27%2322cc88%27%20stroke=%27%23181718%27%20stroke-width=%272%27/%3E%3C/svg%3E';
  /** 격자 g를 SVG 칸으로 그리고 extra(마우스 올리기 장치)를 얹는다 */
  function svgTest(g, extra) {
    let r = '';
    for (let y = 0; y < g.H; y++)
      for (let x = 0; x < g.W; x++) {
        const k = g.px[y * g.W + x];
        if (k >= 0) r += `<rect x="${x}" y="${y}" width="1" height="1" fill="${hex(k)}"/>`;
      }
    return `<svg viewBox="0 0 ${g.W} ${g.H}" width="160" height="${160 * g.H / g.W}" shape-rendering="crispEdges" style="display:block;width:100%;max-width:160px;height:auto;margin:0 auto">${r}${extra}</svg>`;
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

  const api = { hex, esc, detectDot, reduce, countColors, trimBox, crop, coverage, fits, build, testCode, sampleImage, sampleLayer };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DotCore = api;
})(this);
