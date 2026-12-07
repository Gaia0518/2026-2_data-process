/* 폴더에서 불러오기·폴더에 저장하기
 *
 * 웹 페이지는 보안상 컴퓨터 폴더를 마음대로 읽을 수 없으므로, 처음 한 번은 사용자가 폴더를 고른다.
 *  - 크롬·엣지: 파일 시스템 접근 API. 고른 폴더를 기억(IndexedDB)하고, 작업 저장·연결 이미지를 그 폴더에 바로 씀
 *  - 그 밖의 브라우저: <input webkitdirectory>로 불러오기만 (저장은 다운로드)
 * 상위 폴더(예: 대구_지적원도)를 고르면 안의 묶음 폴더 목록을 보여 주고, 고른 묶음을 불러온다.
 * 묶음 폴더에 *.project.json 이 있으면 함께 불러와 이어서 작업한다.
 */
(function (App) {
  'use strict';
  const S = App.state;
  const $ = (id) => document.getElementById(id);
  const IMAGE_RE = /\.(jpe?g|png|webp|bmp|gif|pdf)$/i; // PDF는 불러올 때 쪽마다 이미지로 바뀜
  const canPick = typeof window.showDirectoryPicker === 'function';

  /* ---------- 고른 폴더 기억 (IndexedDB) ---------- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('jijeok-connect', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function kvSet(k, v) { try { const db = await idb(); db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch (e) { /* 저장 불가 시 무시 */ } }
  async function kvGet(k) {
    try {
      const db = await idb();
      return await new Promise((res) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
    } catch (e) { return null; }
  }

  /* ---------- 폴더 읽기 → 묶음 목록 ---------- */
  // 결과: [{ name, files: [{name, getFile}], json: [...], handle }]
  async function scanHandle(root) {
    const groups = [];
    const direct = { name: root.name, files: [], json: [], handle: root };
    for await (const [name, h] of root.entries()) {
      if (h.kind === 'file') {
        if (IMAGE_RE.test(name)) direct.files.push(h);
        else if (/\.project\.json$/i.test(name)) direct.json.push(h);
      } else if (h.kind === 'directory') {
        const g = { name, files: [], json: [], handle: h };
        for await (const [n2, h2] of h.entries()) {
          if (h2.kind !== 'file') continue;
          if (IMAGE_RE.test(n2)) g.files.push(h2);
          else if (/\.project\.json$/i.test(n2)) g.json.push(h2);
        }
        if (g.files.length) groups.push(g);
      }
    }
    if (direct.files.length) groups.unshift(direct);
    groups.sort((a, b) => App.naturalCompare(a.name, b.name));
    return groups;
  }

  // <input webkitdirectory> 로 받은 파일들 → 묶음 목록 (상대 경로의 바로 위 폴더 기준)
  function groupFileList(list) {
    const map = new Map();
    for (const f of list) {
      const parts = (f.webkitRelativePath || f.name).split('/');
      const name = parts.length > 1 ? parts[parts.length - 2] : '(선택한 파일)';
      if (!map.has(name)) map.set(name, { name, files: [], json: [], handle: null });
      if (IMAGE_RE.test(f.name)) map.get(name).files.push(f);
      else if (/\.project\.json$/i.test(f.name)) map.get(name).json.push(f);
    }
    return [...map.values()].filter((g) => g.files.length).sort((a, b) => App.naturalCompare(a.name, b.name));
  }

  const toFile = async (x) => (x.getFile ? x.getFile() : x);

  /* ---------- 묶음 고르기 창 ---------- */
  let groups = [], rootName = '';
  function showGroups() {
    $('folder-title').textContent = rootName;
    $('folder-list').innerHTML = groups.map((g, i) => `
      <li><button class="folder-item" data-i="${i}">
        <strong>${App.escapeHTML(g.name)}</strong>
        <span class="muted small">원도 ${g.files.length}장${g.json.length ? ' · 작업 정보 있음 (이어서 작업)' : ''}</span>
      </button></li>`).join('') || '<li class="muted">이미지가 든 폴더가 없습니다.</li>';
    $('folder-dialog').showModal();
  }

  // 지금 작업을 비우고 새 묶음을 엶
  App.resetAll = () => {
    S.sheets = []; S.zOrder = []; S.selectedId = null; S.layout = null; S.frameSize = null; S.place = null; S.resumed = false; S.trash = [];
    S.pendingProject = null; S.project = ''; S.log = { startedAt: null, ops: {} };
    App.clearHistory();
    App.emit('change');
  };

  async function openGroup(g) {
    if (S.sheets.length && !confirm('지금 작업을 닫고 이 묶음을 여시겠습니까? 저장하지 않은 작업은 사라집니다.')) return;
    $('folder-dialog').close();
    App.resetAll();
    S.folder = g.handle ? { handle: g.handle, name: g.name, root: rootName } : null;
    S.project = g.name.replace(/^[^_]*_/, '') || g.name; // '대구면_시가지' → '시가지'
    App.status(`${g.name} 폴더에서 원도 ${g.files.length}장을 읽는 중…`);
    const files = [];
    for (const f of g.files) files.push(await toFile(f));
    // 작업 정보가 있으면 이미지보다 먼저 넣어 두면 이미지를 읽은 뒤 자동으로 적용됨
    if (g.json.length) {
      const jf = await toFile(g.json.sort((a, b) => App.naturalCompare(b.name, a.name))[0]);
      try { const p = JSON.parse(await jf.text()); if (p.app === 'jijeok-connect') S.pendingProject = p; } catch (e) { /* 무시 */ }
    }
    await App.addFiles(files);
    renderFolderBadge();
  }

  function renderFolderBadge() {
    const el = $('folder-badge');
    el.hidden = !S.folder;
    if (S.folder) el.textContent = `📁 ${S.folder.root ? S.folder.root + ' / ' : ''}${S.folder.name} — 저장은 이 폴더에`;
  }

  async function pickFolder() {
    if (canPick) {
      let root;
      try { root = await window.showDirectoryPicker({ id: 'jijeok-maps', mode: 'readwrite' }); } catch (e) { return; } // 취소
      await kvSet('lastRoot', root);
      return openRoot(root);
    }
    $('folder-input').click();
  }

  async function openRoot(root) {
    rootName = root.name;
    App.status(`${root.name} 폴더를 살펴보는 중…`);
    groups = await scanHandle(root);
    if (groups.length === 1) return openGroup(groups[0]);
    showGroups();
    App.status('');
  }

  /* ---------- 폴더에 쓰기 ---------- */
  // 열린 묶음 폴더에 파일을 씀. 성공하면 true, 폴더가 없거나 거부되면 false (→ 다운로드로)
  App.saveToFolder = async (name, blob) => {
    const h = S.folder && S.folder.handle;
    if (!h || !h.getFileHandle) return false;
    try {
      if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) !== 'granted') {
        if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return false;
      }
      const fh = await h.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
      return true;
    } catch (e) {
      console.warn('폴더에 저장하지 못함', e);
      return false;
    }
  };

  App.initFolder = async () => {
    $('btn-folder').addEventListener('click', pickFolder);
    $('btn-folder-empty').addEventListener('click', pickFolder);
    $('folder-input').addEventListener('change', async (e) => {
      groups = groupFileList(e.target.files);
      rootName = (e.target.files[0] && (e.target.files[0].webkitRelativePath || '').split('/')[0]) || '선택한 폴더';
      e.target.value = '';
      if (groups.length === 1) return openGroup(groups[0]);
      showGroups();
    });
    $('folder-list').addEventListener('click', (e) => {
      const b = e.target.closest('.folder-item');
      if (b) openGroup(groups[+b.dataset.i]);
    });
    $('folder-close').addEventListener('click', () => $('folder-dialog').close());
    App.on('change', renderFolderBadge);

    // 최근 폴더 (크롬·엣지)
    if (canPick) {
      const last = await kvGet('lastRoot');
      if (last && last.name) {
        const btn = $('btn-folder-last');
        btn.hidden = false;
        btn.textContent = `최근 폴더: ${last.name}`;
        btn.addEventListener('click', async () => {
          try {
            if ((await last.queryPermission({ mode: 'readwrite' })) !== 'granted'
              && (await last.requestPermission({ mode: 'readwrite' })) !== 'granted') return;
            openRoot(last);
          } catch (e) { App.toast('최근 폴더를 열 수 없습니다. [폴더 열기]로 다시 골라 주세요.'); }
        });
      }
    }
  };
  App._groupFileList = groupFileList; // 시험용
  App._openGroup = openGroup; // 시험용
  App._openRoot = openRoot; // 시험용
})(window.App);
