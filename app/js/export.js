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
    const W = Math.ceil(b.w * k), H = Math.ceil(b.h * k), stripH = App.creditStripHeight(W, H);
    return { sheets, b, W, H, stripH, ok: W <= MAX_SIDE && H + stripH <= MAX_SIDE && W * (H + stripH) <= MAX_AREA };
  };

  App.exportPNG = async (k) => {
    const plan = App.exportPlan(k);
    if (!plan) return App.toast('내보낼 원도가 없습니다.');
    if (!plan.ok) {
      return App.toast(`${plan.W.toLocaleString()}×${plan.H.toLocaleString()}px는 브라우저에서 만들 수 없습니다. 배율을 낮추거나 tools/export.py를 사용하세요.`, 7000);
    }
    const c = document.createElement('canvas');
    c.width = plan.W;
    c.height = plan.H + plan.stripH; // 아래쪽 크레디트 띠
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
    App.drawCredit(ctx, plan.W, plan.H, plan.stripH);
    App.status('PNG로 저장하는 중…');
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (!blob) return App.toast('이미지를 만들지 못했습니다. 배율을 낮춰 보세요.');
    const pngName = `${S.project || '원도'}_연결_${Math.round(k * 100)}.png`;
    const inFolder = await App.saveToFolder(pngName, blob);
    if (!inFolder) App.download(blob, pngName);
    S.saved = true; App.emit('saved');
    App.status(`연결 이미지를 ${inFolder ? `${S.folder.name} 폴더에 ` : ''}저장했습니다 (${pngName}) · ${plan.W.toLocaleString()}×${plan.H.toLocaleString()}px · ${(blob.size / 1048576).toFixed(1)}MB`);
  };

  /* ---------- 크레디트 ----------
   * 이 도구로 내보낸 연결 이미지에는 항상 아래쪽에 얇은 띠를 덧붙여 크레디트를 넣는다 (지도는 가리지 않음, 화면에서 끌 수 없음)
   */
  const CREDIT = 'LAHC, Seoul National University';
  App.CREDIT = CREDIT;
  // 띠 높이: 이미지 전체 크기(대각선) 기준 — 세로로 긴 연결 이미지에서도 충분히 보이게
  App.creditStripHeight = (W, H) => Math.round(Math.max(48, Math.hypot(W, H || W) * 0.022));
  App.drawCredit = (ctx, W, H, stripH) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, H, W, stripH);
    ctx.fillStyle = 'rgba(90,90,90,0.95)';
    let fs = Math.round(stripH * 0.62);
    ctx.font = `600 ${fs}px "Pretendard", "Noto Sans KR", system-ui, sans-serif`;
    const tw = ctx.measureText(CREDIT).width;
    if (tw > W * 0.6) { fs = Math.max(9, Math.floor((fs * W * 0.6) / tw)); ctx.font = `600 ${fs}px "Pretendard", "Noto Sans KR", system-ui, sans-serif`; }
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.fillText(CREDIT, W - stripH * 0.6, H + stripH / 2);
    ctx.restore();
  };

  App.saveProject = async () => {
    if (!S.sheets.length) return App.toast('먼저 원도를 불러오세요.');
    const json = JSON.stringify(App.toProjectJSON(), null, 2);
    const name = `${S.project || '원도'}.project.json`;
    const blob = new Blob([json], { type: 'application/json' });
    // 폴더에서 연 묶음이면 그 폴더에 바로 저장 (다음에 폴더를 열면 이어서 작업)
    const inFolder = App.saveToFolder ? await App.saveToFolder(name, blob) : false;
    if (!inFolder) App.download(blob, name);
    S.saved = true; App.emit('saved');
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
