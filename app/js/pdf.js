/* PDF 원도 불러오기
 *
 * PDF의 각 쪽을 원도 한 장(JPEG)으로 바꿔 나머지 기능에 그대로 넘긴다.
 *  - 스캔 PDF는 보통 한 쪽에 이미지 하나 → 그 이미지의 원래 해상도로 그림 (해상도 손실 없음)
 *  - 이미지가 없는 쪽(벡터 도면)은 300dpi로 그림
 *  - 여러 쪽이면 '파일이름_p001.jpg', '_p002.jpg' … (쪽 순서대로 정렬됨)
 * pdf.js(Mozilla, Apache-2.0)는 app/vendor/pdfjs 에 넣어 두었고, PDF를 처음 열 때만 불러온다.
 */
(function (App) {
  'use strict';

  const VENDOR = 'vendor/pdfjs/';
  const MAX_SIDE = 9000; // 한 쪽을 그릴 때 긴 변 상한(px) — 브라우저 메모리 보호
  let loading = null;

  App.isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (loading) return loading;
    loading = new Promise((res, rej) => {
      const sc = document.createElement('script');
      sc.src = VENDOR + 'pdf.min.js';
      sc.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.js';
        res(window.pdfjsLib);
      };
      sc.onerror = () => { loading = null; rej(new Error('pdf.js를 불러오지 못했습니다')); };
      document.head.appendChild(sc);
    });
    return loading;
  }

  // 쪽 안에 들어 있는 가장 큰 이미지의 크기 (스캔 PDF면 원본 해상도)
  async function largestImage(page, pdfjs) {
    const ops = await page.getOperatorList();
    let best = null;
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      if (fn !== pdfjs.OPS.paintImageXObject && fn !== pdfjs.OPS.paintJpegXObject) continue;
      const id = ops.argsArray[i][0];
      const img = await new Promise((res) => {
        try {
          const objs = String(id).startsWith('g_') ? page.commonObjs : page.objs;
          objs.get(id, (o) => res(o));
        } catch (e) { res(null); }
      });
      if (img && img.width && (!best || img.width * img.height > best.width * best.height)) best = { width: img.width, height: img.height };
    }
    return best;
  }

  // PDF 파일 하나 → [File(JPEG)]
  App.pdfToImages = async (file, onProgress) => {
    const pdfjs = await loadPdfJs();
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const base = file.name.replace(/\.pdf$/i, '');
    const out = [];
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress && onProgress(`${file.name} — ${n} / ${doc.numPages}쪽을 이미지로 바꾸는 중…`);
      const page = await doc.getPage(n);
      const vp1 = page.getViewport({ scale: 1 });
      const img = await largestImage(page, pdfjs).catch(() => null);
      // 스캔 이미지가 쪽 전체를 덮으면 그 해상도로, 아니면 300dpi
      let scale = 300 / 72;
      if (img) scale = Math.max(img.width / vp1.width, img.height / vp1.height);
      scale = Math.min(scale, MAX_SIDE / Math.max(vp1.width, vp1.height));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
      const name = doc.numPages > 1 ? `${base}_p${String(n).padStart(3, '0')}.jpg` : `${base}.jpg`;
      out.push(new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified }));
      c.width = c.height = 0; // 메모리 해제
      page.cleanup();
    }
    await doc.destroy();
    return out;
  };

  // 파일 목록에서 PDF를 이미지로 바꿔 끼움 (나머지는 그대로)
  App.expandPdfs = async (files) => {
    const out = [];
    let pages = 0;
    for (const f of files) {
      if (!App.isPdf(f)) { out.push(f); continue; }
      try {
        const imgs = await App.pdfToImages(f, App.status);
        pages += imgs.length;
        out.push(...imgs);
      } catch (e) {
        console.error(e);
        App.toast(`${f.name}: PDF를 읽지 못했습니다 (${e.message || e}).`, 6000);
      }
    }
    return { files: out, pages };
  };
})(window.App);
