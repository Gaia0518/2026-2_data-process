/* 도곽 좌표로 배열
 *
 * 지적원도 도곽 모서리의 숫자(+750, +875, +700, +600 …)는 그 도곽선의 좌표값이다.
 *   - 좌·우 변(세로 숫자): 가로 좌표, 오른쪽으로 갈수록 커짐
 *   - 위·아래 변(가로 숫자): 세로 좌표, 위로 갈수록 커짐
 * 예) 동운정 1호: 왼 750 · 오른 875 · 위 800 · 아래 700 / 2호: 750 · 875 · 700 · 600 → 2호는 1호 바로 아래
 * 원도마다 이 네 값을 넣으면 배치도 없이도 정확한 자리에 놓을 수 있다. (도곽 펴기와 함께 쓰는 것을 전제)
 */
(function (App) {
  'use strict';
  const S = App.state;
  const $ = (id) => document.getElementById(id);

  const num = (v) => {
    if (v === '' || v == null) return null;
    const n = parseFloat(String(v).replace(/[^\d.+-]/g, ''));
    return Number.isFinite(n) ? n : null;
  };

  // 좌표가 다 갖춰졌는지
  App.hasCoords = (s) => !!(s.coords && ['left', 'right', 'top', 'bottom'].every((k) => s.coords[k] != null));

  // 좌표 1단위가 몇 px인지: 도곽 크기(px) ÷ 좌표 폭 (여러 원도의 가운데 값)
  // 가로·세로를 따로 구함 — 동운정 원본: 도곽 px 비율 1.267 vs 좌표 비율 1.25 (종이 수축·스캔 차이) → 하나로 쓰면 원도 사이에 틈이 생김
  function pxPerUnit(list, axis) {
    const v = [];
    for (const s of list) {
      if (!s.frame) continue;
      const m = App.frameMetrics(s.frame.corners);
      const sc = s.transform.scale;
      const dx = Math.abs(s.coords.right - s.coords.left), dy = Math.abs(s.coords.top - s.coords.bottom);
      if (axis !== 'y' && dx > 0) v.push((m.w * sc) / dx);
      if (axis !== 'x' && dy > 0) v.push((m.h * sc) / dy);
    }
    if (!v.length) return null;
    v.sort((a, b) => a - b);
    return v[v.length >> 1];
  }

  // 좌표대로 배열: 도곽 중심을 (좌표 − 가장 왼쪽·위 좌표) × px/단위 자리에 놓음
  App.arrangeByCoords = () => {
    const list = App.mapSheets().filter(App.hasCoords);
    if (!list.length) return false;
    const kx = pxPerUnit(list, 'x'), ky = pxPerUnit(list, 'y');
    const k = kx && ky;
    if (!k) { App.toast('좌표로 배열하려면 도곽을 먼저 지정해야 합니다.'); return false; }
    const minX = Math.min(...list.map((s) => Math.min(s.coords.left, s.coords.right)));
    const maxY = Math.max(...list.map((s) => Math.max(s.coords.top, s.coords.bottom)));
    for (const s of list) {
      const cx = ((s.coords.left + s.coords.right) / 2 - minX) * kx;
      const cy = (maxY - (s.coords.top + s.coords.bottom) / 2) * ky;
      if (!s.frame) s.transform.rotation = 0;
      App.placeAt(s, cx, cy);
    }
    // 좌표가 없는 원도는 아래쪽에 한 줄로
    const rest = App.mapSheets().filter((s) => !App.hasCoords(s));
    if (rest.length) {
      const b = App.bounds(list);
      const { w, h } = App.layoutCellSize();
      rest.forEach((s, i) => App.placeAt(s, b.minX + w / 2 + i * w * 1.05, b.maxY + h * 0.4 + h / 2));
    }
    S.arrangeMode = 'coords';
    return true;
  };

  // 오른쪽 패널: 선택한 원도의 좌표 입력
  App.renderCoordPanel = (s) => {
    const box = $('coord-box');
    if (!box) return;
    for (const k of ['left', 'right', 'top', 'bottom']) {
      const el = $('c-' + k);
      if (document.activeElement !== el) el.value = s.coords && s.coords[k] != null ? s.coords[k] : '';
    }
    const n = App.mapSheets().filter(App.hasCoords).length;
    $('coord-state').textContent = `${n} / ${App.mapSheets().length}장 입력됨`;
  };

  App.initCoords = () => {
    for (const k of ['left', 'right', 'top', 'bottom']) {
      $('c-' + k).addEventListener('change', (e) => App.editSelected('coords', (s) => {
        s.coords = { ...(s.coords || {}), [k]: num(e.target.value) };
        // 한 장에 네 값을 다 넣었으면, 다른 원도는 같은 폭·높이로 나머지 두 값을 채워 줌 (왼쪽·위만 넣어도 되도록)
        autofill(s);
      }));
    }
    $('btn-coords-arrange').addEventListener('click', () => {
      App.checkpoint();
      if (App.arrangeByCoords()) { App.logOp('arrange'); App.emit('change'); App.fitView(); App.status('도곽 좌표대로 배열했습니다.'); }
      else App.toast('좌표를 입력한 원도가 없습니다. 오른쪽 패널의 [도곽 좌표]에 모서리 숫자를 넣으세요.');
    });
  };

  function autofill(s) {
    const c = s.coords || {};
    const full = App.mapSheets().find((x) => x !== s && App.hasCoords(x));
    const W = full ? full.coords.right - full.coords.left : null, H = full ? full.coords.top - full.coords.bottom : null;
    if (W != null) {
      if (c.left != null && c.right == null) c.right = c.left + W;
      if (c.right != null && c.left == null) c.left = c.right - W;
    }
    if (H != null) {
      if (c.top != null && c.bottom == null) c.bottom = c.top - H;
      if (c.bottom != null && c.top == null) c.top = c.bottom + H;
    }
    s.coords = c;
  }
})(window.App);
