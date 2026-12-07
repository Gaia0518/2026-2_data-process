/* 기준점 정렬: 두 원도에서 같은 지점을 찍어 한쪽을 이동·회전·크기 맞춤
 *
 * - 왼쪽 칸: 고정할 원도, 오른쪽 칸: 맞출(움직일) 원도. 둘 다 연결 화면 좌표(월드 px)로 그림
 * - 찍은 점은 각 원도 '안의 위치'(도면 중심 기준, 배율·회전 전)로 저장 → 원도가 움직여도 같은 지점을 가리킴
 * - 2쌍부터 닮음 변환(이동 + 회전 + 크기)을 최소제곱으로 계산. 원도를 휘게 하지는 않음
 *     월드 = t + a · 안쪽점  (a = 배율·e^{i·회전}, 복소수로 계산)
 * - 쌍마다 남은 오차(px)를 보여 주고, [적용]하면 맞출 원도의 위치·회전·배율이 바뀜 (Ctrl+Z로 되돌리기)
 */
(function (App) {
  'use strict';
  const S = App.state;
  const $ = (id) => document.getElementById(id);

  let fixed = null, moving = null;
  let pairs = []; // [{ f: [x,y] | null, m: [x,y] | null }] — 안쪽 좌표
  const views = { f: null, m: null }; // { x, y, zoom } 월드 중심·배율
  let fit = null;

  /* ---------- 좌표 변환 ---------- */
  const toWorld = (s, [lx, ly], t = s.transform) => {
    const r = (t.rotation * Math.PI) / 180, c = Math.cos(r) * t.scale, n = Math.sin(r) * t.scale;
    return [t.x + lx * c - ly * n, t.y + lx * n + ly * c];
  };
  const toLocal = (s, [wx, wy]) => {
    const t = s.transform, r = (-t.rotation * Math.PI) / 180, dx = wx - t.x, dy = wy - t.y;
    return [(dx * Math.cos(r) - dy * Math.sin(r)) / t.scale, (dx * Math.sin(r) + dy * Math.cos(r)) / t.scale];
  };

  // 최소제곱 닮음 변환: 월드(고정) ≈ b + a·안쪽(맞출)
  function solve() {
    const P = pairs.filter((p) => p.f && p.m).map((p) => ({ z: p.m, w: toWorld(fixed, p.f) }));
    if (P.length < 2) return null;
    const n = P.length;
    const zx = P.reduce((s, p) => s + p.z[0], 0) / n, zy = P.reduce((s, p) => s + p.z[1], 0) / n;
    const wx = P.reduce((s, p) => s + p.w[0], 0) / n, wy = P.reduce((s, p) => s + p.w[1], 0) / n;
    let re = 0, im = 0, den = 0;
    for (const p of P) {
      const ax = p.z[0] - zx, ay = p.z[1] - zy, bx = p.w[0] - wx, by = p.w[1] - wy;
      re += bx * ax + by * ay; im += by * ax - bx * ay; den += ax * ax + ay * ay;
    }
    if (den < 1e-6) return null;
    const ar = re / den, ai = im / den;
    const t = { x: wx - (ar * zx - ai * zy), y: wy - (ar * zy + ai * zx), scale: Math.hypot(ar, ai), rotation: (Math.atan2(ai, ar) * 180) / Math.PI };
    const res = pairs.map((p) => {
      if (!p.f || !p.m) return null;
      const a = toWorld(moving, p.m, t), b = toWorld(fixed, p.f);
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    });
    const before = pairs.map((p) => {
      if (!p.f || !p.m) return null;
      const a = toWorld(moving, p.m), b = toWorld(fixed, p.f);
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    });
    return { t, res, before };
  }

  /* ---------- 그리기 ---------- */
  const cv = (k) => $('al-' + k);
  function drawWith(ctx, s, t, opacity, blend) {
    const keepT = s.transform, keepD = s.display;
    s.transform = t || keepT;
    s.display = { ...keepD, opacity, blend, visible: true };
    try { App.drawSheet(ctx, s, s.preview, s.preview.width / s.w); } finally { s.transform = keepT; s.display = keepD; }
  }

  function draw(k) {
    const c = cv(k), wrap = c.parentElement.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    c.width = Math.round(wrap.width * d); c.height = Math.round(wrap.height * d);
    c.style.width = wrap.width + 'px'; c.style.height = wrap.height + 'px';
    const ctx = c.getContext('2d'), v = views[k];
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = '#2f3533'; ctx.fillRect(0, 0, wrap.width, wrap.height);
    const ox = wrap.width / 2 - v.x * v.zoom, oy = wrap.height / 2 - v.y * v.zoom;
    c._map = { ox, oy, zoom: v.zoom };
    ctx.setTransform(d * v.zoom, 0, 0, d * v.zoom, d * ox, d * oy);
    ctx.imageSmoothingQuality = 'high';
    if (k === 'f') {
      drawWith(ctx, fixed, null, 1, 'normal');
      // 겹쳐 보기: 맞춘 결과(또는 지금 위치)의 맞출 원도를 반투명으로
      if ($('al-overlay').checked) drawWith(ctx, moving, fit ? fit.t : null, 0.55, 'darken');
    } else {
      drawWith(ctx, moving, null, 1, 'normal');
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const sheet = k === 'f' ? fixed : moving;
    const want = nextSide();
    pairs.forEach((p, i) => {
      const lp = p[k];
      if (!lp) return;
      const [wx, wy] = toWorld(sheet, lp), x = wx * v.zoom + ox, y = wy * v.zoom + oy;
      const err = fit && fit.res[i];
      const col = err == null ? '#f3a12a' : err > 5 ? '#e5484d' : '#19b3a6';
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = col; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.moveTo(x - 13, y); ctx.lineTo(x + 13, y); ctx.moveTo(x, y - 13); ctx.lineTo(x, y + 13); ctx.stroke();
      ctx.font = '700 13px system-ui, sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = '#fff';
      ctx.strokeText(String(i + 1), x + 9, y - 9); ctx.fillStyle = col; ctx.fillText(String(i + 1), x + 9, y - 9);
    });
    c.parentElement.classList.toggle('is-want', want === k);
  }

  function nextSide() {
    const last = pairs[pairs.length - 1];
    if (last && last.f && !last.m) return 'm';
    if (last && last.m && !last.f) return 'f';
    return 'f';
  }

  function render() {
    fit = solve();
    draw('f'); draw('m');
    const want = nextSide(), n = pairs.filter((p) => p.f && p.m).length;
    $('al-hint').innerHTML = want === 'f'
      ? `<b>${n + 1}번 점</b>: 왼쪽(고정)에서 도로 모서리·필지선이 꺾인 곳 같은 <b>뚜렷한 지점</b>을 클릭하세요.`
      : `<b>${pairs.length}번 점</b>: 오른쪽(맞출 원도)에서 <b>같은 지점</b>을 클릭하세요.`;
    const rows = pairs.map((p, i) => {
      const e = fit && fit.res[i], b = fit && fit.before[i];
      const st = !p.f || !p.m ? '<span class="muted">짝 없음</span>'
        : e == null ? `<span class="muted">지금 ${(() => { const q = toWorld(moving, p.m), r = toWorld(fixed, p.f); return Math.round(Math.hypot(q[0] - r[0], q[1] - r[1])); })()}px 어긋남</span>`
        : `${Math.round(b)}px → <b class="${e > 5 ? 'warn' : ''}">${e.toFixed(1)}px</b>`;
      return `<li><b>${i + 1}</b> ${st} <button class="icon-btn" data-del="${i}" title="이 쌍 지우기">×</button></li>`;
    });
    $('al-pairs').innerHTML = rows.join('') || '<li class="muted">아직 점이 없습니다.</li>';
    if (fit) {
      const t = fit.t, o = moving.transform;
      const mean = fit.res.filter((x) => x != null).reduce((a, b) => a + b, 0) / n;
      $('al-result').innerHTML = `이동 ${Math.round(Math.hypot(t.x - o.x, t.y - o.y))}px · 회전 ${App.round(t.rotation - o.rotation, 3)}° · 배율 ${App.round((t.scale / o.scale) * 100, 2)}%<br>평균 남은 오차 <b>${mean.toFixed(1)}px</b>${n === 2 ? ' <span class="muted">(점 2쌍은 항상 0에 가까움 — 3쌍 이상이면 잘못 찍은 점을 찾을 수 있음)</span>' : ''}`;
    } else $('al-result').textContent = '점 2쌍부터 결과가 계산됩니다. 두 점은 서로 멀리 떨어질수록 정확합니다.';
    $('al-apply').disabled = !fit;
    $('al-title').textContent = `${App.newName(moving)} → ${App.newName(fixed)}에 맞추기`;
  }

  /* ---------- 열기 ---------- */
  function nearestTo(s) {
    const c = App.frameAnchor ? App.frameAnchor(s) : [s.transform.x, s.transform.y];
    // 가로·세로를 도곽 크기로 나눈 거리 (가로로 긴 도곽에서 위아래 이웃만 고르지 않도록)
    const { w, h } = App.cropSize(s), W = w * s.transform.scale, H = h * s.transform.scale;
    let best = null;
    for (const o of App.mapSheets()) {
      if (o === s || !o.display.visible) continue;
      const q = App.frameAnchor ? App.frameAnchor(o) : [o.transform.x, o.transform.y];
      const dd = Math.hypot((q[0] - c[0]) / W, (q[1] - c[1]) / H);
      if (!best || dd < best.d) best = { o, d: dd };
    }
    return best && best.o;
  }

  function resetViews() {
    const a = App.frameAnchor(fixed), b = App.frameAnchor(moving);
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const { w } = App.cropSize(moving);
    const wrap = cv('f').parentElement.getBoundingClientRect();
    const zoom = wrap.width / (w * moving.transform.scale * 0.45);
    views.f = { x: mid[0], y: mid[1], zoom };
    views.m = { x: mid[0], y: mid[1], zoom };
  }

  function fillFixedSelect() {
    $('al-fixed').innerHTML = App.mapSheets().filter((s) => s !== moving)
      .map((s) => `<option value="${s.id}"${s === fixed ? ' selected' : ''}>${App.escapeHTML(App.newName(s))}${s.sheetNo ? ' · ' + App.escapeHTML(String(s.sheetNo)) : ''}</option>`).join('');
  }

  App.openAlign = (s) => {
    moving = s || App.selected();
    if (!moving || App.mapSheets().length < 2) return App.toast('연결 화면에서 맞출 원도를 먼저 선택하세요 (원도가 2장 이상 필요).');
    const saved = moving.align && App.mapSheets().find((o) => o.originalName === moving.align.ref);
    fixed = saved || nearestTo(moving);
    pairs = saved ? moving.align.pairs.map((p) => ({ f: p.f.slice(), m: toLocal(moving, toWorld(moving, p.m)) })) : [];
    fillFixedSelect();
    $('align-dialog').showModal();
    $('al-apply').focus();
    requestAnimationFrame(() => { resetViews(); render(); });
  };

  function apply() {
    if (!fit) return;
    App.checkpoint();
    Object.assign(moving.transform, {
      x: App.round(fit.t.x, 2), y: App.round(fit.t.y, 2),
      rotation: App.round(fit.t.rotation, 3), scale: App.round(fit.t.scale, 5),
    });
    moving.align = { ref: fixed.originalName, pairs: pairs.filter((p) => p.f && p.m).map((p) => ({ f: p.f.map((v) => App.round(v, 1)), m: p.m.map((v) => App.round(v, 1)) })) };
    App.logOp('align');
    App.autosave();
    const n = moving.align.pairs.length, mean = fit.res.filter((x) => x != null).reduce((a, b) => a + b, 0) / n;
    $('align-dialog').close();
    App.emit('change');
    App.status(`${App.newName(moving)}을(를) ${App.newName(fixed)}에 기준점 ${n}쌍으로 맞췄습니다 (평균 남은 오차 ${mean.toFixed(1)}px). 되돌리려면 Ctrl+Z.`);
  }

  /* ---------- 조작 ---------- */
  function hit(k, sx, sy) {
    const m = cv(k)._map, sheet = k === 'f' ? fixed : moving;
    for (let i = pairs.length - 1; i >= 0; i--) {
      const lp = pairs[i][k]; if (!lp) continue;
      const [wx, wy] = toWorld(sheet, lp);
      if (Math.hypot(wx * m.zoom + m.ox - sx, wy * m.zoom + m.oy - sy) < 11) return i;
    }
    return -1;
  }

  function bindPane(k) {
    const c = cv(k);
    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      const r = c.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
      drag = { sx, sy, x: e.clientX, y: e.clientY, view: { ...views[k] }, point: e.button === 0 ? hit(k, sx, sy) : -1, moved: false, btn: e.button };
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      if (drag.point >= 0) {
        // 점 끌어 옮기기
        const r = c.getBoundingClientRect(), m = c._map;
        const w = [(e.clientX - r.left - m.ox) / m.zoom, (e.clientY - r.top - m.oy) / m.zoom];
        pairs[drag.point][k] = toLocal(k === 'f' ? fixed : moving, w);
        render();
      } else {
        views[k] = { ...drag.view, x: drag.view.x - dx / drag.view.zoom, y: drag.view.y - dy / drag.view.zoom };
        c.style.cursor = 'grabbing';
        draw(k);
      }
    });
    c.addEventListener('pointerup', (e) => {
      const d = drag; drag = null; c.style.cursor = '';
      if (!d || d.moved || d.btn !== 0) return;
      if (d.point >= 0) return; // 점 위 클릭은 무시
      const m = c._map, w = [(d.sx - m.ox) / m.zoom, (d.sy - m.oy) / m.zoom];
      const local = toLocal(k === 'f' ? fixed : moving, w);
      const want = nextSide();
      if (want !== k) return App.toast(want === 'f' ? '먼저 왼쪽(고정 원도)에서 점을 찍으세요.' : '오른쪽(맞출 원도)에서 같은 지점을 찍으세요.');
      if (k === 'f') pairs.push({ f: local, m: null });
      else pairs[pairs.length - 1].m = local;
      render();
    });
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect(), i = hit(k, e.clientX - r.left, e.clientY - r.top);
      if (i >= 0) { pairs.splice(i, 1); render(); }
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect(), m = c._map, sx = e.clientX - r.left, sy = e.clientY - r.top;
      const wx = (sx - m.ox) / m.zoom, wy = (sy - m.oy) / m.zoom;
      const z = App.clamp(views[k].zoom * Math.exp(-e.deltaY * 0.0015), 0.005, 20);
      views[k] = { zoom: z, x: wx - (sx - r.width / 2) / z, y: wy - (sy - r.height / 2) / z };
      draw(k);
    }, { passive: false });
  }

  App.initAlign = () => {
    bindPane('f'); bindPane('m');
    new ResizeObserver(() => $('align-dialog').open && fixed && render()).observe($('al-grid'));
    $('al-fixed').addEventListener('change', () => {
      fixed = App.byId(+$('al-fixed').value);
      pairs = [];
      resetViews(); render();
    });
    $('al-overlay').addEventListener('change', () => draw('f'));
    $('al-pairs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-del]'); if (!b) return;
      pairs.splice(+b.dataset.del, 1); render();
    });
    $('al-clear').addEventListener('click', () => { pairs = []; render(); });
    $('al-same-view').addEventListener('click', () => { views.m = { ...views.f }; draw('m'); });
    $('al-reset-view').addEventListener('click', () => { resetViews(); render(); });
    $('al-apply').addEventListener('click', apply);
    $('al-cancel').addEventListener('click', () => $('align-dialog').close());
    $('align-dialog').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && fit) { e.preventDefault(); return apply(); }
      if (e.target.tagName === 'SELECT') return;
      if (e.key === 'Backspace' && pairs.length) {
        e.preventDefault();
        const last = pairs[pairs.length - 1];
        if (last.m) last.m = null; else pairs.pop();
        render();
      }
    });
    $('btn-align').addEventListener('click', () => App.openAlign(App.selected()));
    $('btn-align-panel').addEventListener('click', () => App.openAlign(App.selected()));
  };
  App._align = { get pairs() { return pairs; }, set pairs(v) { pairs = v; render(); }, toLocal, toWorld, get fit() { return fit; }, get fixed() { return fixed; }, get moving() { return moving; }, apply }; // 시험용
})(window.App);
