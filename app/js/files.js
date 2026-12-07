/* 1~3단계: 원본 불러오기, 순서 정리, 파일명 지정 (왼쪽 영역) */
(function (App) {
  'use strict';
  const S = App.state;

  const IMAGE_RE = /\.(jpe?g|png|webp|bmp|gif|tiff?)$/i;

  async function decode(file) {
    const bmp = await createImageBitmap(file);
    const w = bmp.width, h = bmp.height;
    const k = Math.min(1, App.PREVIEW_MAX / Math.max(w, h));
    const preview = document.createElement('canvas');
    preview.width = Math.max(1, Math.round(w * k));
    preview.height = Math.max(1, Math.round(h * k));
    preview.getContext('2d').drawImage(bmp, 0, 0, preview.width, preview.height);

    const tk = Math.min(1, 120 / Math.max(w, h));
    const thumb = document.createElement('canvas');
    thumb.width = Math.max(1, Math.round(w * tk));
    thumb.height = Math.max(1, Math.round(h * tk));
    thumb.getContext('2d').drawImage(preview, 0, 0, thumb.width, thumb.height);
    bmp.close && bmp.close();
    return { w, h, preview, thumbURL: thumb.toDataURL('image/jpeg', 0.8), paper: paperLevel(preview) };
  }

  App._decode = decode;

  /* 원도 이미지 자체를 돌림 (배치도가 거꾸로 스캔된 경우 등)
   * 파일·미리보기·크기를 돌린 것으로 바꾸고, 원래 방향 대비 각도를 s.rot에 기록 (project.json에 저장 → 다시 열 때 똑같이 돌림)
   * 원본 파일은 바꾸지 않음 (브라우저 안의 사본만) */
  App.rotateSheetImage = async (s, deg) => {
    deg = ((deg % 360) + 360) % 360;
    if (!deg) return;
    const bmp = await createImageBitmap(s.orig || s.file);
    const src = s.orig ? null : s.file;
    if (src) s.orig = src; // 처음 돌릴 때 원래 파일 보관
    const total = (((s.rot || 0) + deg) % 360 + 360) % 360;
    const c = document.createElement('canvas');
    const q = total === 90 || total === 270;
    c.width = q ? bmp.height : bmp.width; c.height = q ? bmp.width : bmp.height;
    const g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2);
    g.rotate((total * Math.PI) / 180);
    g.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
    bmp.close && bmp.close();
    const blob = total ? await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95)) : null;
    c.width = c.height = 0;
    const file = total ? new File([blob], s.originalName, { type: 'image/jpeg' }) : s.orig;
    const d = await decode(file);
    Object.assign(s, { file, w: d.w, h: d.h, preview: d.preview, thumbURL: d.thumbURL, rot: total, _rect: null, _full: null });
  };

  // 종이 밝기 추정: 가운데 영역 밝기의 상위 15% 지점 (선·글씨보다 종이가 훨씬 넓으므로)
  function paperLevel(src) {
    const k = Math.min(1, 256 / Math.max(src.width, src.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * k));
    c.height = Math.max(1, Math.round(src.height * k));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, c.width, c.height);
    const x0 = Math.round(c.width * 0.2), y0 = Math.round(c.height * 0.2);
    const d = ctx.getImageData(x0, y0, Math.max(1, Math.round(c.width * 0.6)), Math.max(1, Math.round(c.height * 0.6))).data;
    const hist = new Uint32Array(256);
    let n = 0;
    for (let i = 0; i < d.length; i += 4) { hist[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++; n++; }
    let acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.15) return Math.max(80, v); }
    return 255;
  }

  App.addFiles = async (fileList) => {
    let files = Array.from(fileList);
    // PDF는 쪽마다 원도 이미지로 바꿔서 넣음 (app/js/pdf.js)
    if (App.expandPdfs && files.some(App.isPdf)) {
      const n = files.filter(App.isPdf).length;
      App.status(`PDF ${n}개를 원도 이미지로 바꾸는 중…`);
      const r = await App.expandPdfs(files);
      files = r.files;
      if (r.pages) App.toast(`PDF ${n}개에서 원도 ${r.pages}장을 꺼냈습니다.`);
    }
    const jsons = files.filter((f) => /\.json$/i.test(f.name));
    const images = files.filter((f) => IMAGE_RE.test(f.name));
    const skipped = files.length - jsons.length - images.length;

    if (images.length) {
      App.status(`원도 ${images.length}장을 읽는 중…`);
      const existing = new Set(S.sheets.map((s) => s.originalName));
      const fresh = images.filter((f) => !existing.has(f.name)).sort((a, b) => App.naturalCompare(a.name, b.name));
      const failed = [];
      const added = [];
      for (let i = 0; i < fresh.length; i++) {
        const f = fresh[i];
        App.status(`원도 읽는 중… (${i + 1}/${fresh.length}) ${f.name}`);
        try {
          const d = await decode(f);
          const [, ext] = App.splitExt(f.name);
          added.push({
            id: App.newId(),
            file: f,
            originalName: f.name,
            ext: ext || '.jpg',
            w: d.w, h: d.h,
            preview: d.preview,
            thumbURL: d.thumbURL,
            sheetNo: '',
            grid: null,
            transform: { x: 0, y: 0, rotation: 0, scale: 1 },
            crop: { left: 0, top: 0, right: 0, bottom: 0 },
            frame: null, // 도곽 {corners: [[x,y]×4 왼위·오위·오아·왼아], clip}
            paper: d.paper, // 종이 밝기(0~255), 종이 밝게 보정에 사용
            display: { opacity: 1, blend: 'darken', visible: true, whiten: false },
          });
        } catch (e) {
          failed.push(f.name);
        }
      }
      if (added.length) {
        App.checkpoint();
        const wasEmpty = S.sheets.length === 0;
        S.sheets.push(...added);
        const mapIds = new Set(App.mapSheets().map((s) => s.id));
        S.zOrder = S.zOrder.filter((id) => mapIds.has(id));
        for (const s of App.mapSheets()) if (!S.zOrder.includes(s.id)) S.zOrder.push(s.id);
        if (!S.project && wasEmpty) S.project = guessProjectName(added.map((s) => s.originalName));
        App.logOp('load', added.length);
        if (S.pendingProject) {
          const r = App.applyProject(S.pendingProject);
          App.toast(`프로젝트 배치를 적용했습니다 (${r.matched}/${r.total}장 일치)`);
          if (r.matched === r.total) S.pendingProject = null;
        } else {
          App.autoArrange(wasEmpty ? null : added);
        }
        App.emit('change');
        App.fitView();
        // 처음 불러온 묶음에 0번이 있으면 배치도 인식 창을 바로 띄움
        if (wasEmpty && App.mapSheets().length && App.openLayoutDialog) {
          // 도곽을 먼저 자동으로 찾고(배치도 칸 비율에도 쓰임), 이어서 배치도 인식 창을 띄움.
          // 저장된 작업을 이어서 여는 경우: 이미 도곽이 있는 원도는 건드리지 않고, 배치(배치도·좌표)가 있으면 창을 띄우지 않음
          setTimeout(async () => {
            if (App.mapSheets().some((x) => !x.frame)) {
              try { await App.runAutoFrame({ quiet: true }); } catch (e) { console.error(e); }
            }
            const placed = S.layout || App.mapSheets().every((x) => App.hasCoords && App.hasCoords(x));
            const next = () => {
              if (S.resumed) return App.status(placed ? '저장된 작업을 이어서 열었습니다.' : '저장된 작업을 이어서 열었습니다. 배치가 아직 없으면 [배치도 인식]을 누르세요.');
              if (!placed) App.openLayoutDialog(); else App.status('저장된 작업을 이어서 열었습니다.');
            };
            // 1단계: 이름(지명)을 아직 정하지 않았으면 이름 정하기 → 이어서 배치도 인식
            if (!S.place && !S.resumed && App.openNaming) App.openNaming({ after: next });
            else next();
          }, 50);
        }
      }
      let msg = `원도 ${added.length}장을 불러왔습니다.`;
      if (images.length - fresh.length) msg += ` 이미 있는 파일 ${images.length - fresh.length}장은 건너뜀.`;
      if (failed.length) msg += ` 읽지 못한 파일: ${failed.join(', ')} (TIFF는 JPG/PNG로 변환해 주세요)`;
      App.status(msg);
    }

    for (const j of jsons) await App.openProjectFile(j);
    if (skipped > 0) App.toast(`이미지/JSON이 아닌 파일 ${skipped}개는 건너뛰었습니다.`);
  };

  // 공통 접두어로 프로젝트 이름 추정 (한글이 들어 있을 때만)
  function guessProjectName(names) {
    const stems = names.map((n) => App.splitExt(n)[0]);
    let p = stems[0] || '';
    for (const s of stems) while (p && !s.startsWith(p)) p = p.slice(0, -1);
    p = p.replace(/[\s_\-()[\]0-9]+$/, '');
    return /[가-힣]/.test(p) ? p : '';
  }

  /* ---------- 순서 변경 ---------- */
  App.moveSheet = (from, to) => {
    if (from === to || to < 0 || to >= S.sheets.length) return;
    App.checkpoint();
    const [s] = S.sheets.splice(from, 1);
    S.sheets.splice(to, 0, s);
    // 0번이 바뀌면 그리기 순서도 정리
    const mapIds = App.mapSheets().map((x) => x.id);
    S.zOrder = S.zOrder.filter((id) => mapIds.includes(id));
    for (const id of mapIds) if (!S.zOrder.includes(id)) S.zOrder.push(id);
    App.logOp('reorder');
    App.emit('change');
  };

  App.sortByName = () => {
    App.checkpoint();
    S.sheets.sort((a, b) => App.naturalCompare(a.originalName, b.originalName));
    App.logOp('reorder');
    App.emit('change');
  };

  // 원도 빼기: 작업에서만 뺌 (컴퓨터의 원본 파일은 그대로). 뺀 원도는 보관해 두어 Ctrl+Z로 되살림
  App.removeSheet = (id, opts = {}) => {
    const i = S.sheets.findIndex((s) => s.id === id);
    if (i < 0) return;
    const s = S.sheets[i];
    if (!opts.quiet && !confirm(`${App.newName(s)}(${s.originalName})을(를) 작업에서 뺄까요?\n원본 파일은 지워지지 않고, Ctrl+Z로 되돌릴 수 있습니다.${i === 0 ? '\n\n주의: 0번(표지·배치도)입니다. 빼면 다음 원도가 0번이 됩니다.' : ''}`)) return;
    App.checkpoint();
    S.trash = S.trash || [];
    S.trash.push(s);
    S.sheets.splice(i, 1);
    S.zOrder = S.zOrder.filter((z) => z !== id);
    if (S.selectedId === id) S.selectedId = null;
    App.logOp('remove');
    App.emit('change');
    App.status(`${s.originalName}을(를) 작업에서 뺐습니다. 되돌리려면 Ctrl+Z.`);
  };

  /* ---------- 정리된 사본 (ZIP) ---------- */
  App.downloadRenamed = async () => {
    if (!S.sheets.length) return App.toast('먼저 원도를 불러오세요.');
    App.status('정리된 사본을 묶는 중…');
    const entries = [];
    for (let i = 0; i < S.sheets.length; i++) {
      const s = S.sheets[i];
      entries.push({ name: App.newName(s), data: new Uint8Array(await s.file.arrayBuffer()) });
    }
    const csv = nameTable();
    entries.push({ name: `${S.project || '원도'}_이름표.csv`, data: new TextEncoder().encode(csv) });
    App.download(App.makeZip(entries), `${S.project || '원도'}_정리본.zip`);
    App.logOp('rename');
    App.status(`정리된 사본 ${S.sheets.length}장과 이름표를 내려받았습니다.`);
  };

  // 이름표(CSV): 순서, 새 파일명, 원래 파일명, 도면 번호, 일제강점기 지명, 현재 지명
  function nameTable() {
    const old = App.placeText ? App.placeText('old') : '', now = App.placeText ? App.placeText('now') : '';
    const rows = ['순서,새 파일명,원래 파일명,도면 번호,일제강점기 지명,현재 지명'];
    S.sheets.forEach((s, i) => rows.push([i, App.newName(s), s.originalName, i === 0 ? '표지·배치도' : s.sheetNo || i, old, now].map(csvCell).join(',')));
    return '﻿' + rows.join('\r\n');
  }

  // 폴더에서 연 경우: 그 폴더 안 '정리본_이름' 폴더에 새 이름으로 사본 저장
  App.saveRenamedToFolder = async () => {
    const h = S.folder && S.folder.handle;
    if (!h) return App.downloadRenamed();
    try {
      if (h.requestPermission && (await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return App.downloadRenamed();
      const sub = await h.getDirectoryHandle(`정리본_${S.project || '원도'}`, { create: true });
      const put = async (name, data) => { const w = await (await sub.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); };
      for (let i = 0; i < S.sheets.length; i++) {
        App.status(`정리본 폴더에 저장하는 중… (${i + 1}/${S.sheets.length})`);
        await put(App.newName(S.sheets[i]), S.sheets[i].file);
      }
      await put(`${S.project || '원도'}_이름표.csv`, new Blob([nameTable()], { type: 'text/csv' }));
      App.logOp('rename');
      App.status(`'${S.folder.name}/정리본_${S.project}' 폴더에 새 이름의 사본 ${S.sheets.length}장과 이름표를 저장했습니다.`);
    } catch (e) {
      console.error(e);
      App.toast('폴더에 저장하지 못해 ZIP으로 받습니다.');
      return App.downloadRenamed();
    }
  };

  function csvCell(v) {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  /* ---------- 왼쪽 목록 그리기 ---------- */
  const listEl = () => document.getElementById('sheet-list');

  App.renderList = () => {
    const el = listEl();
    const nameInput = document.getElementById('project-name');
    if (document.activeElement !== nameInput) nameInput.value = S.project;
    const ps = document.getElementById('place-summary');
    if (ps) ps.textContent = S.place ? [App.placeText('old') && `일제강점기: ${App.placeText('old')}`, App.placeText('now') && `현재: ${App.placeText('now')}`].filter(Boolean).join(' · ') : '';
    document.getElementById('sheet-count').textContent = S.sheets.length
      ? `0번 + ${S.sheets.length - 1}장`
      : '';
    document.getElementById('empty-left').hidden = S.sheets.length > 0;

    el.innerHTML = '';
    S.sheets.forEach((s, i) => {
      const li = document.createElement('li');
      li.className = 'sheet-item' + (i === 0 ? ' is-layout' : '') + (s.id === S.selectedId ? ' is-selected' : '');
      li.draggable = true;
      li.dataset.index = i;
      li.dataset.id = s.id;
      const hidden = !s.display.visible && i > 0;
      li.innerHTML = `
        <span class="grip" aria-hidden="true">⋮⋮</span>
        <img class="thumb${hidden ? ' is-hidden' : ''}" alt="" src="${s.thumbURL}">
        <span class="names">
          <span class="new-name">${escapeHTML(App.newName(s))}</span>
          <span class="old-name" title="${escapeHTML(s.originalName)}">${escapeHTML(s.originalName)}</span>
          ${i === 0 ? '<span class="tag">0번 · 배치도</span>'
            : App.isUnmatched && App.isUnmatched(s) ? '<span class="tag tag-warn">대응 없음</span>'
            : S.layout || s.sheetNo ? `<span class="tag tag-no" title="${s.sheetNo ? '도면 번호 ' + escapeHTML(s.sheetNo) : '파일 순서'}">${App.sheetNumber(s)}호${s.grid ? '' : ' · 칸 없음'}</span>` : ''}
          ${s.frame && s.frame.auto && s.frame.auto.review ? '<span class="tag tag-warn" title="도곽 자동 지정 결과를 확인하세요">⚠ 도곽 확인</span>' : ''}
        </span>
        <span class="row-actions">
          ${i === 0 ? '' : `<button class="icon-btn" data-act="eye" title="${hidden ? '보이기' : '숨기기'}" aria-label="${hidden ? '보이기' : '숨기기'}">${hidden ? '◌' : '●'}</button>`}
          <button class="icon-btn" data-act="up" title="위로" aria-label="위로" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn" data-act="down" title="아래로" aria-label="아래로" ${i === S.sheets.length - 1 ? 'disabled' : ''}>↓</button>
          ${i === 0 ? '' : '<button class="icon-btn" data-act="layout" title="0번(배치도)으로 지정" aria-label="0번으로 지정">0</button>'}
          <button class="icon-btn icon-del" data-act="remove" title="작업에서 빼기 (원본 파일은 그대로)" aria-label="작업에서 빼기">×</button>
        </span>`;
      el.appendChild(li);
    });
  };

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  App.escapeHTML = escapeHTML;

  App.initFiles = () => {
    const el = listEl();

    el.addEventListener('click', (e) => {
      const li = e.target.closest('.sheet-item');
      if (!li) return;
      const i = +li.dataset.index;
      const s = S.sheets[i];
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'up') return App.moveSheet(i, i - 1);
      if (act === 'down') return App.moveSheet(i, i + 1);
      if (act === 'layout') return App.moveSheet(i, 0);
      if (act === 'remove') return App.removeSheet(s.id);
      if (act === 'eye') {
        App.checkpoint();
        s.display.visible = !s.display.visible;
        App.logOp('display');
        return App.emit('change');
      }
      if (i === 0) return App.showLayoutViewer(true);
      S.selectedId = s.id;
      App.emit('change');
      App.focusSheet(s);
    });

    let dragFrom = null;
    el.addEventListener('dragstart', (e) => {
      const li = e.target.closest('.sheet-item');
      if (!li) return;
      dragFrom = +li.dataset.index;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(dragFrom));
      li.classList.add('is-dragging');
    });
    el.addEventListener('dragover', (e) => {
      if (dragFrom === null) return;
      e.preventDefault();
      const li = e.target.closest('.sheet-item');
      el.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
      if (li) {
        const r = li.getBoundingClientRect();
        li.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
      }
    });
    el.addEventListener('drop', (e) => {
      if (dragFrom === null) return;
      e.preventDefault();
      const li = e.target.closest('.sheet-item');
      if (li) {
        const r = li.getBoundingClientRect();
        let to = +li.dataset.index + (e.clientY < r.top + r.height / 2 ? 0 : 1);
        if (to > dragFrom) to--;
        App.moveSheet(dragFrom, to);
      }
      dragFrom = null;
    });
    el.addEventListener('dragend', () => {
      dragFrom = null;
      el.querySelectorAll('.is-dragging,.drop-before,.drop-after').forEach((n) =>
        n.classList.remove('is-dragging', 'drop-before', 'drop-after'));
    });

    const nameInput = document.getElementById('project-name');
    nameInput.addEventListener('focus', () => App.checkpoint());
    nameInput.addEventListener('input', () => {
      S.project = nameInput.value;
      App.renderList();
      App.renderPanel();
      App.autosave();
    });
  };
})(window.App);
