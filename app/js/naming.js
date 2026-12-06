/* 1단계 파일 정리: 지적아카이브 지명으로 파일 이름 정하기
 *
 * - 지명 목록(app/data/places.json)은 국가기록원 지적아카이브의 '옛지명 검색'에서 미리 받아 둔 것
 *     일제강점기 기준: 시도 → 부·군 → 면·동 / 정부수립이후(현재) 기준: 시도 → 시군구 → 읍면동
 *   (지적아카이브는 다른 사이트라 브라우저에서 바로 조회할 수 없음)
 * - 동·정·리(4단계)는 입력. 알려진 묶음 이름은 추천(app/data/groups.json), 지적아카이브 목록을 새 탭으로 열어 확인 가능
 * - 정한 이름으로 0번(표지)부터 '이름_0, 이름_1 … 이름_n' — 이 번호가 곧 도엽 번호의 기본값이 되어 배치·정렬에 이어짐
 * - [사본 받기]: 새 이름으로 바꾼 사본 + 이름표(CSV, 지명 포함)를 ZIP으로, 폴더에서 연 경우 그 폴더의 '정리본_이름'에 바로 저장
 */
(function (App) {
  'use strict';
  const S = App.state;
  const $ = (id) => document.getElementById(id);
  const ARCHIVE = 'https://theme.archives.go.kr/next/acreage/listOldnameSrch.do';

  let places = null, groups = null, after = null;

  async function loadData() {
    if (places) return;
    try { places = await (await fetch('data/places.json')).json(); } catch (e) { places = { '일제강점기': {}, '정부수립이후': {} }; }
    try { groups = await (await fetch('data/groups.json')).json(); } catch (e) { groups = {}; }
  }

  function fill(sel, list, value) {
    sel.innerHTML = '<option value="">선택하세요</option>' + list.map((v) => `<option${v === value ? ' selected' : ''}>${App.escapeHTML(v)}</option>`).join('');
    sel.disabled = !list.length;
  }
  const keys = (o) => Object.keys(o || {}).sort((a, b) => a.localeCompare(b, 'ko'));

  // 일제강점기 / 현재 선택 상자 다시 채우기
  function refreshOld() {
    const P = places['일제강점기'] || {};
    const a = $('nm-o1').value, b = $('nm-o2').value, c = $('nm-o3').value;
    fill($('nm-o1'), keys(P), a);
    fill($('nm-o2'), keys(P[a]), b);
    fill($('nm-o3'), (P[a] && P[a][b]) || [], c);
    // 동·정·리 추천: 알려진 묶음 이름
    const sug = (groups[[a, b, c].join(' ')] || []);
    $('nm-o4-list').innerHTML = sug.map((g) => `<option value="${App.escapeHTML(g.name)}">${App.escapeHTML(g.name)}${g.count ? ` (${g.count}장)` : ''}${g.alt ? ' · ' + App.escapeHTML(g.alt) : ''}</option>`).join('');
    $('nm-o4-hint').textContent = sug.length ? `알려진 묶음 ${sug.length}개 — 입력칸을 누르면 목록이 나옵니다.` : (c ? '이 지역의 묶음 이름은 아래 [지적아카이브에서 확인]으로 보고 입력하세요.' : '');
    const link = $('nm-archive');
    link.hidden = !(a && b && c);
    if (a && b && c) link.href = `${ARCHIVE}?depth1=${encodeURIComponent(a)}&depth2=${encodeURIComponent(b)}&depth3=${encodeURIComponent(c)}&arch_tp_id=12&serviceCode=1-1-3&formType=old`;
    preview();
  }
  function refreshNow() {
    const P = places['정부수립이후'] || {};
    const a = $('nm-n1').value, b = $('nm-n2').value, c = $('nm-n3').value;
    fill($('nm-n1'), keys(P), a);
    fill($('nm-n2'), keys(P[a]), b);
    fill($('nm-n3'), (P[a] && P[a][b]) || [], c);
    preview();
  }

  // 이름 만들기: 부·군_면·동_동·정·리 (같은 이름이 겹치면 한 번만, 쉼표는 ·)
  function makeName() {
    const parts = [];
    if ($('nm-with-sido').checked && $('nm-o1').value) parts.push($('nm-o1').value);
    for (const id of ['nm-o2', 'nm-o3']) if ($(id).value) parts.push($(id).value);
    const ri = $('nm-o4').value.trim();
    if (ri && !parts.includes(ri)) parts.push(ri);
    return parts.map((p) => p.replace(/[,，]\s*/g, '·').replace(/[\\/:*?"<>|\s]+/g, '')).filter(Boolean).join('_');
  }

  function preview() {
    const auto = makeName();
    const nameEl = $('nm-name');
    if (!nameEl.dataset.edited) nameEl.value = auto;
    const name = nameEl.value.trim() || '원도';
    const n = S.sheets.length;
    // 원래 파일 이름에 번호가 있고 빠진 번호가 있으면 '원래 번호 유지'를 권함
    const nos = S.sheets.map(App.origNo);
    const hasNos = n > 1 && nos.every((x) => x != null);
    const missing = [];
    if (hasNos) { const set = new Set(nos); for (let k = Math.min(...nos); k <= Math.max(...nos); k++) if (!set.has(k)) missing.push(k); }
    const keepBox = $('nm-keep-row');
    keepBox.hidden = !hasNos;
    $('nm-keep-hint').innerHTML = missing.length
      ? `<b class="warn">원래 번호에 빠진 번호가 있습니다 (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ' …' : ''}).</b> 순서대로 매기면 그 뒤 원도의 번호가 실제 도엽 번호와 어긋나므로 <b>원래 번호 유지</b>를 권합니다.`
      : '원래 파일 이름의 번호를 그대로 씁니다.';
    if (missing.length && !keepBox.dataset.touched) $('nm-keep').checked = true;
    const keep = hasNos && $('nm-keep').checked;
    const no = (s, i) => (keep ? App.origNo(s) : i);
    const rows = S.sheets.slice(0, 4).map((s, i) => `<tr><td>${i}</td><td><b>${App.escapeHTML(name)}_${no(s, i)}${s.ext.toLowerCase()}</b>${i === 0 ? ' <span class="tag">표지·배치도</span>' : ''}</td><td class="muted">${App.escapeHTML(s.originalName)}</td></tr>`);
    if (n > 5) rows.push(`<tr><td colspan="3" class="muted">… (${n - 5}장 더)</td></tr>`);
    if (n > 4) { const s = S.sheets[n - 1]; rows.push(`<tr><td>${n - 1}</td><td><b>${App.escapeHTML(name)}_${no(s, n - 1)}${s.ext.toLowerCase()}</b></td><td class="muted">${App.escapeHTML(s.originalName)}</td></tr>`); }
    $('nm-preview').innerHTML = n ? rows.join('') : '<tr><td class="muted">원도를 불러오면 여기에 새 이름이 보입니다.</td></tr>';
    $('nm-count').textContent = n ? `원도 ${n}장 → ${name}_${no(S.sheets[0], 0)} ~ ${name}_${no(S.sheets[n - 1], n - 1)}` : '';
    $('nm-folder-save').hidden = !(S.folder && S.folder.handle);
  }

  App.openNaming = async (opts = {}) => {
    await loadData();
    after = opts.after || null;
    const pl = S.place || {};
    const o = pl.old || {}, nw = pl.now || {};
    $('nm-o1').value = ''; fill($('nm-o1'), keys(places['일제강점기']), o.sido);
    refreshOld(); $('nm-o2').value = o.gun || ''; refreshOld(); $('nm-o3').value = o.myeon || ''; refreshOld();
    $('nm-o4').value = o.ri || '';
    fill($('nm-n1'), keys(places['정부수립이후']), nw.sido);
    refreshNow(); $('nm-n2').value = nw.gun || ''; refreshNow(); $('nm-n3').value = nw.dong || ''; refreshNow();
    $('nm-name').dataset.edited = pl.name && pl.name !== makeName() ? '1' : '';
    $('nm-name').value = pl.name || makeName();
    $('nm-keep-row').dataset.touched = pl.name ? '1' : '';
    $('nm-keep').checked = !!pl.keepNumbers;
    preview();
    $('naming-dialog').showModal();
  };

  function apply() {
    const name = $('nm-name').value.trim();
    if (!name) { App.toast('이름을 정하세요. 일제강점기 지명을 고르거나 직접 입력하면 됩니다.'); return false; }
    App.checkpoint();
    S.place = {
      name,
      keepNumbers: !$('nm-keep-row').hidden && $('nm-keep').checked,
      old: { sido: $('nm-o1').value, gun: $('nm-o2').value, myeon: $('nm-o3').value, ri: $('nm-o4').value.trim() },
      now: { sido: $('nm-n1').value, gun: $('nm-n2').value, dong: $('nm-n3').value },
    };
    S.project = name;
    App.logOp('rename');
    App.emit('change');
    const n = S.sheets.length;
    App.status(`파일 이름을 '${name}_${App.fileNo(S.sheets[0])} ~ ${name}_${App.fileNo(S.sheets[n - 1])}'으로 정했습니다. 이 번호가 도엽 번호의 기본값이 됩니다.`);
    return true;
  }

  function close() {
    $('naming-dialog').close();
    const fn = after; after = null;
    if (fn) setTimeout(fn, 50);
  }

  // 지명 문자열 (CSV·상태 표시용)
  App.placeText = (which) => {
    const p = S.place && S.place[which];
    if (!p) return '';
    return [p.sido, p.gun, p.myeon || p.dong, p.ri].filter(Boolean).join(' ');
  };

  App.initNaming = () => {
    for (const id of ['nm-o1', 'nm-o2', 'nm-o3']) $(id).addEventListener('change', () => {
      if (id === 'nm-o1') { $('nm-o2').value = ''; $('nm-o3').value = ''; }
      if (id === 'nm-o2') $('nm-o3').value = '';
      refreshOld();
    });
    for (const id of ['nm-n1', 'nm-n2', 'nm-n3']) $(id).addEventListener('change', () => {
      if (id === 'nm-n1') { $('nm-n2').value = ''; $('nm-n3').value = ''; }
      if (id === 'nm-n2') $('nm-n3').value = '';
      refreshNow();
    });
    $('nm-o4').addEventListener('input', preview);
    $('nm-keep').addEventListener('change', () => { $('nm-keep-row').dataset.touched = '1'; preview(); });
    $('nm-with-sido').addEventListener('change', preview);
    $('nm-name').addEventListener('input', () => { $('nm-name').dataset.edited = '1'; preview(); });
    $('nm-name-reset').addEventListener('click', () => { $('nm-name').dataset.edited = ''; preview(); });
    $('nm-sort').addEventListener('click', () => { App.sortByName(); preview(); });
    $('nm-apply').addEventListener('click', () => { if (apply()) close(); });
    $('nm-zip').addEventListener('click', async () => { if (apply()) { await App.downloadRenamed(); close(); } });
    $('nm-folder-save').addEventListener('click', async () => { if (apply()) { await App.saveRenamedToFolder(); close(); } });
    $('nm-cancel').addEventListener('click', close);
    $('btn-naming').addEventListener('click', () => App.openNaming());
  };
})(window.App);
