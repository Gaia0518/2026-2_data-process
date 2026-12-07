/* 10단계: 연결 이미지(PNG) 내보내기, project.json 저장·불러오기 */
(function (App) {
  'use strict';
  const S = App.state;

  // 브라우저 캔버스 한계 (크롬 기준보다 보수적으로)
  const MAX_SIDE = 16384;
  const MAX_AREA = 120e6;

  App.exportPlan = (k) => {
    const sheets = App.mapSheets().filter((s) => s.display.visible);
    const b = App.bounds(sheets);
    if (!b) return null;
    const W = Math.ceil(b.w * k), H = Math.ceil(b.h * k);
    return { sheets, b, W, H, ok: W <= MAX_SIDE && H <= MAX_SIDE && W * H <= MAX_AREA };
  };

  App.exportPNG = async (k) => {
    const plan = App.exportPlan(k);
    if (!plan) return App.toast('내보낼 원도가 없습니다.');
    if (!plan.ok) {
      return App.toast(`${plan.W.toLocaleString()}×${plan.H.toLocaleString()}px는 브라우저에서 만들 수 없습니다. 배율을 낮추거나 tools/export.py를 사용하세요.`, 7000);
    }
    const c = document.createElement('canvas');
    c.width = plan.W;
    c.height = plan.H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, plan.W, plan.H);
    ctx.imageSmoothingQuality = 'high';

    const order = S.zOrder.map(App.byId).filter((s) => s && plan.sheets.includes(s));
    for (let i = 0; i < order.length; i++) {
      const s = order[i];
      App.status(`연결 이미지 만드는 중… (${i + 1}/${order.length}) ${App.newName(s)}`);
      const previewScale = s.preview.width / s.w;
      // 미리보기 해상도로 충분하면 그대로, 아니면 원본을 다시 읽음
      let img = s.preview, imgScale = previewScale, bmp = null;
      if (k * s.transform.scale > previewScale * 1.01) {
        bmp = await createImageBitmap(s.file);
        img = bmp;
        imgScale = 1;
      }
      ctx.setTransform(k, 0, 0, k, -plan.b.minX * k, -plan.b.minY * k);
      App.drawSheet(ctx, s, img, imgScale);
      if (bmp && bmp.close) bmp.close();
      await new Promise((r) => setTimeout(r));
    }
    // 크레디트
    const wm = App.watermark();
    if (wm.on) { ctx.setTransform(1, 0, 0, 1, 0, 0); App.drawWatermark(ctx, plan.W, plan.H, wm); }
    App.status('PNG로 저장하는 중…');
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (!blob) return App.toast('이미지를 만들지 못했습니다. 배율을 낮춰 보세요.');
    const pngName = `${S.project || '원도'}_연결_${Math.round(k * 100)}.png`;
    const inFolder = await App.saveToFolder(pngName, blob);
    if (!inFolder) App.download(blob, pngName);
    App.logOp('export');
    App.status(`연결 이미지를 ${inFolder ? `${S.folder.name} 폴더에 ` : ''}저장했습니다 (${pngName}) · ${plan.W.toLocaleString()}×${plan.H.toLocaleString()}px · ${(blob.size / 1048576).toFixed(1)}MB`);
  };

  /* ---------- 크레디트(워터마크) ---------- */
  const WM_KEY = 'jijeok-connect:watermark';
  const WM_DEFAULT = {
    on: true,
    line1: 'Compiled by Gayeon Kim, Laboratory for Architecture & Historic Cities, Seoul National University',
    line2: 'Source: National Archives of Korea, Cadastral Archive',
    pos: 'br',
  };
  const $ = (id) => document.getElementById(id);
  App.watermark = () => {
    if (S.watermark) return { ...WM_DEFAULT, ...S.watermark };
    try { const v = JSON.parse(localStorage.getItem(WM_KEY) || 'null'); if (v) return { ...WM_DEFAULT, ...v }; } catch (e) { /* 무시 */ }
    return { ...WM_DEFAULT };
  };
  function setWatermark(v) {
    S.watermark = v;
    try { localStorage.setItem(WM_KEY, JSON.stringify(v)); } catch (e) { /* 무시 */ }
  }
  // 이미지 크기에 비례한 반투명 흰 라벨 (W·H: 그릴 영역 px)
  // opts.base: 글자 크기 직접 지정, opts.dry: 그리지 않고 크기만 돌려줌
  App.drawWatermark = (ctx, W, H, wm, opts = {}) => {
    const lines = [wm.line1, wm.line2].map((x) => (x || '').trim()).filter(Boolean);
    if (!lines.length) return null;
    const base = opts.base || Math.max(11, Math.min(W, H * 1.4) * 0.0105);
    const fonts = [`600 ${base}px "Pretendard", "Noto Sans KR", system-ui, sans-serif`, `${base * 0.82}px "Pretendard", "Noto Sans KR", system-ui, sans-serif`];
    const sizes = [base, base * 0.82];
    const pad = base * 0.8, gap = base * 0.35, m = base * 1.6;
    ctx.save();
    ctx.textBaseline = 'top';
    let w = 0;
    lines.forEach((t, i) => { ctx.font = fonts[i]; w = Math.max(w, ctx.measureText(t).width); });
    w += pad * 2;
    const h = pad * 2 + lines.reduce((s, _, i) => s + sizes[i], 0) + gap * (lines.length - 1);
    if (opts.dry) { ctx.restore(); return { w, h, m }; }
    const x = wm.pos[1] === 'l' ? m : W - m - w, y = wm.pos[0] === 't' ? m : H - m - h;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.strokeStyle = 'rgba(60,60,60,0.45)';
    ctx.lineWidth = Math.max(1, base * 0.07);
    const r = base * 0.4;
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    let yy = y + pad;
    lines.forEach((t, i) => {
      ctx.font = fonts[i];
      ctx.fillStyle = i === 0 ? 'rgba(25,25,25,0.95)' : 'rgba(80,80,80,0.95)';
      ctx.fillText(t, x + pad, yy);
      yy += sizes[i] + gap;
    });
    ctx.restore();
  };
  function readWmForm() {
    return { on: $('wm-on').checked, line1: $('wm-line1').value, line2: $('wm-line2').value, pos: $('wm-pos').value };
  }
  function fillWmForm(v) {
    $('wm-on').checked = v.on; $('wm-line1').value = v.line1; $('wm-line2').value = v.line2; $('wm-pos').value = v.pos;
    drawWmPreview();
  }
  function drawWmPreview() {
    const c = $('wm-preview'), r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    if (!r.width) return;
    c.width = Math.round(r.width * d); c.height = Math.round(r.height * d);
    const ctx = c.getContext('2d');
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = '#e8e2d4'; ctx.fillRect(0, 0, r.width, r.height);
    const v = readWmForm();
    $('wm-line1').disabled = $('wm-line2').disabled = $('wm-pos').disabled = !v.on;
    if (!v.on) return;
    // 미리보기: 라벨 전체가 칸에 들어오도록 줄여서, 고른 구석에 그림
    const base = 14, size = App.drawWatermark(ctx, 0, 0, v, { base, dry: true });
    if (!size) return;
    const k = Math.min(1, (r.width - 8) / (size.w + 2 * size.m), (r.height - 8) / (size.h + 2 * size.m));
    ctx.scale(k, k);
    App.drawWatermark(ctx, r.width / k, r.height / k, v, { base });
  }
  App.initWatermark = () => {
    const onChange = () => { setWatermark(readWmForm()); drawWmPreview(); };
    for (const id of ['wm-on', 'wm-line1', 'wm-line2', 'wm-pos']) $(id).addEventListener(id.startsWith('wm-line') ? 'input' : 'change', onChange);
    $('wm-default').addEventListener('click', () => { fillWmForm({ ...WM_DEFAULT, pos: $('wm-pos').value }); setWatermark(readWmForm()); });
    App.openWatermarkForm = () => fillWmForm(App.watermark());
  };

  App.saveProject = async () => {
    if (!S.sheets.length) return App.toast('먼저 원도를 불러오세요.');
    App.logOp('save');
    const json = JSON.stringify(App.toProjectJSON(), null, 2);
    const name = `${S.project || '원도'}.project.json`;
    const blob = new Blob([json], { type: 'application/json' });
    // 폴더에서 연 묶음이면 그 폴더에 바로 저장 (다음에 폴더를 열면 이어서 작업)
    const inFolder = App.saveToFolder ? await App.saveToFolder(name, blob) : false;
    if (!inFolder) App.download(blob, name);
    App.autosave();
    App.status(inFolder
      ? `작업 정보를 ${S.folder.name} 폴더에 저장했습니다 (${name}). 다음에 이 폴더를 열면 이어서 작업합니다.`
      : '작업 정보(project.json)를 저장했습니다. 원본 이미지와 같은 폴더에 보관하세요.');
  };

  App.openProjectFile = async (file) => {
    let p;
    try {
      p = JSON.parse(await file.text());
    } catch (e) {
      return App.toast(`${file.name}: JSON을 읽지 못했습니다.`);
    }
    if (p.app !== 'jijeok-connect' || !Array.isArray(p.sheets)) {
      return App.toast(`${file.name}: 이 도구의 작업 정보 파일이 아닙니다.`);
    }
    if (!S.sheets.length) {
      S.pendingProject = p;
      S.project = p.project || S.project;
      App.emit('change');
      return App.status(`작업 정보를 읽었습니다. 이제 같은 원본 이미지 ${p.sheets.length + (p.layout ? 1 : 0)}장을 불러오세요.`);
    }
    const r = App.applyProject(p);
    App.fitView();
    if (r.matched < r.total) {
      S.pendingProject = p;
      App.status(`작업 정보를 적용했습니다 (${r.matched}/${r.total}장 일치). 나머지 원본을 더 불러오면 자동으로 맞춥니다.`);
    } else {
      S.pendingProject = null;
      App.status(`작업 정보를 적용했습니다 (${r.matched}장 모두 일치).`);
    }
  };
})(window.App);
