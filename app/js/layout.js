/* 2차: 0번 배치도 인식 → 사용자 확인·수정 → 그 배치대로 자동 배열
 *
 * 배치(S.layout)는 0번 이미지 위의 격자로 저장한다 (0번 원본 px).
 *   { x0, y0, cw, ch, cols, rows, total, order, cells: [{ row, col, no }] }
 * 번호 no 는 도엽 번호(1~전체). 원도와는 '도면 번호'(없으면 파일 순서)로 짝짓는다.
 */
(function (App) {
  'use strict';
  const S = App.state;
  const $ = (id) => document.getElementById(id);

  /* ---------- 번호 ---------- */
  const KANJI = { '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };

  // "11", "十一", "六十八", "二十" → 숫자. 읽을 수 없으면 null
  App.parseSheetNo = (v) => {
    if (v == null) return null;
    const s = String(v).trim().replace(/[第號号호\s]/g, '');
    if (!s) return null;
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    let total = 0, cur = 0, seen = false;
    for (const ch of s) {
      if (ch in KANJI) { cur = KANJI[ch]; seen = true; }
      else if (ch === '十' || ch === '拾') { total += (cur || 1) * 10; cur = 0; seen = true; }
      else if (ch === '百') { total += (cur || 1) * 100; cur = 0; seen = true; }
      else return null;
    }
    return seen ? total + cur : null;
  };

  // 도엽 번호: 원도에 적힌 도면 번호가 있으면 그것, 없으면 파일 순서(이름_번호)
  App.sheetNumber = (s) => (s.sheetNo === '—' ? null : App.parseSheetNo(s.sheetNo) ?? App.fileNo(s));

  const ORDERS = {
    'col-rtl': (a, b) => b.col - a.col || a.row - b.row, // 오른쪽 열부터, 위 → 아래 (지적원도에서 흔한 순서)
    'col-ltr': (a, b) => a.col - b.col || a.row - b.row,
    'row-ltr': (a, b) => a.row - b.row || a.col - b.col,
    'row-rtl': (a, b) => a.row - b.row || b.col - a.col,
  };

  /* ---------- 자동 인식 ---------- */
  // 영역 픽셀 읽기 (계산은 긴 변 800px 이하로 줄여서)
  async function readGray(s, box) {
    const k = Math.min(1, 1200 / Math.max(box.w, box.h));
    const bmp = await createImageBitmap(s.file, Math.round(box.x), Math.round(box.y), Math.round(box.w), Math.round(box.h));
    const W = Math.max(8, Math.round(box.w * k)), H = Math.max(8, Math.round(box.h * k));
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, W, H);
    bmp.close && bmp.close();
    return { k, W, H, data: ctx.getImageData(0, 0, W, H).data };
  }

  // 잉크 지도: 컬러면 빨간 선·글씨(R-G), 흑백이면 어두운 정도
  function inkMap(img) {
    const { W, H, data } = img;
    const n = W * H;
    const rg = new Float32Array(n);
    let sumAbs = 0;
    for (let i = 0; i < n; i++) { rg[i] = data[i * 4] - data[i * 4 + 1]; sumAbs += Math.abs(rg[i]); }
    const color = sumAbs / n > 4;
    const ink = new Float32Array(n);
    if (color) {
      const med = Float32Array.from(rg).sort()[n >> 1];
      for (let i = 0; i < n; i++) ink[i] = Math.max(0, rg[i] - med - 6) * 4;
    } else {
      for (let i = 0; i < n; i++) ink[i] = Math.max(0, 200 - (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3);
    }
    return { ink, color };
  }

  // 선의 연속성: 그 열(행)에서 잉크가 있는 비율 (테두리는 길게 이어지고, 글씨 획은 짧음)
  function continuity(ink, W, H, axis, thr) {
    const out = new Float32Array(axis === 'x' ? W : H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let on = false;
        for (let d = -1; d <= 1 && !on; d++) {
          const xx = axis === 'x' ? x + d : x, yy = axis === 'x' ? y : y + d;
          if (xx >= 0 && xx < W && yy >= 0 && yy < H && ink[yy * W + xx] > thr) on = true;
        }
        if (on) out[axis === 'x' ? x : y] += 1;
      }
    }
    const L = axis === 'x' ? H : W;
    for (let i = 0; i < out.length; i++) out[i] /= L;
    return out;
  }

  function median(arr) { return Float32Array.from(arr).sort()[arr.length >> 1]; }

  function periodScore(prof, P) {
    const n = prof.length;
    let best = 0, bestPh = 0;
    for (let ph = 0; ph < P; ph += 0.5) {
      let sum = 0, cnt = 0;
      for (let x = ph; x < n; x += P) { sum += prof[Math.round(x)] || 0; cnt++; }
      if (cnt >= 2 && sum / cnt > best) { best = sum / cnt; bestPh = ph; }
    }
    return { score: best / (median(prof) + 1e-3), ph: bestPh };
  }

  // 번호는 칸 한가운데에 있다 → 칸 가운데 띠의 잉크가 칸 경계 띠보다 가장 많은 위상을 고름
  // (대구처럼 칸 테두리가 종이 모눈선과 겹쳐 선만으로는 위치를 알 수 없는 배치도 대응)
  function bandMean(prof, P, ph, from, to) {
    let sum = 0, cnt = 0;
    for (let x = ph; x < prof.length + P; x += P) {
      for (let d = from * P; d <= to * P; d += 1) {
        const i = Math.round(x + d);
        if (i >= 0 && i < prof.length) { sum += prof[i]; cnt++; }
      }
    }
    return cnt ? sum / cnt : 0;
  }
  function bestCenterPhase(prof, P) {
    let best = -Infinity, bestPh = 0;
    for (let ph = 0; ph < P; ph += 0.5) {
      const v = bandMean(prof, P, ph, 0.32, 0.68) - bandMean(prof, P, ph, -0.12, 0.12);
      if (v > best) { best = v; bestPh = ph; }
    }
    return bestPh;
  }
  // 칸 크기를 0.1px 단위로 다시 맞춤 (열·행을 따라 오차가 쌓이지 않도록)
  function refinePeriod(prof, P) {
    let best = { score: -1, P };
    for (let q = P - 1.5; q <= P + 1.5; q += 0.1) {
      const r = periodScore(prof, q);
      if (r.score > best.score) best = { score: r.score, P: q };
    }
    return best.P;
  }

  App.detectLayout = async (layoutSheet, box, total, aspect) => {
    const img = await readGray(layoutSheet, box);
    const { W, H, k } = img;
    const { ink, color } = inkMap(img);
    const sorted = Float32Array.from(ink).sort();
    const thr = color ? 10 : sorted[Math.floor(sorted.length * 0.8)];
    const cx = continuity(ink, W, H, 'x', thr), cy = continuity(ink, W, H, 'y', thr);
    const rawX = new Float32Array(W), rawY = new Float32Array(H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { rawX[x] += ink[y * W + x]; rawY[y] += ink[y * W + x]; }

    // 칸 수가 전체 도엽 수의 0.9~4.5배가 되는 크기만 후보로 (종이 모눈·두 배 크기 오인 방지)
    let best = null;
    for (let P = 8; P < W / 1.5; P += 0.5) {
      const Q0 = P / aspect;
      const ncell = (W / P) * (H / Q0);
      if (ncell < total * 0.9 || ncell > total * 4.5) continue;
      const sx = periodScore(cx, P);
      let sy = { score: -1 };
      let Q = Q0;
      for (let q = Q0 * 0.92; q <= Q0 * 1.08; q += 0.5) {
        const r = periodScore(cy, q);
        if (r.score > sy.score) { sy = r; Q = q; }
      }
      const score = sx.score + sy.score;
      if (!best || score > best.score) best = { score, P, Q, phx: sx.ph, phy: sy.ph };
    }
    if (!best) return null;
    let { P, Q } = best;
    P = refinePeriod(cx, P);
    Q = refinePeriod(cy, Q);
    const phx = bestCenterPhase(rawX, P), phy = bestCenterPhase(rawY, Q);

    // 영역을 덮는 격자 (0번 원본 px)
    const cw = P / k, ch = Q / k;
    let x0 = box.x + phx / k, y0 = box.y + phy / k;
    while (x0 - cw > box.x - cw * 0.5) x0 -= cw;
    while (y0 - ch > box.y - ch * 0.5) y0 -= ch;
    const cols = Math.max(1, Math.round((box.x + box.w - x0) / cw));
    const rows = Math.max(1, Math.round((box.y + box.h - y0) / ch));
    const grid = { x0, y0, cw, ch, cols, rows, color };
    grid.scores = cellScores(grid, ink, img, box);
    return grid;
  };

  // 칸 가운데(번호 자리)의 잉크 양
  function cellScores(g, ink, img, box) {
    const { W, H, k } = img;
    const out = [];
    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.cols; c++) {
        const x0 = (g.x0 + c * g.cw - box.x) * k, y0 = (g.y0 + r * g.ch - box.y) * k;
        const ax = Math.max(0, Math.round(x0 + g.cw * k * 0.3)), bx = Math.min(W, Math.round(x0 + g.cw * k * 0.7));
        const ay = Math.max(0, Math.round(y0 + g.ch * k * 0.22)), by = Math.min(H, Math.round(y0 + g.ch * k * 0.78));
        let sum = 0, cnt = 0;
        for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) { sum += ink[y * W + x]; cnt++; }
        out.push({ row: r, col: c, score: cnt ? sum / cnt : 0 });
      }
    }
    return out;
  }

  // 번호 칸들은 한 덩어리로 붙어 있다 → 가장 진한 칸에서 시작해, 이웃한 칸 중 진한 칸을 하나씩 붙여 전체 도엽 수만큼 고름
  // (대구 시가지 정답 68칸으로 비교: 진한 순 48칸 → 연결 성장 53칸 일치)
  function proposeCells(scores, total, order, seedCell) {
    const key = (r, c) => r + ',' + c;
    const sc = new Map(scores.map((x) => [key(x.row, x.col), x]));
    const sorted = scores.slice().sort((a, b) => b.score - a.score);
    const sel = new Map();
    const seed = seedCell && sc.get(key(seedCell.row, seedCell.col));
    if (seed) sel.set(key(seed.row, seed.col), seed);
    else if (sorted.length) sel.set(key(sorted[0].row, sorted[0].col), sorted[0]);
    while (sel.size < Math.min(total, scores.length)) {
      let best = null;
      for (const x of sel.values()) {
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const k = key(x.row + dr, x.col + dc);
          const n = sc.get(k);
          if (n && !sel.has(k) && (!best || n.score > best.score)) best = n;
        }
      }
      if (!best) break;
      sel.set(key(best.row, best.col), best);
    }
    return numberCells([...sel.values()].map(({ row, col }) => ({ row, col })), order);
  }
  function numberCells(cells, order) {
    return cells.slice().sort(ORDERS[order] || ORDERS['col-rtl']).map((c, i) => ({ row: c.row, col: c.col, no: i + 1 }));
  }

  /* ---------- 배치도 인식 창 ---------- */
  const lv = { zoom: 1, ox: 0, oy: 0 };
  App.layoutView = lv; // 시험용
  App.layoutWork = () => work; // 시험용
  let canvas, ctx;
  let work = null; // 편집 중인 배치 (적용 전까지 S.layout 과 별개)
  let mode = 'region';
  let selected = null; // {row, col}
  let seqNext = 1;
  let drag = null, draft = null;
  let lastScores = null;

  const layoutImg = () => App.layoutSheet();

  function renderRot() {
    const s0 = layoutImg();
    $('lay-rot-state').textContent = s0 && s0.rot ? `원래보다 ${s0.rot}° 돌림` : '원래 방향';
  }

  App.openLayoutDialog = () => {
    const s0 = layoutImg();
    if (!s0) return App.toast('0번(배치도) 원도를 먼저 불러오세요.');
    renderRot();
    work = S.layout ? JSON.parse(JSON.stringify(S.layout)) : null;
    selected = null;
    lastScores = null;
    $('lay-total').value = (work && work.total) || Math.max(App.mapSheets().length, 1);
    $('lay-order').value = (work && work.order) || 'col-rtl';
    setMode(work ? 'edit' : 'cell');
    $('layout-dialog').showModal();
    requestAnimationFrame(() => { fit(); render(); });
  };

  function setMode(m) {
    mode = m;
    document.querySelectorAll('[name="lay-mode"]').forEach((el) => (el.checked = el.value === m));
    if (m === 'sequence' && work) startStrokes();
    render();
  }

  /* ---------- 열 따라 긋기: 번호 순서대로 열(또는 행)을 긋면 그은 순서대로 1번부터 번호를 매김 ---------- */
  let strokes = []; // 긋기마다 매긴 칸 수 (마지막 긋기 취소용)
  function startStrokes() {
    if (work.cells.length) work.guide = work.cells.map(({ row, col }) => ({ row, col }));
    work.cells = [];
    strokes = [];
    seqNext = 1;
    selected = null;
    $('lay-auto').checked = false;
  }
  // 칸 하나에 다음 번호를 매김 (이미 매긴 칸은 건너뜀)
  function strokeAdd(cell) {
    if (!cell || findCell(cell.row, cell.col)) return false;
    work.cells.push({ row: cell.row, col: cell.col, no: seqNext++ });
    return true;
  }
  // 빠르게 그어 건너뛴 칸도 채움 (이전 칸 → 지금 칸 사이를 격자 단위로)
  function strokeTo(from, to, st) {
    if (!to) return;
    if (!from) { if (strokeAdd(to)) st.n++; return; }
    const n = Math.max(Math.abs(to.row - from.row), Math.abs(to.col - from.col));
    for (let i = 1; i <= n; i++) {
      const c = { row: Math.round(from.row + ((to.row - from.row) * i) / n), col: Math.round(from.col + ((to.col - from.col) * i) / n) };
      if (strokeAdd(c)) st.n++;
    }
  }
  function undoStroke() {
    const n = strokes.pop();
    if (!n) return;
    work.cells.sort((a, b) => a.no - b.no);
    work.cells.splice(work.cells.length - n, n);
    seqNext = work.cells.length + 1;
    render();
  }
  function useGuide() {
    if (!work.guide) return;
    work.cells = numberCells(work.guide, work.order);
    $('lay-auto').checked = true;
    setMode('edit');
  }

  function fit() {
    const s0 = layoutImg();
    const r = canvas.parentElement.getBoundingClientRect();
    const target = work && work.anchor
      ? { x: work.anchor.x - work.cw * 5, y: work.anchor.y - work.ch * 5, w: work.cw * 11, h: work.ch * 11 } // 그린 칸 주변
      : work ? { x: work.x0, y: work.y0, w: work.cw * work.cols, h: work.ch * work.rows } : { x: 0, y: 0, w: s0.w, h: s0.h };
    const pad = work ? 1.15 : 1.0;
    lv.zoom = Math.min(r.width / (target.w * pad), r.height / (target.h * pad));
    lv.ox = r.width / 2 - (target.x + target.w / 2) * lv.zoom;
    lv.oy = r.height / 2 - (target.y + target.h / 2) * lv.zoom;
  }

  const toImg = (sx, sy) => [(sx - lv.ox) / lv.zoom, (sy - lv.oy) / lv.zoom];
  const toScr = (x, y) => [x * lv.zoom + lv.ox, y * lv.zoom + lv.oy];

  function cellAt(x, y) {
    if (!work) return null;
    const col = Math.floor((x - work.x0) / work.cw), row = Math.floor((y - work.y0) / work.ch);
    if (col < 0 || row < 0 || col >= work.cols || row >= work.rows) return null;
    return { row, col };
  }
  const findCell = (row, col) => work.cells.find((c) => c.row === row && c.col === col);

  function missingNumbers() {
    const have = new Set(work ? work.cells.map((c) => c.no) : []);
    const out = [];
    for (let i = 1; i <= work.total; i++) if (!have.has(i)) out.push(i);
    return out;
  }

  function render() {
    const s0 = layoutImg();
    if (!s0 || !canvas) return;
    const wrap = canvas.parentElement.getBoundingClientRect();
    const d = window.devicePixelRatio || 1;
    canvas.width = Math.round(wrap.width * d);
    canvas.height = Math.round(wrap.height * d);
    canvas.style.width = wrap.width + 'px';
    canvas.style.height = wrap.height + 'px';
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = '#3a403e';
    ctx.fillRect(0, 0, wrap.width, wrap.height);
    const pk = s0.preview.width / s0.w;
    ctx.setTransform(d * lv.zoom / pk, 0, 0, d * lv.zoom / pk, d * lv.ox, d * lv.oy);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(s0.preview, 0, 0);
    ctx.setTransform(d, 0, 0, d, 0, 0);

    if (work) {
      const [gx, gy] = toScr(work.x0, work.y0);
      const cw = work.cw * lv.zoom, ch = work.ch * lv.zoom;
      // 자동 제안(안내용): 점선 테두리
      if (mode === 'sequence' && work.guide) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(243,156,18,0.9)';
        ctx.lineWidth = 2;
        for (const c of work.guide) if (!findCell(c.row, c.col)) ctx.strokeRect(gx + c.col * cw + 3, gy + c.row * ch + 3, cw - 6, ch - 6);
        ctx.restore();
      }
      // 번호 칸
      for (const c of work.cells) {
        const x = gx + c.col * cw, y = gy + c.row * ch;
        ctx.fillStyle = 'rgba(25,179,166,0.28)';
        ctx.fillRect(x, y, cw, ch);
      }
      ctx.strokeStyle = 'rgba(30,120,255,0.85)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let c = 0; c <= work.cols; c++) { ctx.moveTo(gx + c * cw + 0.5, gy); ctx.lineTo(gx + c * cw + 0.5, gy + work.rows * ch); }
      for (let r = 0; r <= work.rows; r++) { ctx.moveTo(gx, gy + r * ch + 0.5); ctx.lineTo(gx + work.cols * cw, gy + r * ch + 0.5); }
      ctx.stroke();
      const dup = duplicates();
      const fs = Math.max(9, Math.min(28, ch * 0.42));
      ctx.font = `700 ${fs}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const c of work.cells) {
        const x = gx + (c.col + 0.5) * cw, y = gy + (c.row + 0.5) * ch;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.strokeText(String(c.no), x, y);
        ctx.fillStyle = dup.has(c.no) || c.no > work.total ? '#c0392b' : '#0d5e57';
        ctx.fillText(String(c.no), x, y);
      }
      // 번호 순서 선 (긋기 결과 확인용)
      if (mode === 'sequence' && work.cells.length > 1) {
        const ord = work.cells.slice().sort((a, b) => a.no - b.no);
        ctx.strokeStyle = 'rgba(13,94,87,0.55)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ord.forEach((c, i) => { const x = gx + (c.col + 0.5) * cw, y = gy + (c.row + 0.72) * ch; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        ctx.stroke();
      }
      if (selected) {
        ctx.strokeStyle = '#f39c12';
        ctx.lineWidth = 3;
        ctx.strokeRect(gx + selected.col * cw, gy + selected.row * ch, cw, ch);
      }
    }
    if (draft) {
      const [a, b] = toScr(draft.x, draft.y);
      ctx.strokeStyle = mode === 'cell' ? '#f39c12' : '#19b3a6';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeRect(a, b, draft.w * lv.zoom, draft.h * lv.zoom);
      ctx.setLineDash([]);
    }
    renderSide();
  }

  function duplicates() {
    const seen = new Set(), dup = new Set();
    for (const c of work ? work.cells : []) (seen.has(c.no) ? dup : seen).add(c.no);
    return dup;
  }

  function renderSide() {
    const has = !!work;
    document.querySelectorAll('.lay-step').forEach((el, i) => {
      const done = [has, has && work.cells.length > 0, false][i];
      el.classList.toggle('is-done', done);
      el.classList.toggle('is-current', i === (has ? (work.cells.length ? 2 : 1) : 0));
    });
    $('lay-grid-box').hidden = !has;
    $('lay-stroke-box').hidden = !has || mode !== 'sequence';
    if (has && mode === 'sequence') {
      $('lay-use-guide').hidden = !(work.guide && work.guide.length);
      $('lay-undo-stroke').disabled = !strokes.length;
      $('lay-stroke-count').textContent = `${work.cells.length} / ${work.total}칸 · 긋기 ${strokes.length}번`;
    }
    $('lay-summary').hidden = !has;
    $('lay-apply').disabled = !has || !work.cells.length;
    $('lay-apply-arrange').disabled = !has || !work.cells.length;
    const hint = {
      region: '(실험) 번호가 적힌 칸들 전체를 딱 맞게 감싸도록 드래그하세요. 바깥 글씨가 섞이거나 전체 도엽 수가 틀리면 칸 크기가 틀릴 수 있습니다.',
      cell: work && work.anchor && !work.refined
        ? '격자가 번호와 어긋나면: 첫 칸에서 멀리 떨어진(가로·세로로 3칸 이상) 칸 하나를 더 그리세요. 두 칸 사이 거리로 칸 크기를 정확히 맞춥니다.'
        : '① 배치도에서 번호 하나가 들어 있는 칸(선으로 둘러싼 사각형) 하나를 모서리에서 모서리까지 드래그하세요. 확대(휠)해서 그리면 더 정확합니다. 그 크기에 맞춰 격자 전체를 찾습니다.',
      edit: '클릭: 칸 넣기·선택 · 빈 칸에서 끌기: 여러 칸 넣기 · 번호 칸에서 끌기: 여러 칸 빼기 · Delete: 선택한 칸 빼기 · 화면 이동: 오른쪽 버튼 끌기 또는 Shift+끌기',
      sequence: `${work && work.anchor && !work.refined ? '(격자가 어긋나 보이면 ①을 다시 고르고 멀리 떨어진 칸을 하나 더 그리세요) ' : ''}번호 순서대로 열마다 첫 칸에서 끝 칸까지 그으세요 (예: 오른쪽 열부터, 위 → 아래). 클릭하면 한 칸씩. 다음 번호: ${seqNext} / ${work ? work.total : ''} · Backspace: 마지막 긋기 취소 · 화면 이동: 오른쪽 버튼 끌기`,
    }[mode];
    $('lay-hint').textContent = hint;
    if (!has) return;
    $('lay-cols').value = work.cols;
    $('lay-rows').value = work.rows;
    $('lay-cellsize').textContent = `칸 ${Math.round(work.cw)} × ${Math.round(work.ch)}px`;
    const miss = missingNumbers();
    const dup = [...duplicates()];
    const sheetsByNo = new Map(App.mapSheets().map((s) => [App.sheetNumber(s), s]));
    const placed = App.mapSheets().filter((s) => work.cells.some((c) => c.no === App.sheetNumber(s))).length;
    $('lay-summary').innerHTML = [
      `번호 매긴 칸 <b>${work.cells.length}</b> / 전체 ${work.total}`,
      `불러온 원도 ${App.mapSheets().length}장 중 <b>${placed}</b>장이 칸과 짝지어짐`,
      miss.length ? `<span class="warn">빠진 번호: ${compactList(miss)}</span>` : '빠진 번호 없음',
      dup.length ? `<span class="warn">중복 번호: ${dup.join(', ')}</span>` : '',
      App.mapSheets().length > placed
        ? `<span class="muted">칸이 없는 원도: ${App.mapSheets().filter((s) => !work.cells.some((c) => c.no === App.sheetNumber(s))).map((s) => App.sheetNumber(s)).join(', ')}</span>` : '',
    ].filter(Boolean).join('<br>');
    const selBox = $('lay-selected');
    const sc = selected && findCell(selected.row, selected.col);
    selBox.hidden = !sc;
    if (sc) {
      const sh = sheetsByNo.get(sc.no);
      $('lay-sel-title').textContent = `선택한 칸 (행 ${sc.row + 1}, 열 ${sc.col + 1})`;
      if (document.activeElement !== $('lay-sel-no')) $('lay-sel-no').value = sc.no;
      $('lay-sel-sheet').textContent = sh ? `→ ${App.newName(sh)}` : '→ 불러온 원도 없음 (빈 틀로 배열)';
    }
  }

  function compactList(nums) {
    const out = [];
    for (let i = 0; i < nums.length; i++) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      out.push(j > i ? `${nums[i]}–${nums[j]}` : String(nums[i]));
      i = j;
    }
    return out.join(', ');
  }

  async function runDetect(box) {
    const s0 = layoutImg();
    const total = Math.max(1, parseInt($('lay-total').value, 10) || App.mapSheets().length || 1);
    const aspect = S.frameSize ? S.frameSize.w / S.frameSize.h : 1.25;
    $('lay-hint').textContent = '배치도를 분석하는 중…';
    const g = await App.detectLayout(s0, box, total, aspect);
    if (!g) {
      App.toast('칸을 찾지 못했습니다. [칸 하나 그리기]로 칸 크기를 알려 주세요.');
      work = { x0: box.x, y0: box.y, cw: box.w / 4, ch: box.h / 4, cols: 4, rows: 4, total, order: $('lay-order').value, cells: [] };
      setMode('cell');
      return;
    }
    lastScores = { scores: g.scores, key: `${g.x0},${g.y0},${g.cw},${g.ch}` };
    $('lay-auto').checked = true;
    work = {
      x0: g.x0, y0: g.y0, cw: g.cw, ch: g.ch, cols: g.cols, rows: g.rows, total,
      order: $('lay-order').value, region: box,
      cells: proposeCells(g.scores, total, $('lay-order').value),
    };
    App.logOp('layoutDetect');
    // 자동 제안은 안내(점선)로 보여 주고, 번호는 열 따라 긋기로 매김. 제안이 맞으면 [자동 제안 그대로 쓰기]
    setMode('sequence');
    fit();
    render();
  }

  // 칸 하나를 그려 격자 크기·위치를 다시 맞춤 → 번호 칸도 다시 제안
  /* ---------- 칸 하나에서 격자 찾기 (기본 방식) ----------
   * 사용자가 그린 칸 하나의 크기 ±15% 안에서만 칸 크기·위치를 찾는다 → 2배·절반 크기로 틀리지 않음.
   * 점수 = 칸 경계에 선이 있는 정도 + 칸 한가운데에 번호(진한 빨강/검정)가 있는 정도
   * (남산정: 칸 경계는 옅은 갈색 선, 그 아래에 비슷한 색의 종이 모눈이 1/5 간격으로 깔려 있음)
   */
  function lineAndNumberMaps(img) {
    const { W, H, data } = img;
    const n = W * H;
    const dark = new Float32Array(n), rg = new Float32Array(n);
    let sumAbs = 0;
    for (let i = 0; i < n; i++) {
      dark[i] = Math.max(0, 220 - (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3);
      rg[i] = data[i * 4] - data[i * 4 + 1];
      sumAbs += Math.abs(rg[i]);
    }
    const color = sumAbs / n > 4;
    let num = dark;
    if (color) {
      const p90 = Float32Array.from(rg).sort()[Math.floor(n * 0.9)];
      num = rg.map((v) => Math.max(0, v - p90)); // 진한 빨강 = 번호
      // 번호(세로로 긴 빨간 막대)를 칸 경계선으로 착각하지 않도록, 선을 셀 때는 진한 빨강을 뺌
      for (let i = 0; i < n; i++) if (rg[i] > p90) dark[i] = 0;
    }
    // 선: 열(행)마다 진하기의 '중앙값'을 씀. 칸 경계선은 종이 모눈보다 진하고 위아래로 끝까지 이어지므로 중앙값이 높고,
    //     세로 글씨나 번호처럼 일부에만 있는 진한 획은 중앙값에 거의 영향을 주지 않음
    const lx = new Float32Array(W), ly = new Float32Array(H), nx = new Float32Array(W), ny = new Float32Array(H);
    const col = new Float32Array(H), row = new Float32Array(W);
    const med3 = (get, len, out, other) => {
      for (let a = 0; a < len; a++) {
        for (let b = 0; b < other.length; b++) {
          // 선이 1px 기울어 있어도 잡히도록 이웃 1px 중 최댓값
          other[b] = Math.max(get(a - 1, b), get(a, b), get(a + 1, b));
        }
        out[a] = Float32Array.from(other).sort()[other.length >> 1];
      }
    };
    med3((x, y) => (x < 0 || x >= W ? 0 : dark[y * W + x]), W, lx, col);
    med3((y, x) => (y < 0 || y >= H ? 0 : dark[y * W + x]), H, ly, row);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = num[y * W + x]; nx[x] += v; ny[y] += v; }
    return { lx, ly, nx, ny, num, color };
  }
  function std(a) { let m = 0; for (const v of a) m += v; m /= a.length; let s = 0; for (const v of a) s += (v - m) ** 2; return Math.sqrt(s / a.length) + 1e-6; }
  // 한 방향(가로 또는 세로)의 칸 크기·위치: P0(그린 크기), e0(그린 칸의 시작 경계)
  function fitAxis(lp, np, P0, e0) {
    const sl = std(lp), sn = std(np);
    let best = null;
    const S_ = (App.gridParams && App.gridParams.S) || 0.08, NW = (App.gridParams && App.gridParams.NW) || 2;
    for (let P = P0 * (1 - S_); P <= P0 * (1 + S_); P += 0.25) {
      for (let ph = e0 - P * 0.15; ph <= e0 + P * 0.15; ph += 0.5) {
        const line = bandMean(lp, P, ph, -0.03, 0.03) - bandMean(lp, P, ph, 0.2, 0.8);
        const num = bandMean(np, P, ph, 0.35, 0.65) - bandMean(np, P, ph, -0.15, 0.15);
        const sc = line / sl + NW * num / sn;
        if (!best || sc > best.sc) best = { sc, P, ph };
      }
    }
    return best;
  }

  // 두 번째 칸: 첫 칸과의 거리를 칸 수로 나눠 칸 크기를 정확히 다시 계산
  function refineWithSecondCell(c2) {
    const a = work.anchor;
    const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = c2.x + c2.w / 2, by = c2.y + c2.h / 2;
    const nx = Math.round((bx - ax) / work.cw), ny = Math.round((by - ay) / work.ch);
    if (Math.abs(nx) < 2 && Math.abs(ny) < 2) {
      App.toast('첫 칸과 2칸 이상 떨어진 칸을 그려야 크기를 맞출 수 있습니다. 가로·세로로 멀리 떨어진 칸일수록 정확합니다.', 6000);
      return false;
    }
    if (Math.abs(nx) >= 2) work.cw = Math.abs(bx - ax) / Math.abs(nx);
    if (Math.abs(ny) >= 2) work.ch = Math.abs(by - ay) / Math.abs(ny);
    // 첫 칸 중심이 칸 한가운데 오도록 격자 위치를 다시 잡음
    const area = work.region;
    let x0 = ax - work.cw / 2, y0 = ay - work.ch / 2;
    while (x0 - work.cw > area.x - work.cw * 0.5) x0 -= work.cw;
    while (y0 - work.ch > area.y - work.ch * 0.5) y0 -= work.ch;
    const shiftC = Math.round((work.x0 - x0) / work.cw), shiftR = Math.round((work.y0 - y0) / work.ch);
    work.x0 = x0; work.y0 = y0;
    work.cols = Math.max(1, Math.round((area.x + area.w - x0) / work.cw));
    work.rows = Math.max(1, Math.round((area.y + area.h - y0) / work.ch));
    const mv = (list) => list && list.forEach((x) => { x.col += shiftC; x.row += shiftR; });
    mv(work.cells); mv(work.guide);
    work.refined = { nx, ny };
    App.logOp('layoutEdit');
    App.toast(`두 칸 사이 ${Math.abs(nx)}칸·${Math.abs(ny)}줄로 칸 크기를 ${work.cw.toFixed(1)}×${work.ch.toFixed(1)}px로 맞췄습니다.`);
    return true;
  }
  App._refineWithSecondCell = (c2) => refineWithSecondCell(c2); // 시험용

  async function gridFromCell(c) {
    // 이미 첫 칸으로 격자를 찾았으면, 새로 그린 칸은 '두 번째 칸'으로 써서 크기를 맞춤
    if (work && work.anchor && !work.refined && mode === 'cell') {
      if (refineWithSecondCell(c)) { setMode('sequence'); fit(); render(); }
      return;
    }
    const s0 = layoutImg();
    const total = Math.max(1, parseInt($('lay-total').value, 10) || App.mapSheets().length || 1);
    // 그린 칸 주변 ±7칸을 분석 (이미지 밖은 잘라냄)
    const R = (App.gridParams && App.gridParams.R) || 3;
    const area = {
      x: Math.max(0, c.x - c.w * R), y: Math.max(0, c.y - c.h * R),
    };
    area.w = Math.min(s0.w, c.x + c.w * (R + 1)) - area.x;
    area.h = Math.min(s0.h, c.y + c.h * (R + 1)) - area.y;
    $('lay-hint').textContent = '칸 크기와 위치를 맞추는 중…';
    await new Promise((r) => setTimeout(r));
    const img = await readGray(s0, area);
    const k = img.k;
    const m = lineAndNumberMaps(img);
    const fx = fitAxis(m.lx, m.nx, c.w * k, (c.x - area.x) * k);
    const fy = fitAxis(m.ly, m.ny, c.h * k, (c.y - area.y) * k);
    const cw = fx.P / k, ch = fy.P / k;
    let x0 = area.x + fx.ph / k, y0 = area.y + fy.ph / k;
    while (x0 - cw > area.x - cw * 0.5) x0 -= cw;
    while (y0 - ch > area.y - ch * 0.5) y0 -= ch;
    const cols = Math.max(1, Math.round((area.x + area.w - x0) / cw));
    const rows = Math.max(1, Math.round((area.y + area.h - y0) / ch));
    const order = $('lay-order').value;
    // 두 번째 칸으로 넓은 범위를 다룰 수 있도록 격자는 0번 이미지 전체로 넓힘
    const full = { x: 0, y: 0, w: s0.w, h: s0.h };
    while (x0 - cw > -cw * 0.5) x0 -= cw;
    while (y0 - ch > -ch * 0.5) y0 -= ch;
    const fcols = Math.max(1, Math.round((s0.w - x0) / cw)), frows = Math.max(1, Math.round((s0.h - y0) / ch));
    work = { x0, y0, cw, ch, cols: fcols, rows: frows, total, order, region: full, anchor: { ...c }, cells: [] };
    void cols; void rows;
    // 번호 칸 제안: 그린 칸에서 시작해 번호가 진한 이웃 칸을 이어 붙임 (안내용)
    // 번호 칸 제안은 분석한 범위 안에서만 (범위 밖 칸은 점수 0)
    const scores = cellScores(work, m.num, img, area).map((x) => {
      const cx = x0 + (x.col + 0.5) * cw, cy = y0 + (x.row + 0.5) * ch;
      return cx < area.x || cy < area.y || cx > area.x + area.w || cy > area.y + area.h ? { ...x, score: 0 } : x;
    });
    const seed = { row: Math.floor((c.y + c.h / 2 - y0) / ch), col: Math.floor((c.x + c.w / 2 - x0) / cw) };
    work.cells = proposeCells(scores, total, order, seed);
    App.logOp('layoutDetect');
    setMode('sequence');
    fit();
    render();
  }
  async function regridFromCell(c) { return gridFromCell(c); }
  App._gridFromCell = gridFromCell; // 시험용


  function clickCell(cell) {
    if (!cell) { selected = null; return render(); }
    const existing = findCell(cell.row, cell.col);
    if (mode === 'sequence') {
      const n = seqNext++;
      work.cells = work.cells.filter((c) => c.no !== n && !(c.row === cell.row && c.col === cell.col));
      work.cells.push({ row: cell.row, col: cell.col, no: n });
      selected = cell;
      return render();
    }
    if (existing) {
      selected = cell;
    } else {
      const miss = missingNumbers();
      const no = miss.length ? miss[0] : work.cells.reduce((m, c) => Math.max(m, c.no), 0) + 1;
      work.cells.push({ row: cell.row, col: cell.col, no });
      selected = cell;
      autoRenumber();
    }
    render();
  }

  // '번호 자동 매기기'가 켜져 있으면 칸을 넣고 뺄 때마다 순서대로 다시 번호를 매김
  function autoRenumber() {
    if ($('lay-auto').checked) work.cells = numberCells(work.cells, work.order);
  }

  // 끌어서 칠하기: 칸을 넣거나 뺌 (번호는 손을 뗄 때 한꺼번에)
  function paintCell(cell, op) {
    if (!cell) return;
    const ex = findCell(cell.row, cell.col);
    if (op === 'remove' && ex) work.cells = work.cells.filter((c) => c !== ex);
    if (op === 'add' && !ex) work.cells.push({ row: cell.row, col: cell.col, no: 0 });
    render();
  }
  function autoRenumberOrFill() {
    if ($('lay-auto').checked) return autoRenumber();
    // 자동 매기기가 꺼져 있으면 새 칸에만 빠진 번호를 차례로 넣음
    const miss = missingNumbers();
    for (const c of work.cells) if (!c.no) c.no = miss.length ? miss.shift() : work.cells.reduce((m, x) => Math.max(m, x.no), 0) + 1;
  }

  function removeSelected() {
    if (!selected) return;
    work.cells = work.cells.filter((c) => !(c.row === selected.row && c.col === selected.col));
    selected = null;
    autoRenumber();
    render();
  }

  // 검토한 배치를 적용: 원도마다 격자 위치(row, col)를 정함
  function applyLayout(arrange) {
    App.checkpoint();
    S.layout = JSON.parse(JSON.stringify(work));
    S.layout.cells.sort((a, b) => a.no - b.no);
    const minR = Math.min(...S.layout.cells.map((c) => c.row)), minC = Math.min(...S.layout.cells.map((c) => c.col));
    S.layout.offset = { row: minR, col: minC };
    App.updateGrids();
    App.logOp('layout');
    $('layout-dialog').close();
    if (arrange) App.arrangeByLayout();
    App.emit('change');
    App.fitView();
    const loose = App.mapSheets().filter((s) => !s.grid).length;
    App.status(loose
      ? `배치를 적용했습니다. 칸과 짝지어지지 않은 원도 ${loose}장 — [원도 대응표]에서 번호를 확인하세요. 다음: [도곽 검수]로 원도마다 네 모서리를 확인하세요.`
      : '배치를 적용했습니다. 다음: [도곽 검수]로 원도마다 네 모서리를 확인하세요 (맞으면 Enter).');
  }

  /* ---------- 배치대로 자동 배열 ---------- */
  App.layoutCellSize = () => {
    if (S.frameSize) return { w: S.frameSize.w, h: S.frameSize.h };
    const ms = App.mapSheets();
    if (!ms.length) return { w: 1000, h: 800 };
    return {
      w: Math.max(...ms.map((s) => App.cropSize(s).w * s.transform.scale)),
      h: Math.max(...ms.map((s) => App.cropSize(s).h * s.transform.scale)),
    };
  };

  // 배치표의 모든 칸 (월드 좌표의 사각 틀)
  App.layoutFrames = () => {
    if (!S.layout || !S.layout.cells.length) return [];
    const { w, h } = App.layoutCellSize();
    const off = S.layout.offset || { row: 0, col: 0 };
    return S.layout.cells.map((c) => ({ no: c.no, x: (c.col - off.col) * w, y: (c.row - off.row) * h, w, h }));
  };

  App.arrangeByLayout = () => {
    const frames = App.layoutFrames();
    if (!frames.length) return false;
    const { w, h } = App.layoutCellSize();
    const byNo = new Map(frames.map((f) => [f.no, f]));
    const maxY = Math.max(...frames.map((f) => f.y + f.h));
    let extra = 0;
    for (const s of App.mapSheets()) {
      const f = byNo.get(App.sheetNumber(s));
      if (!s.frame) s.transform.rotation = 0;
      if (f) {
        App.placeAt(s, f.x + w / 2, f.y + h / 2);
      } else {
        // 배치표에 없는 원도는 아래쪽에 한 줄로
        App.placeAt(s, extra * w * 1.05 + w / 2, maxY + h * 0.4 + h / 2);
        extra++;
      }
    }
    return true;
  };

  /* ---------- 이벤트 ---------- */
  App.initLayout = () => {
    canvas = $('layout-canvas2');
    ctx = canvas.getContext('2d');
    new ResizeObserver(() => $('layout-dialog').open && render()).observe(canvas.parentElement);

    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      const r = canvas.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const start = toImg(sx, sy);
      const pan = e.button !== 0 || e.shiftKey || ((mode === 'edit' || mode === 'sequence') && !cellAt(...start));
      if (mode === 'sequence' && !pan) {
        const st = { n: 0, last: cellAt(...start) };
        strokeTo(null, st.last, st);
        drag = { sx, sy, moved: false, stroke: st };
        return render();
      }
      // 칸 클릭 모드에서 칸 위를 끌면: 빈 칸에서 시작하면 여러 칸 넣기, 번호 칸에서 시작하면 여러 칸 빼기
      const c0 = mode === 'edit' && !pan ? cellAt(...start) : null;
      const paint = c0 ? (findCell(c0.row, c0.col) ? 'remove' : 'add') : null;
      drag = { sx, sy, ox: lv.ox, oy: lv.oy, moved: false, pan, start, paint, c0 };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const r = canvas.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      if (Math.hypot(sx - drag.sx, sy - drag.sy) > 4) drag.moved = true;
      if (!drag.moved) return;
      if (drag.stroke) {
        const c = cellAt(...toImg(sx, sy));
        if (c && (!drag.stroke.last || c.row !== drag.stroke.last.row || c.col !== drag.stroke.last.col)) {
          strokeTo(drag.stroke.last, c, drag.stroke);
          drag.stroke.last = c;
        }
      } else if (drag.paint) {
        if (!drag.painted) { drag.painted = true; paintCell(drag.c0, drag.paint); }
        paintCell(cellAt(...toImg(sx, sy)), drag.paint);
      } else if (drag.pan || (e.buttons & 6)) {
        lv.ox = drag.ox + sx - drag.sx;
        lv.oy = drag.oy + sy - drag.sy;
      } else {
        const [x, y] = toImg(sx, sy);
        draft = { x: Math.min(x, drag.start[0]), y: Math.min(y, drag.start[1]), w: Math.abs(x - drag.start[0]), h: Math.abs(y - drag.start[1]) };
      }
      render();
    });
    canvas.addEventListener('pointerup', async (e) => {
      const d = drag;
      drag = null;
      if (!d) return;
      if (d.stroke) {
        if (d.stroke.n) { strokes.push(d.stroke.n); App.logOp('layoutStroke'); }
        if (work.cells.length === work.total) App.toast(`${work.total}칸 모두 번호를 매겼습니다. 확인 후 적용하세요.`);
        return render();
      }
      const r = canvas.getBoundingClientRect();
      const [x, y] = toImg(e.clientX - r.left, e.clientY - r.top);
      if (draft && draft.w > 4 && draft.h > 4) {
        const box = draft;
        draft = null;
        if (mode === 'region') await runDetect(box);
        else if (mode === 'cell') await regridFromCell(box);
        return;
      }
      draft = null;
      if (d.paint && d.moved) { autoRenumberOrFill(); App.logOp('layoutEdit'); return render(); }
      if (!d.moved && (mode === 'edit' || mode === 'sequence') && e.button === 0) clickCell(cellAt(x, y));
      else render();
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const [ix, iy] = toImg(sx, sy);
      lv.zoom = App.clamp(lv.zoom * Math.exp(-e.deltaY * 0.0015), 0.02, 30);
      lv.ox = sx - ix * lv.zoom;
      lv.oy = sy - iy * lv.zoom;
      render();
    }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    $('layout-dialog').addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (mode === 'sequence' && e.key === 'Backspace') { e.preventDefault(); return undoStroke(); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); removeSelected(); }
    });
    document.querySelectorAll('[name="lay-mode"]').forEach((el) => el.addEventListener('change', () => setMode(el.value)));
    $('lay-fit').addEventListener('click', () => { fit(); render(); });
    $('lay-cancel').addEventListener('click', () => $('layout-dialog').close());
    $('lay-apply').addEventListener('click', () => applyLayout(false));
    $('lay-apply-arrange').addEventListener('click', () => applyLayout(true));
    $('lay-renumber').addEventListener('click', () => {
      if (!work) return;
      work.order = $('lay-order').value;
      work.cells = numberCells(work.cells, work.order);
      $('lay-auto').checked = true;
      render();
    });
    $('lay-total').addEventListener('change', () => {
      const v = parseInt($('lay-total').value, 10);
      if (work && v > 0) { work.total = v; render(); }
    });
    $('lay-redetect').addEventListener('click', () => { work = null; selected = null; setMode('cell'); fit(); render(); });
    $('lay-clear').addEventListener('click', () => { if (work) { work.cells = []; selected = null; render(); } });
    const dims = (dc, dr) => { if (!work) return; work.cols = Math.max(1, work.cols + dc); work.rows = Math.max(1, work.rows + dr); work.cells = work.cells.filter((c) => c.col < work.cols && c.row < work.rows); render(); };
    $('lay-cols').addEventListener('change', () => dims(parseInt($('lay-cols').value, 10) - work.cols, 0));
    $('lay-rows').addEventListener('change', () => dims(0, parseInt($('lay-rows').value, 10) - work.rows));
    // 격자 전체를 한 칸 단위로 늘리거나(왼쪽·위로) 0번 px 단위로 밀기
    document.querySelectorAll('[data-lay-shift]').forEach((b) => b.addEventListener('click', () => {
      if (!work) return;
      const [dx, dy] = b.dataset.layShift.split(',').map(Number);
      const step = Math.max(1, 1 / lv.zoom);
      work.x0 += dx * step;
      work.y0 += dy * step;
      render();
    }));
    document.querySelectorAll('[data-lay-grow]').forEach((b) => b.addEventListener('click', () => {
      if (!work) return;
      const side = b.dataset.layGrow;
      if (side === 'left') { work.x0 -= work.cw; work.cols++; work.cells.forEach((c) => c.col++); }
      if (side === 'top') { work.y0 -= work.ch; work.rows++; work.cells.forEach((c) => c.row++); }
      if (side === 'right') work.cols++;
      if (side === 'bottom') work.rows++;
      if (selected) { if (side === 'left') selected.col++; if (side === 'top') selected.row++; }
      render();
    }));
    $('lay-sel-no').addEventListener('change', () => {
      const c = selected && findCell(selected.row, selected.col);
      const v = parseInt($('lay-sel-no').value, 10);
      if (!c || !(v > 0) || v === c.no) return;
      $('lay-auto').checked = false; // 번호를 직접 고치면 자동 매기기를 끔
      // 이미 다른 칸에 있는 번호면 두 칸의 번호를 맞바꿈
      const other = work.cells.find((x) => x !== c && x.no === v);
      if (other) other.no = c.no;
      c.no = v;
      render();
    });
    $('lay-sel-remove').addEventListener('click', removeSelected);
    $('lay-undo-stroke').addEventListener('click', undoStroke);
    $('lay-restart-stroke').addEventListener('click', () => { if (work) { work.cells = []; strokes = []; seqNext = 1; render(); } });
    $('lay-use-guide').addEventListener('click', useGuide);
    $('btn-layout-detect').addEventListener('click', App.openLayoutDialog);
    // 배치도 돌리기: 0번 이미지 자체를 돌림. 이미 그린 격자는 방향이 맞지 않으므로 지움
    const rotate = async (deg) => {
      const s0 = layoutImg();
      if (!s0) return;
      if (work && (work.cells.length || work.anchor) && !confirm('배치도를 돌리면 지금 그린 격자와 번호가 지워집니다. 계속할까요?')) return;
      $('lay-hint').textContent = '배치도를 돌리는 중…';
      await App.rotateSheetImage(s0, deg);
      work = null; selected = null; S.layout = null;
      App.logOp('layoutRotate');
      setMode('cell'); fit(); render();
      renderRot();
      App.emit('change');
    };
    $('lay-rot-l').addEventListener('click', () => rotate(-90));
    $('lay-rot-r').addEventListener('click', () => rotate(90));
    $('lay-rot-180').addEventListener('click', () => rotate(180));
  };
})(window.App);
