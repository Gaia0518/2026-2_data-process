/* 모서리 검수 화면 — 사람이 도곽을 '찾지' 않고 '확인만' 하도록
 *
 * 1) 네 모서리를 한 화면 4칸에 동시에 크게 보여 줌 (확대·이동 필요 없음)
 * 2) 앞 원도의 도곽을 출발점으로 미리 찍고 가까운 도곽선에 맞춰 둠 (같은 묶음은 스캔 조건이 같아 모서리 위치가 비슷)
 * 3) 모서리 좌표 숫자를 같은 화면에서 확인·입력 (배치표가 있으면 앞 원도와의 위치 차이로 미리 채움)
 * 4) 키보드로 진행: Enter 맞음→다음 · Backspace 이전 · 1~4 모서리 고르기 · 방향키 1px(Shift 10px) · Alt+클릭 붙이지 않고 그 자리
 */
(function (App) {
  'use strict';
  const S = App.state;
  const $ = (id) => document.getElementById(id);
  const NAMES = ['왼쪽 위', '오른쪽 위', '오른쪽 아래', '왼쪽 아래'];
  const PANE_ORDER = [0, 1, 3, 2]; // 화면 배치: 위 줄 [왼위, 오위], 아래 줄 [왼아, 오아]
  const KEYS = ['left', 'right', 'top', 'bottom'];

  let list = [], idx = 0, sheet = null;
  let pts = [], state = [], active = 0; // state: 'snap' | 'pred' | 'user'
  let views = []; // 칸마다 보여 주는 중심 (원본 px)
  let zooms = [1, 1, 1, 1]; // 칸마다 확대 배율 (1 = 기본)
  let coordPred = {}; // 미리 채운 좌표 칸 표시
  let busy = false;

  /* ---------- 원본 해독 (칸 확대·도곽선 맞추기에 씀). 다음 원도는 미리 해독해 둠 ---------- */
  async function ensureFull(s) {
    if (s._full) return s._full;
    if (!s._fullP) s._fullP = createImageBitmap(s.file).then((b) => (s._full = b)).catch(() => null);
    return s._fullP;
  }
  function release(s) {
    if (s && s._full && s !== sheet) { s._full.close && s._full.close(); s._full = null; s._fullP = null; }
  }

  /* ---------- 미리 찍기 ---------- */
  function lastDone(before) {
    for (let i = before - 1; i >= 0; i--) if (list[i].frame) return list[i];
    for (let i = before + 1; i < list.length; i++) if (list[i].frame && list[i].frame.reviewed) return list[i];
    return null;
  }
  async function predict(s) {
    // 이미 확인한 도곽이 있으면 그대로
    if (s.frame && s.frame.reviewed) return { pts: s.frame.corners.map((c) => c.slice()), state: [0, 1, 2, 3].map(() => 'user') };
    let guess;
    const prev = lastDone(list.indexOf(s));
    if (s.frame) guess = s.frame.corners.map((c) => c.slice()); // 자동 지정 결과
    else if (prev) {
      // 앞 원도의 모서리 위치를 이미지 크기 비율로 옮겨 옴 (스캔 크기가 조금 달라도 맞도록)
      const kx = s.w / prev.w, ky = s.h / prev.h;
      guess = prev.frame.corners.map(([x, y]) => [x * kx, y * ky]);
    } else {
      const ref = App.refFrame ? App.refFrame(s) : null;
      const w = ref ? ref.w : s.w * 0.76, h = ref ? ref.h : s.h * 0.74;
      const x0 = (s.w - w) / 2, y0 = (s.h - h) / 2;
      guess = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]];
    }
    const out = [], st = [];
    const big = Math.max(s.w, s.h);
    for (let c = 0; c < 4; c++) {
      const r = await App.snapCorner(s, guess[c][0], guess[c][1], c, { r: Math.round(big * 0.02) });
      const ok = r.snapped && Math.hypot(r.x - guess[c][0], r.y - guess[c][1]) < big * 0.03;
      out.push(ok ? [r.x, r.y] : guess[c]);
      st.push(ok ? 'snap' : 'pred');
    }
    return { pts: out, state: st };
  }

  function predictCoords(s) {
    if (App.hasCoords(s)) return { c: { ...s.coords }, pred: {} };
    const prev = [...list.slice(0, list.indexOf(s))].reverse().find(App.hasCoords);
    if (!prev) return { c: { ...(s.coords || {}) }, pred: {} };
    const W = prev.coords.right - prev.coords.left, H = prev.coords.top - prev.coords.bottom;
    let dc = 0, dr = 1; // 배치표가 없으면 '바로 아래 원도'로 가정
    const cell = (x) => S.layout && S.layout.cells.find((c) => c.no === App.sheetNumber(x));
    const a = cell(prev), b = cell(s);
    if (a && b) { dc = b.col - a.col; dr = b.row - a.row; }
    const c = { left: prev.coords.left + dc * W, right: prev.coords.right + dc * W, top: prev.coords.top - dr * H, bottom: prev.coords.bottom - dr * H };
    return { c, pred: { left: 1, right: 1, top: 1, bottom: 1 }, how: a && b ? '배치표 기준' : '바로 아래로 가정' };
  }

  /* ---------- 그리기 ---------- */
  const paneCanvas = (q) => $('rv-pane-' + q);
  function viewSize(q) { return Math.max(sheet.w, sheet.h) * 0.045 / zooms[q]; } // 칸에 보이는 범위(원본 px)
  // 칸 q를 화면 점 (sx, sy)을 중심으로 f배 확대 (그 점 아래 지도가 제자리에 있도록)
  function zoomPane(q, f, sx, sy) {
    const cv = paneCanvas(q), m = cv._map;
    const nz = App.clamp(zooms[q] * f, 0.25, 8);
    if (m && sx != null) {
      const wx = (sx - m.ox) / m.k, wy = (sy - m.oy) / m.k; // 커서 아래 원본 좌표
      const r = cv.getBoundingClientRect(), k2 = m.k * (nz / zooms[q]);
      views[q] = [wx - (sx - r.width / 2) / k2, wy - (sy - r.height / 2) / k2];
    }
    zooms[q] = nz;
    drawPane(q);
  }
  function resetPane(q) { zooms[q] = 1; views[q] = pts[q].slice(); drawPane(q); }

  function drawPane(q) {
    const cv = paneCanvas(q), wrap = cv.parentElement.getBoundingClientRect();
    const d = window.devicePixelRatio || 1;
    cv.width = Math.round(wrap.width * d); cv.height = Math.round(wrap.height * d);
    cv.style.width = wrap.width + 'px'; cv.style.height = wrap.height + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = '#2f3533'; ctx.fillRect(0, 0, wrap.width, wrap.height);
    const V = viewSize(q), k = Math.min(wrap.width, wrap.height) / V;
    const [vx, vy] = views[q];
    const ox = wrap.width / 2 - vx * k, oy = wrap.height / 2 - vy * k;
    const img = sheet._full || sheet.preview, ik = img === sheet.preview ? sheet.preview.width / sheet.w : 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.save();
    ctx.setTransform(d * k / ik, 0, 0, d * k / ik, d * ox, d * oy);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
    // 도곽 사각형 (네 변)
    ctx.strokeStyle = 'rgba(25,179,166,0.85)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
    ctx.beginPath();
    pts.forEach(([x, y], i) => { const a = x * k + ox, b = y * k + oy; i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
    ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    // 이 칸의 모서리 표시
    const [px, py] = pts[q], a = px * k + ox, b = py * k + oy;
    const col = { snap: '#19b3a6', pred: '#f3a12a', user: '#3d7bfd' }[state[q]];
    ctx.strokeStyle = col; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(a - 22, b); ctx.lineTo(a - 6, b); ctx.moveTo(a + 6, b); ctx.lineTo(a + 22, b);
    ctx.moveTo(a, b - 22); ctx.lineTo(a, b - 6); ctx.moveTo(a, b + 6); ctx.lineTo(a, b + 22); ctx.stroke();
    ctx.beginPath(); ctx.arc(a, b, 5, 0, Math.PI * 2); ctx.stroke();
    cv._map = { k, ox, oy };
    const tag = $('rv-tag-' + q);
    tag.textContent = `${q + 1} ${NAMES[q]} · ${{ snap: '도곽선에 맞춤', pred: '확인 필요 (선을 못 찾음)', user: '직접 지정' }[state[q]]}${zooms[q] !== 1 ? ` · ×${App.round(zooms[q], 1)}` : ''}`;
    tag.className = 'rv-tag rv-' + state[q];
    cv.parentElement.classList.toggle('is-active', q === active);
  }

  function drawOverview() {
    const cv = $('rv-overview'), wrap = cv.parentElement.getBoundingClientRect();
    const d = window.devicePixelRatio || 1;
    cv.width = Math.round(wrap.width * d); cv.height = Math.round(wrap.height * d);
    cv.style.width = wrap.width + 'px'; cv.style.height = wrap.height + 'px';
    const ctx = cv.getContext('2d');
    const k = Math.min(wrap.width / sheet.w, wrap.height / sheet.h);
    const ox = (wrap.width - sheet.w * k) / 2, oy = (wrap.height - sheet.h * k) / 2;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = '#2f3533'; ctx.fillRect(0, 0, wrap.width, wrap.height);
    ctx.drawImage(sheet.preview, ox, oy, sheet.w * k, sheet.h * k);
    ctx.strokeStyle = '#19b3a6'; ctx.lineWidth = 2;
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(ox + x * k, oy + y * k) : ctx.moveTo(ox + x * k, oy + y * k))); ctx.closePath(); ctx.stroke();
    pts.forEach(([x, y], q) => {
      ctx.fillStyle = q === active ? '#3d7bfd' : '#fff';
      ctx.beginPath(); ctx.arc(ox + x * k, oy + y * k, 4, 0, Math.PI * 2); ctx.fill();
    });
  }

  function render() {
    if (!sheet || busy || pts.length !== 4 || views.length !== 4) return; // 원도를 여는 중에는 그리지 않음
    for (const q of [0, 1, 2, 3]) drawPane(q);
    drawOverview();
    const done = list.filter((s) => s.frame && s.frame.reviewed).length;
    $('rv-title').textContent = `${App.newName(sheet)}${sheet.sheetNo ? ' · 도면 ' + sheet.sheetNo : ''}`;
    $('rv-progress').textContent = `${idx + 1} / ${list.length}장 · 확인 완료 ${done}장`;
    $('rv-bar').style.width = `${(done / list.length) * 100}%`;
    const m = App.frameMetrics(pts);
    const need = state.filter((x) => x === 'pred').length;
    $('rv-info').innerHTML = (need ? `<b class="warn">주황색 ${need}칸은 도곽선을 못 찾았습니다. 그 칸에서 꼭짓점을 클릭하세요.</b> ` : '네 모서리가 모두 도곽선에 맞춰졌습니다. 맞으면 <b>Enter</b>. ')
      + `<span class="muted">도곽 ${Math.round(m.w)}×${Math.round(m.h)}px · 기울기 ${App.round(m.angle, 2)}°</span>`;
    $('rv-prev').disabled = idx === 0;
    $('rv-next').textContent = idx === list.length - 1 ? '확인 · 마치기 (Enter)' : '확인 · 다음 (Enter)';
  }

  function renderCoords() {
    for (const k of KEYS) {
      const el = $('rv-c-' + k);
      el.value = coordState.c[k] != null ? coordState.c[k] : '';
      el.classList.toggle('is-pred', !!coordState.pred[k]);
    }
    $('rv-c-how').textContent = coordState.how ? `노란 칸은 앞 원도에서 미리 채운 값입니다 (${coordState.how}). 숫자가 맞는지 확인하세요.` : '모서리 옆에 적힌 숫자를 넣으세요. 비워 두어도 됩니다.';
  }
  let coordState = { c: {}, pred: {} };

  /* ---------- 원도 열기·넘기기 ---------- */
  async function load(i) {
    if (busy) return;
    busy = true;
    const prevSheet = sheet;
    idx = App.clamp(i, 0, list.length - 1);
    sheet = list[idx];
    release(prevSheet);
    $('rv-loading').hidden = false;
    S.selectedId = sheet.id;
    try {
      await ensureFull(sheet);
      const p = await predict(sheet);
      pts = p.pts; state = p.state;
      views = pts.map((c) => c.slice());
      active = Math.max(0, state.indexOf('pred'));
      coordState = predictCoords(sheet);
      renderCoords();
    } finally {
      $('rv-loading').hidden = true;
      busy = false;
    }
    render();
    // 다음 원도를 미리 해독
    if (list[idx + 1]) ensureFull(list[idx + 1]);
  }

  function readCoords() {
    const c = {};
    for (const k of KEYS) {
      const v = parseFloat(String($('rv-c-' + k).value).replace(/[^\d.+-]/g, ''));
      c[k] = Number.isFinite(v) ? v : null;
    }
    return c;
  }

  function commit() {
    App.checkpoint();
    App.applyFrame(sheet, pts, true);
    sheet.frame.reviewed = true;
    sheet.frame.auto = null;
    const c = readCoords();
    sheet.coords = KEYS.some((k) => c[k] != null) ? c : sheet.coords || null;
    App.logOp('frameReview');
  }

  async function next() {
    if (busy) return;
    commit();
    if (idx < list.length - 1) return load(idx + 1);
    finish();
  }

  function finish() {
    $('review-dialog').close();
    // 모든 원도에 좌표가 있으면 좌표대로, 아니면 배치도대로 배열
    const all = App.mapSheets().every(App.hasCoords);
    if (!(all && App.arrangeByCoords()) && S.layout) App.arrangeByLayout();
    App.emit('change');
    App.fitView();
    const done = App.mapSheets().filter((s) => s.frame && s.frame.reviewed).length;
    App.status(`도곽 검수를 마쳤습니다 (${done} / ${App.mapSheets().length}장 확인). ${all ? '도곽 좌표대로 배열했습니다.' : ''}`);
    App.toast('도곽 검수 완료. [작업 저장]을 눌러 저장하세요.');
  }

  /* ---------- 조작 ---------- */
  async function setCorner(q, x, y, exact) {
    x = App.clamp(x, 0, sheet.w - 1); y = App.clamp(y, 0, sheet.h - 1);
    if (!exact && $('rv-snap').checked) {
      // 확대 화면에서 누른 곳 근처(보이는 범위의 15%)에서만 도곽선을 찾음
      const r = await App.snapCorner(sheet, x, y, q, { r: Math.max(6, Math.round(viewSize(q) * 0.15)) });
      if (r.snapped) { x = r.x; y = r.y; }
    }
    pts[q] = [x, y]; state[q] = 'user'; active = q;
    render();
  }

  function onKey(e) {
    if (!$('review-dialog').open) return;
    const typing = e.target.tagName === 'INPUT' && e.target.type !== 'checkbox';
    // 안내 창이 떠 있으면 Enter는 안내 닫기 (읽지 않고 넘어가지 않도록)
    if (!$('rv-guide').hidden) { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); hideGuide(); } return; }
    if (e.key === 'Enter') { e.preventDefault(); return next(); }
    if (typing) return;
    if (e.key === 'Backspace') { e.preventDefault(); commit(); return load(idx - 1); }
    if (/^[1-4]$/.test(e.key)) { active = +e.key - 1; return render(); }
    if (e.key === 'Tab') { e.preventDefault(); active = (active + (e.shiftKey ? 3 : 1)) % 4; return render(); }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key]) {
      e.preventDefault();
      const s = e.shiftKey ? 10 : 1;
      pts[active] = [pts[active][0] + arrows[e.key][0] * s, pts[active][1] + arrows[e.key][1] * s];
      state[active] = 'user';
      return render();
    }
    if (e.key === '+' || e.key === '=') return zoomPane(active, 1.4);
    if (e.key === '-') return zoomPane(active, 1 / 1.4);
    if (e.key === '0') return resetPane(active);
    if (e.key === '?') return showGuide();
  }

  /* ---------- 안내 ---------- */
  function showGuide() { $('rv-guide').hidden = false; }
  function hideGuide() {
    $('rv-guide').hidden = true;
    if ($('rv-guide-never').checked) { try { localStorage.setItem('jijeok-connect:review-guide', '1'); } catch (e) { /* 무시 */ } }
  }

  App.openReview = async (startSheet) => {
    list = App.mapSheets();
    if (!list.length) return App.toast('먼저 원도를 불러오세요.');
    let start = startSheet ? list.indexOf(startSheet) : list.findIndex((s) => !(s.frame && s.frame.reviewed));
    if (start < 0) start = 0;
    zooms = [1, 1, 1, 1];
    $('review-dialog').showModal();
    let seen = false;
    try { seen = localStorage.getItem('jijeok-connect:review-guide') === '1'; } catch (e) { /* 무시 */ }
    $('rv-guide').hidden = seen;
    await load(start);
  };

  App.initReview = () => {
    for (const q of [0, 1, 2, 3]) {
      const cv = paneCanvas(q);
      // 끌기: 그 칸만 이동 · 끌지 않고 클릭: 꼭짓점 지정 · 휠: 그 칸만 커서 중심으로 확대·축소
      let drag = null;
      cv.addEventListener('pointerdown', (e) => {
        cv.setPointerCapture(e.pointerId);
        drag = { x: e.clientX, y: e.clientY, view: views[q].slice(), moved: false, btn: e.button };
      });
      cv.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 5) return;
        drag.moved = true;
        cv.style.cursor = 'grabbing';
        const k = cv._map ? cv._map.k : 1;
        views[q] = [drag.view[0] - dx / k, drag.view[1] - dy / k];
        drawPane(q);
      });
      cv.addEventListener('pointerup', (e) => {
        const d = drag; drag = null;
        cv.style.cursor = '';
        if (!d || d.moved || d.btn !== 0) return;
        const m = cv._map; if (!m) return;
        const r = cv.getBoundingClientRect();
        setCorner(q, (e.clientX - r.left - m.ox) / m.k, (e.clientY - r.top - m.oy) / m.k, e.altKey);
      });
      cv.addEventListener('contextmenu', (e) => e.preventDefault());
      cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        const r = cv.getBoundingClientRect();
        zoomPane(q, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
      }, { passive: false });
      cv.addEventListener('dblclick', () => resetPane(q));
      const tools = cv.parentElement.querySelector('.rv-tools');
      tools.addEventListener('click', (e) => {
        const b = e.target.closest('[data-z]'); if (!b) return;
        e.stopPropagation();
        if (b.dataset.z === 'in') zoomPane(q, 1.4);
        else if (b.dataset.z === 'out') zoomPane(q, 1 / 1.4);
        else resetPane(q);
      });
    }
    // 칸 배치 순서대로 DOM에 넣었으므로 여기서는 이벤트만
    window.addEventListener('keydown', onKey);
    new ResizeObserver(() => $('review-dialog').open && sheet && render()).observe($('rv-grid'));
    $('rv-next').addEventListener('click', next);
    $('rv-prev').addEventListener('click', () => { commit(); load(idx - 1); });
    $('rv-skip').addEventListener('click', () => load(idx + 1));
    $('rv-close').addEventListener('click', () => { $('review-dialog').close(); });
    $('rv-reset').addEventListener('click', async () => {
      // 저장된 도곽을 무시하고 앞 원도 기준으로 다시 미리 찍기
      const f = sheet.frame; sheet.frame = null;
      const p = await predict(sheet);
      sheet.frame = f;
      pts = p.pts; state = p.state; views = pts.map((c) => c.slice()); render();
    });
    $('rv-recenter').addEventListener('click', () => { views = pts.map((c) => c.slice()); zooms = [1, 1, 1, 1]; render(); });
    $('rv-help').addEventListener('click', showGuide);
    $('rv-guide-ok').addEventListener('click', hideGuide);
    $('review-dialog').addEventListener('close', () => {
      if (sheet) { const s = sheet; sheet = null; release(s); }
      for (const s of list) release(s);
      App.emit('change');
    });
    $('btn-review').addEventListener('click', () => App.openReview());
  };
  App._review = { get pts() { return pts; }, get state() { return state; }, next, load, setCorner, get idx() { return idx; } }; // 시험용
})(window.App);
