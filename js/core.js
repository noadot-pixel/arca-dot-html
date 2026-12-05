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

  /** 소수 넷째 자리까지, 앞의 0은 뺀다 (0.5 → .5) */
  const num = v => String(+v.toFixed(4)).replace(/^(-?)0./, '$1.');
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

  /* ---------- 일반 이미지 → 칸 격자 (크기 줄이기 + k-means 색 줄이기) ---------- */

  /** 원본 s의 box 영역을 cw×ch칸으로 줄인다. 칸 색 = 덮는 픽셀의 평균(알파 가중), 알파도 평균 */
  function resize(s, cw, ch, box) {
    const b = box || { x: 0, y: 0, w: s.w, h: s.h };
    const out = new Float32Array(cw * ch * 4);   // r, g, b(알파 곱한 합), 알파 평균
    for (let cy = 0; cy < ch; cy++) {
      const y0 = b.y + Math.floor(cy * b.h / ch), y1 = Math.max(y0 + 1, b.y + Math.floor((cy + 1) * b.h / ch));
      for (let cx = 0; cx < cw; cx++) {
        const x0 = b.x + Math.floor(cx * b.w / cw), x1 = Math.max(x0 + 1, b.x + Math.floor((cx + 1) * b.w / cw));
        let r = 0, g = 0, bl = 0, a = 0, n = 0;
        for (let y = y0; y < y1; y++)
          for (let x = x0, i = (y * s.w + x0) * 4; x < x1; x++, i += 4) {
            const al = s.d[i + 3];
            r += s.d[i] * al; g += s.d[i + 1] * al; bl += s.d[i + 2] * al; a += al; n++;
          }
        const o = (cy * cw + cx) * 4;
        if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = bl / a; }
        out[o + 3] = a / n;
      }
    }
    return { W: cw, H: ch, d: out };
  }

  /**
   * k-means로 대표색 k개를 뽑는다 (불투명 칸만). 서로 다른 색이 k개 이하면 그대로 쓴다.
   * 같은 색은 개수로 묶어서 계산하고, 시작점은 k-means++ (난수 고정이라 결과가 매번 같다).
   */
  function kmeans(img, k, th) {
    const cnt = new Map();
    for (let i = 0; i < img.d.length; i += 4) {
      if (img.d[i + 3] < th) continue;
      const key = Math.round(img.d[i]) << 16 | Math.round(img.d[i + 1]) << 8 | Math.round(img.d[i + 2]);
      cnt.set(key, (cnt.get(key) || 0) + 1);
    }
    const keys = [...cnt.keys()];
    if (keys.length <= k) return keys;
    const n = keys.length, R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), Wt = new Float32Array(n);
    keys.forEach((c, i) => { R[i] = c >> 16 & 255; G[i] = c >> 8 & 255; B[i] = c & 255; Wt[i] = cnt.get(c); });
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
    // k-means++ 시작점
    const cr = [], cg = [], cb = [];
    const d2 = new Float32Array(n).fill(Infinity);
    let pick = 0, best = 0;
    for (let i = 0; i < n; i++) if (Wt[i] > best) { best = Wt[i]; pick = i; }
    for (let c = 0; c < k; c++) {
      cr.push(R[pick]); cg.push(G[pick]); cb.push(B[pick]);
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const dr = R[i] - R[pick], dg = G[i] - G[pick], db = B[i] - B[pick];
        const d = dr * dr + dg * dg + db * db;
        if (d < d2[i]) d2[i] = d;
        sum += d2[i] * Wt[i];
      }
      let t = rnd() * sum;
      for (let i = 0; i < n; i++) { t -= d2[i] * Wt[i]; if (t <= 0) { pick = i; break; } }
    }
    // 반복
    const as = new Int32Array(n);
    for (let it = 0; it < 12; it++) {
      let changed = 0;
      for (let i = 0; i < n; i++) {
        let bi = 0, bd = Infinity;
        for (let c = 0; c < k; c++) {
          const dr = R[i] - cr[c], dg = G[i] - cg[c], db = B[i] - cb[c];
          const d = dr * dr + dg * dg + db * db;
          if (d < bd) { bd = d; bi = c; }
        }
        if (as[i] !== bi || it === 0) { as[i] = bi; changed++; }
      }
      const sr = new Float64Array(k), sg = new Float64Array(k), sb = new Float64Array(k), sw = new Float64Array(k);
      for (let i = 0; i < n; i++) { const c = as[i], w = Wt[i]; sr[c] += R[i] * w; sg[c] += G[i] * w; sb[c] += B[i] * w; sw[c] += w; }
      for (let c = 0; c < k; c++) if (sw[c]) { cr[c] = sr[c] / sw[c]; cg[c] = sg[c] / sw[c]; cb[c] = sb[c] / sw[c]; }
      if (it > 0 && changed === 0) break;
    }
    const pal = new Set();
    for (let c = 0; c < k; c++) pal.add(Math.round(cr[c]) << 16 | Math.round(cg[c]) << 8 | Math.round(cb[c]));
    return [...pal];
  }

  /** 줄인 이미지 → 대표색으로 바꾼 칸 격자 {W, H, px} */
  function quantize(img, pal, th) {
    const px = new Int32Array(img.W * img.H);
    const memo = new Map();
    for (let i = 0; i < px.length; i++) {
      const o = i * 4;
      if (img.d[o + 3] < th) { px[i] = -1; continue; }
      const r = img.d[o], g = img.d[o + 1], b = img.d[o + 2];
      const key = Math.round(r) << 16 | Math.round(g) << 8 | Math.round(b);
      let v = memo.get(key);
      if (v === undefined) {
        let bd = Infinity;
        for (const c of pal) {
          const dr = r - (c >> 16 & 255), dg = g - (c >> 8 & 255), db = b - (c & 255);
          const d = dr * dr + dg * dg + db * db;
          if (d < bd) { bd = d; v = c; }
        }
        memo.set(key, v);
      }
      px[i] = v;
    }
    return { W: img.W, H: img.H, px };
  }

  /** 색을 #abc처럼 세 자리로 쓸 수 있는 색(채널마다 17의 배수)으로 */
  const snap3 = c => [16, 8, 0].reduce((v, s) => v | Math.round((c >> s & 255) / 17) * 17 << s, 0);

  /**
   * 잡티 정리: 코드 길이는 한 줄 안에서 색이 바뀌는 횟수에 비례하므로, 눈에 잘 안 띄는 잔 구간을 이웃에 합친다.
   * level 1: 양옆(또는 위아래)이 같은 색인데 혼자 다른 한 칸을 그 색으로
   * level 2: + 한 칸짜리 구간을 더 비슷한 이웃 색으로 (색 차이가 작을 때만)
   * level 3: + 두 칸 이하 구간까지, 조금 더 큰 색 차이도
   * 투명/불투명 경계(그림 모양)는 건드리지 않는다.
   */
  function clean(L, level) {
    if (!level) return L;
    const { W, H } = L, px = Int32Array.from(L.px);
    const dist = (a, b) => { const r = (a >> 16 & 255) - (b >> 16 & 255), g = (a >> 8 & 255) - (b >> 8 & 255), bl = (a & 255) - (b & 255); return r * r + g * g + bl * bl; };
    // 1) 튀는 한 칸 (가로, 세로)
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const src = Int32Array.from(px);
      for (let y = dy; y < H - dy; y++)
        for (let x = dx; x < W - dx; x++) {
          const i = y * W + x, a = src[i - dy * W - dx], b = src[i + dy * W + dx];
          if (src[i] >= 0 && a >= 0 && a === b && src[i] !== a) px[i] = a;
        }
    }
    if (level < 2) return { W, H, px };
    // 2) 짧은 구간을 더 비슷한 이웃 구간 색으로
    const maxLen = level >= 3 ? 2 : 1, T = (level >= 3 ? 64 : 44) ** 2;
    for (let y = 0; y < H; y++) {
      const runs = [];
      for (let x = 0; x < W;) { let n = 1; while (x + n < W && px[y * W + x + n] === px[y * W + x]) n++; runs.push([x, n]); x += n; }
      for (let r = 1; r < runs.length - 1; r++) {
        const [x, n] = runs[r], c = px[y * W + x];
        if (n > maxLen || c < 0) continue;
        const a = px[y * W + runs[r - 1][0]], b = px[y * W + runs[r + 1][0]];
        let best = -1, bd = T;
        if (a >= 0 && dist(c, a) < bd) { bd = dist(c, a); best = a; }
        if (b >= 0 && dist(c, b) < bd) { best = b; }
        if (best >= 0) for (let k = 0; k < n; k++) px[y * W + x + k] = best;
      }
    }
    return { W, H, px };
  }

  /**
   * 일반 이미지 s(의 box 영역)를 cw×ch칸, 최대 k색 격자로
   * opt.short: 색을 세 자리(#abc)로만 써서 색 하나에 3글자씩 줄인다
   * opt.clean: 잡티 정리 단계 (0~3)
   */
  function photoGrid(s, cw, ch, k, th, box, opt) {
    const o = opt || {};
    const img = resize(s, cw, ch, box);
    let pal = kmeans(img, k, th);
    if (o.short) pal = [...new Set(pal.map(snap3))];
    return clean(quantize(img, pal, th), o.clean | 0);
  }

  /** 원본에서 알파 th 이상인 픽셀을 감싸는 상자. 다 투명하면 null */
  function alphaBox(s, th) {
    let x0 = s.w, y0 = s.h, x1 = -1, y1 = -1;
    for (let y = 0; y < s.h; y++)
      for (let x = 0; x < s.w; x++)
        if (s.d[(y * s.w + x) * 4 + 3] >= th) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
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
  function rowHTML(runs, h, W, bleed, dec = 2) {
    const ph = pct(h, W);
    if (runs.length === 1 && runs[0][0] < 0) return `<div style="padding:${ph}% 0 0"> </div>`;
    let bg;
    if (runs.length === 1) bg = 'background:' + hex(runs[0][0]);
    else {
      // 경계 위치는 한 번만: 첫 색 "#a 끝%", 중간 "#b 0 끝%"(0은 앞 위치로 당겨져 딱 끊김), 마지막 "#z 0"
      // 위치는 소수 dec자리 (최대 너비에서 0.25px 이내로 맞는 만큼만), 투명은 #0000
      let pos = 0;
      const last = runs.length - 1;
      const stops = runs.map(([c, n], i) => {
        pos += n;
        const col = c < 0 ? '#0000' : hex(c);
        const end = String(+(pos / W * 100).toFixed(dec)) + '%';
        return i === 0 ? `${col} ${end}` : i === last ? `${col} 0` : `${col} 0 ${end}`;
      });
      bg = `background:linear-gradient(90deg,${stops.join(',')})`;
    }
    return bleed
      ? `<div style="padding:${ph}% 0 1px;margin-bottom:-1px;${bg}"> </div>`
      : `<div style="padding:${ph}% 0 0;${bg}"> </div>`;
  }

  /** 색 경계 위치의 소수 자릿수: 반올림 오차(0.05%·0.005%)가 최대 너비에서 0.25px를 넘지 않게 */
  const decFor = maxw => (maxw || 480) <= 500 ? 1 : 2;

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
   * 레이어 하나 → 래퍼 HTML. i = 몇 번째 레이어인지 (위치 계산용)
   *
   * 처음에 숨은 레이어: 그림이 details 안에 있어서 누르면 나타난다.
   * 처음부터 보이는 레이어(open): 아카는 글을 올릴 때 open 속성과 overflow를 지운다. 그래서
   *   그림을 details 바깥(바로 뒤)에 두어 늘 보이게 하고, details 안에는 margin-bottom이 아주 큰 음수인
   *   빈 칸만 둔다. 누르면 그 빈 칸이 뒤따르는 그림을 페이지 위쪽 바깥(수만 px 위)으로 끌어올려 사라지게 한다.
   *   래퍼는 높이 0으로 고정이라 글의 다른 부분은 움직이지 않고, 숨긴 자리는 원래대로 투명하다.
   */
  const AWAY = 50000;   // 숨길 때 그림을 끌어올리는 거리 (% = 그림 너비의 500배)
  function layerHTML(l, i, W, H, o) {
    const L = l.grid;
    const imgH = H / W * 100;
    const start = imgH + i * GAP * 2 + GAP;          // 이 래퍼의 내용이 시작하는 위치
    const h = L.H / W * 100;                         // 누르는 자리 = 레이어 크기
    const A = num(start - l.y / W * 100);
    const hint = o.hint ? `;outline:2px dashed ${o.hintColor};outline-offset:-2px` : '';
    const label = esc(l.name || '표시 / 숨기기');

    // 그림: 그릴 게 있는 줄만, 같은 줄은 합쳐서
    const empty = y => { for (let x = 0; x < L.W; x++) if (L.px[y * L.W + x] >= 0) return false; return true; };
    let top = 0, bottom = L.H;
    while (top < bottom && empty(top)) top++;
    while (bottom > top && empty(bottom - 1)) bottom--;
    const rows = [];
    for (let y = top; y < bottom;) {
      let n = 1;
      if (o.merge) while (y + n < bottom && sameRow(L.px, L.W, y, y + n)) n++;
      rows.push(rowHTML(placedRuns(L, l.x, W, y), n, W, y + n < bottom, decFor(o.maxw)));
      y += n;
    }
    // summary 줄(높이 h) 다음에서 레이어 첫 줄 자리로 끌어올린다
    const body = rows.length
      ? `<div style="display:block;margin:-${num(start + h - (l.y + top) / W * 100)}% 0 0;padding:0;border:0">${rows.join('')}</div>`
      : '';
    const summary = `<summary style="display:inline-block;vertical-align:top;box-sizing:content-box;width:${pct(L.W, W)}%;height:0;margin:-${A}% 0 ${A}% ${pct(l.x, W)}%;padding:${num(h)}% 0 0;border:0;background:transparent;font-size:0;line-height:0;cursor:pointer;list-style:none${hint}">${label}</summary>`;
    return l.open
      ? `<div style="${WRAP_STYLE}"><details>${summary}<div style="display:block;height:0;margin:0 0 -${AWAY}% 0;padding:0;border:0"></div></details>${body}</div>`
      : `<div style="${WRAP_STYLE}"><details>${summary}${body}</details></div>`;
  }

  /** 레이어가 바탕 안에 온전히 들어가는지 */
  const fits = (l, W, H) => l.grid && l.grid.W >= 1 && l.grid.H >= 1 &&
    l.x >= 0 && l.y >= 0 && l.x + l.grid.W <= W && l.y + l.grid.H <= H;

  /**
   * 격자 → 아카용 HTML
   * o: { maxw, merge, hint, hintColor }
   * layers: 뒤→앞 순서 [{ name, x, y, grid:{W,H,px}, open }]  (바탕 밖으로 나가는 레이어는 빠진다)
   */
  function build(g, o, layers) {
    const { W, H, px } = g;
    const list = (layers || []).filter(l => fits(l, W, H));
    const parts = [`<div style="width:100%;max-width:${o.maxw}px;margin:0 auto;padding:0;border:0;font-size:0;line-height:0">`];
    let y = 0, rows = 0, runsTotal = 0;
    while (y < H) {
      let h = 1;
      if (o.merge) while (y + h < H && sameRow(px, W, y, y + h)) h++;
      const runs = rowRuns(px, W, y);
      parts.push(rowHTML(runs, h, W, y + h < H, decFor(o.maxw)));
      rows++; runsTotal += runs.length; y += h;
    }
    list.forEach((l, i) => parts.push(layerHTML(l, i, W, H, o)));
    parts.push('</div>');
    return { html: parts.join(''), rows, runs: runsTotal, details: list.length };
  }

  /** 아카 서식이 바뀌었는지 확인하는 작은 테스트 코드 */
  function testCode(o) {
    const g = { W: 4, H: 2, px: new Int32Array([0xff3d7f, 0xff3d7f, 0x2a1a4a, -1, 0x3a8dde, -1, 0xffd23f, 0xffd23f]) };
    const base = { ...o, maxw: 160, merge: true, hint: true };
    const label = t => `<p><strong>${t}</strong></p>`;
    const green = { W: 2, H: 1, px: new Int32Array([0x22cc88, 0x22cc88]) };
    const white = { W: 1, H: 1, px: new Int32Array([0xffffff]) };
    return label('A. 바탕 그림: 색 칸 여덟 개 중 오른쪽 위와 둘째 줄 둘째 칸만 비어 있으면 정상 (그림이 아예 안 보이면 #0000 표기가 막힌 것)') + build(g, base).html +
      '<p><br></p>' + label('B. 레이어: 오른쪽 아래 노랑 칸 두 개를 누를 때마다 초록으로 바뀌었다 돌아오면 정상') +
      build(g, base, [{ name: '레이어 테스트', x: 2, y: 1, grid: green }]).html +
      '<p><br></p>' + label('C. 레이어 순서: 왼쪽 위 칸을 누르면 흰색, 바로 옆 칸을 누르면 초록 두 칸이 나오면 정상 (흰색이 앞)') +
      build(g, base, [{ name: '뒤', x: 0, y: 0, grid: green }, { name: '앞', x: 0, y: 0, grid: white }]).html +
      '<p><br></p>' + label('D. 처음부터 보임: 오른쪽 위 두 칸이 처음부터 초록이고, 누르면 사라져 원래의 보라 칸과 빈(투명) 칸이 보이면 정상') +
      build(g, base, [{ name: '처음부터 보임 테스트', x: 2, y: 0, grid: green, open: true }]).html +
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

  const api = { hex, esc, detectDot, reduce, resize, kmeans, quantize, clean, photoGrid, alphaBox, countColors, trimBox, crop, coverage, fits, build, testCode, sampleImage, sampleLayer };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DotCore = api;
})(this);
