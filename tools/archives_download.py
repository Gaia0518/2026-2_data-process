"""대구 지역 지적원도 내려받기 (국가기록원 지적아카이브 https://theme.archives.go.kr)

1) 지명 검색 결과 페이지를 저장 (한 쪽에 5건):
   https://theme.archives.go.kr/next/acreage/listKeywordSrch.do?page=N&keyword=<지명>&arch_tp_id=12
   (arch_tp_id=12: 지적원도)
2) python3 -I tools/archives_download.py LISTDIR OUTDIR [--plan] [--only=시가지,덕산정]
  LISTDIR: 검색 결과 페이지(html)들이 있는 폴더
  OUTDIR : 저장할 곳 (묶음별 하위 폴더 + 목록.csv)
  --plan : 내려받지 않고 목록·묶음 구성만 출력
중간에 끊겨도 다시 실행하면 이미 받은 파일은 건너뜀. 요청 사이 1초 쉼. 남은 디스크 5GB 미만이면 멈춤.
"""
import csv, glob, html, os, re, shutil, subprocess, sys, time

BASE = 'https://theme.archives.go.kr'


def curl(url, out, referer=None, tries=5):
    for i in range(tries):
        args = ['curl', '-sS', '--http1.1', '-m', '180', '-o', out, '-w', '%{http_code}', url]
        if referer:
            args[1:1] = ['-e', referer]
        r = subprocess.run(args, capture_output=True, text=True)
        if r.stdout.strip() == '200' and os.path.getsize(out) > 0:
            return True
        time.sleep(4 * (i + 1))
    return False


def parse_lists(listdir):
    items, seen = [], set()
    for f in sorted(glob.glob(os.path.join(listdir, '*.html'))):
        s = open(f, encoding='utf-8', errors='ignore').read()
        for row in re.findall(r'<tr.*?</tr>', s, flags=re.S):
            m = re.search(r'viewCadastreDetail\.do\?packid=(\d+)&amp;docid=(\d+)&amp;mngno=(\w+)', row)
            if not m or m.group(3) in seen:
                continue
            seen.add(m.group(3))
            text = html.unescape(re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', row))).strip()
            text = re.sub(r'^\d+\s+', '', text)
            title = text.split(' 생산기관')[0].strip()
            year = (re.search(r'생산년도\s*:\s*(\d{4})', text) or [None, ''])[1]
            items.append({'mngno': m.group(3), 'docid': m.group(2), 'packid': m.group(1), 'title': title, 'year': year})
    return items


def split_title(title):
    # "경상북도 대구부 대구면 동운정-012" → 묶음 "경상북도 대구부 대구면 동운정", 번호 "012"
    m = re.match(r'^(.*?)-(\d+)\s*(\[.*)?$', title)
    if m:
        return m.group(1).strip(), m.group(2)
    return title, ''


def safe(name):
    return re.sub(r'[\\/:*?"<>|]', '_', name).strip()[:120]


def main():
    listdir, outdir = sys.argv[1], sys.argv[2]
    plan = '--plan' in sys.argv
    # --only=덕산정,시가지 : '대구부 대구면 <이름>' 묶음만 (다른 지역의 '대구리'·'대구면' 제외)
    only = next((a.split('=', 1)[1].split(',') for a in sys.argv if a.startswith('--only=')), None)
    items = [it for it in parse_lists(listdir) if '대구부' in it['title']
             and (not only or any(re.search(r'대구부 대구면 [^(\-]*' + re.escape(o) + r'(\(|-|$)', it['title']) for o in only))]
    groups = {}
    for it in items:
        g, no = split_title(it['title'])
        it['group'], it['no'] = g, no
        groups.setdefault(g, []).append(it)
    print(f'대구 지적원도 {len(items)}건, 묶음 {len(groups)}개')
    if plan:
        for g, lst in sorted(groups.items()):
            print(f'  {len(lst):4d}  {g}')
        return
    os.makedirs(outdir, exist_ok=True)
    catalog = os.path.join(outdir, '목록.csv')
    done = {}
    if os.path.exists(catalog):
        for r in csv.DictReader(open(catalog, encoding='utf-8-sig')):
            done[r['관리번호']] = r
    rows = list(done.values())
    tmp = os.path.join(outdir, '.viewer.html')
    n = 0
    for it in items:
        if it['mngno'] in done:
            continue
        free = shutil.disk_usage(outdir).free / 1e9
        if free < 5:
            print(f'남은 디스크 {free:.1f}GB — 멈춤'); break
        gdir = os.path.join(outdir, safe(it['group']))
        os.makedirs(gdir, exist_ok=True)
        viewer = f"{BASE}/viewer/common/archWebViewer.do?singleData=Y&archiveEventId={it['docid']}"
        if not curl(viewer, tmp):
            print('FAIL viewer', it['mngno']); continue
        paths = list(dict.fromkeys(re.findall(r'archWebViewerStream\.do\?filePath=([^"&]+)', open(tmp, encoding='utf-8', errors='ignore').read())))
        time.sleep(1)
        for pi, p in enumerate(paths, 1):
            fname = f"{it['no'] or '000'}_{it['mngno']}" + (f'_p{pi}' if len(paths) > 1 else '') + '.jpg'
            out = os.path.join(gdir, fname)
            ok = os.path.exists(out) and os.path.getsize(out) > 0
            if not ok:
                ok = curl(f"{BASE}/viewer/common/archWebViewerStream.do?filePath={p}&pageInfo={pi}", out, viewer)
                time.sleep(1)
            if ok:
                rows.append({'관리번호': it['mngno'], '기록물ID': it['docid'], '제목': it['title'], '묶음': it['group'], '도엽번호': it['no'],
                             '생산년도': it['year'], '파일': os.path.relpath(out, outdir), '용량(KB)': round(os.path.getsize(out) / 1024)})
            else:
                print('FAIL img', it['mngno'], p)
        n += 1
        if n % 20 == 0:
            write(catalog, rows)
            print(f'{len(rows)}장 · 남은 디스크 {free:.1f}GB', flush=True)
    write(catalog, rows)
    print(f'완료: {len(rows)}장')


def write(path, rows):
    keys = ['관리번호', '기록물ID', '제목', '묶음', '도엽번호', '생산년도', '파일', '용량(KB)']
    rows = sorted(rows, key=lambda r: (r['묶음'], r['도엽번호'], r['파일']))
    with open(path, 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        w.writerows(rows)


if __name__ == '__main__':
    main()
