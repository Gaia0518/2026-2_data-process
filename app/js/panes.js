/* 왼쪽·오른쪽 창: 손잡이를 끌어 폭 조절, ◀▶ 버튼·더블클릭으로 접기/펴기, \ 키로 양쪽 한꺼번에
 * 폭과 접힘 상태는 이 브라우저에 기억해 둔다 (localStorage)
 */
(function (App) {
  'use strict';
  const KEY = 'jijeok-connect:panes';
  const MIN = 180, MAX = 640;
  const DEF = { left: 300, right: 290, leftHidden: false, rightHidden: false };
  let st = { ...DEF };
  let ws;

  function load() { try { st = { ...DEF, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) { st = { ...DEF }; } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* 저장 불가 시 무시 */ } }

  function apply() {
    ws.style.setProperty('--pane-left', st.leftHidden ? '0px' : `${st.left}px`);
    ws.style.setProperty('--pane-right', st.rightHidden ? '0px' : `${st.right}px`);
    ws.classList.toggle('left-hidden', st.leftHidden);
    ws.classList.toggle('right-hidden', st.rightHidden);
    for (const side of ['left', 'right']) {
      const hidden = st[side + 'Hidden'];
      const b = document.querySelector(`.splitter-${side} .splitter-btn`);
      // 왼쪽 손잡이: 펴져 있으면 ◀(접기), 접혀 있으면 ▶(펴기). 오른쪽은 반대
      b.dataset.dir = (side === 'left') !== hidden ? 'left' : 'right'; // 꺾쇠 방향 (CSS)
      b.title = `${side === 'left' ? '왼쪽(원본 도면)' : '오른쪽(선택 도면 조정)'} 창 ${hidden ? '펴기' : '접기'} · 손잡이를 끌면 폭 조절 · \\ 키로 양쪽 한꺼번에`;
      b.setAttribute('aria-expanded', String(!hidden));
      b.setAttribute('aria-label', b.title);
    }
  }

  App.togglePane = (side, hide) => {
    const k = side + 'Hidden';
    st[k] = hide ?? !st[k];
    apply(); save();
  };
  // 양쪽 모두: 하나라도 펴져 있으면 둘 다 접고, 둘 다 접혀 있으면 둘 다 폄
  App.toggleBothPanes = () => {
    const hide = !(st.leftHidden && st.rightHidden);
    st.leftHidden = hide; st.rightHidden = hide;
    apply(); save();
    App.status(hide ? '양쪽 창을 접었습니다. \\ 키로 다시 펼 수 있습니다.' : '');
  };

  function drag(side, e) {
    if (e.button !== 0 || e.target.closest('.splitter-btn')) return;
    e.preventDefault();
    const sp = e.currentTarget;
    sp.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = st[side + 'Hidden'] ? 0 : st[side];
    let moved = false;
    sp.classList.add('dragging');
    const move = (ev) => {
      const dx = (ev.clientX - x0) * (side === 'left' ? 1 : -1);
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      const w = w0 + dx;
      if (w < MIN * 0.6) { st[side + 'Hidden'] = true; if (w0) st[side] = w0; } // 아주 좁게 끌면 접힘 (펼 때는 끌기 전 폭으로)
      else { st[side + 'Hidden'] = false; st[side] = App.clamp(Math.round(w), MIN, Math.min(MAX, window.innerWidth * 0.45)); }
      apply();
    };
    const up = () => {
      sp.classList.remove('dragging');
      sp.removeEventListener('pointermove', move);
      sp.removeEventListener('pointerup', up);
      sp.removeEventListener('pointercancel', up);
      save();
    };
    sp.addEventListener('pointermove', move);
    sp.addEventListener('pointerup', up);
    sp.addEventListener('pointercancel', up);
  }

  App.initPanes = () => {
    ws = document.querySelector('.workspace');
    load();
    for (const side of ['left', 'right']) {
      const sp = document.querySelector(`.splitter-${side}`);
      sp.addEventListener('pointerdown', (e) => drag(side, e));
      sp.addEventListener('dblclick', (e) => { if (!e.target.closest('.splitter-btn')) App.togglePane(side); });
      sp.querySelector('.splitter-btn').addEventListener('click', () => App.togglePane(side));
      // 키보드: 손잡이에 초점을 두고 ←→ 폭 조절, Enter 접기/펴기
      sp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return App.togglePane(side); }
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault(); e.stopPropagation();
        const d = (e.key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1) * (e.shiftKey ? 50 : 10);
        st[side + 'Hidden'] = false;
        st[side] = App.clamp(st[side] + d, MIN, MAX);
        apply(); save();
      });
    }
    apply();
  };
  App._paneState = () => ({ ...st }); // 시험용
})(window.App);
