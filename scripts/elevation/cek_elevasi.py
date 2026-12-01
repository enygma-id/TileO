#!/usr/bin/env python3
"""Cek GeoTIFF DEM/DSM/DTM sebelum diunggah ke TileO (elevation group).

Pemakaian:
  python3 scripts/elevation/cek_elevasi.py FILE.tif [FILE2.tif ...]
  python3 scripts/elevation/cek_elevasi.py --crs EPSG:9470+3855 /mnt/e/DEMNas/Jawa/*.tif
  python3 scripts/elevation/cek_elevasi.py --stats --csv laporan.csv folder/*.tif

Hanya membaca file (gdalinfo); tidak ada yang diubah.
Kode akhir: 0 = semua siap, 1 = ada yang perlu diproses, 2 = ada yang tidak terbaca.
"""
import argparse, csv, json, math, os, subprocess, sys

def gdalinfo(path, stats):
    args = ['gdalinfo', '-json', '-norat', '-noct'] + (['-stats'] if stats else []) + [path]
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout).strip().splitlines()[-1] if (r.stderr or r.stdout).strip() else 'gdalinfo gagal')
    return json.loads(r.stdout)

def projjson(info):
    return (info.get('stac') or {}).get('proj:projjson') or (info.get('coordinateSystem') or {}).get('projjson')

def crs_summary(info):
    """(nama horizontal, kode, nama vertikal|None, satuan sumbu, elipsoidal-3D)"""
    pj = projjson(info)
    if not pj:
        return None
    horiz, vert = pj, None
    if pj.get('type') == 'CompoundCRS':
        comps = pj.get('components') or []
        horiz = comps[0] if comps else {}
        vert = next((c for c in comps if c.get('type') == 'VerticalCRS'), None)
    ident = horiz.get('id') or pj.get('id')
    code = f"{ident['authority']}:{ident['code']}" if ident else (f"EPSG:{info['stac']['proj:epsg']}" if (info.get('stac') or {}).get('proj:epsg') else 'tanpa kode')
    axes = (horiz.get('coordinate_system') or {}).get('axis') or []
    unit = axes[0].get('unit') if axes else None
    unit = unit if isinstance(unit, str) else (unit or {}).get('name', '?')
    ellipsoidal3d = horiz.get('type') == 'GeographicCRS' and len(axes) == 3
    return horiz.get('name', '?'), code, (vert or {}).get('name'), unit, ellipsoidal3d

def norm_unit(u):
    u = (u or '').strip().lower()
    if u in ('m', 'metre', 'meter', 'metres', 'meters'): return 'm'
    if u in ('ft', 'foot', 'feet', 'us survey foot', 'international foot'): return 'ft'
    return u or None

def analyse(path, args):
    rep = {'file': path, 'status': 'SIAP', 'problems': [], 'notes': [], 'fix': []}
    def problem(code, text, fix=None):
        rep['problems'].append(f'{code}: {text}')
        if fix and fix not in rep['fix']: rep['fix'].append(fix)
    q = f'"{path}"'
    try:
        info = gdalinfo(path, args.stats)
    except Exception as e:
        rep['status'] = 'TIDAK TERBACA'; rep['problems'].append(f'UNREADABLE: {e}'); return rep, None
    drv = info.get('driverShortName')
    if drv != 'GTiff':
        problem('UNSUPPORTED_DRIVER', f'format {drv}, bukan GeoTIFF', f'gdal_translate -of GTiff -co COMPRESS=DEFLATE -co TILED=YES {q} hasil.tif')
    files = info.get('files') or []
    if len(files) > 1:
        side = ', '.join(os.path.basename(f) for f in files[1:])
        problem('NOT_SELF_CONTAINED', f'bergantung pada file pendamping ({side})', f'gdal_translate -co COMPRESS=DEFLATE -co TILED=YES {q} hasil.tif   # menyatukan georef/mask ke satu file')
    bands = info.get('bands') or []
    rep['size'] = 'x'.join(map(str, info.get('size', ['?', '?'])))
    if len(bands) != 1:
        problem('BAND_COUNT', f'{len(bands)} band; elevasi harus 1 band', f'gdal_translate -b 1 {q} hasil.tif   # pastikan band 1 memang tinggi, bukan citra RGB')
    b = bands[0] if bands else {}
    rep['type'] = b.get('type', '?')
    if b.get('type') in ('Byte',) and len(bands) >= 3 or b.get('colorTable') or b.get('colorInterpretation') == 'Palette':
        problem('NOT_ELEVATION', 'kelihatannya citra/hillshade berwarna, bukan nilai tinggi', None)
    gt = info.get('geoTransform')
    if not gt:
        problem('MISSING_GEOREFERENCE', 'tidak ada koordinat (geotransform)', f'# cari file .tfw/.aux.xml atau koordinat sudut dari penyedia, lalu: gdal_translate -a_ullr ULX ULY LRX LRY -a_srs EPSG:xxxx {q} hasil.tif')
    elif gt[2] != 0 or gt[4] != 0 or gt[1] <= 0 or gt[5] >= 0:
        problem('NOT_NORTH_UP', 'grid berotasi / tidak north-up', f'gdalwarp -r bilinear -co COMPRESS=DEFLATE -co TILED=YES {q} hasil.tif')
    if gt:
        rep['pixel'] = f'{gt[1]:.10g} x {abs(gt[5]):.10g}'
    crs = crs_summary(info) if (info.get('coordinateSystem') or {}).get('wkt') else None
    if not crs:
        target = args.crs or 'EPSG:xxxx'
        guess = ''
        if gt and -180 <= gt[0] <= 360 and -90 <= gt[3] <= 90 and gt[1] < 1:
            guess = ' (koordinat berupa derajat -> CRS geografis, mis. EPSG:9470 SRGI2013 atau EPSG:4326 WGS84)'
        elif gt and abs(gt[0]) > 1000:
            guess = ' (koordinat berupa meter -> CRS proyeksi, mis. UTM EPSG:9488 / 32748)'
        problem('MISSING_CRS', 'tidak ada CRS' + guess, f'gdal_translate -a_srs {target} -co COMPRESS=DEFLATE -co TILED=YES -co PREDICTOR=3 {q} hasil.tif')
        rep['crs'] = '-'
    else:
        name, code, vert, axis_unit, ell3d = crs
        rep['crs'] = name + (f' + {vert}' if vert else '') + f' [{code}]' + (' (3D elipsoidal)' if ell3d else '')
        if gt and axis_unit and 'degree' in axis_unit and gt[1] >= 1:
            problem('SUSPECT_CRS', f'CRS derajat tetapi ukuran piksel {gt[1]} — kemungkinan CRS salah', None)
        if gt and axis_unit and 'metre' in axis_unit and abs(gt[0]) <= 360 and gt[1] < 0.01:
            problem('SUSPECT_CRS', 'CRS meter tetapi koordinat tampak derajat — kemungkinan CRS salah', None)
    nd = b.get('noDataValue')
    flags = (b.get('mask') or {}).get('flags') or []
    rep['nodata'] = 'NaN' if isinstance(nd, str) and nd.lower() == 'nan' else ('-' if nd is None else str(nd))
    rep['mask'] = ','.join(flags) or '-'
    if nd is None and 'PER_DATASET' not in flags and 'ALPHA' not in flags:
        rep['notes'].append('tidak ada NoData/mask: semua piksel dianggap valid')
        mn = (b.get('metadata') or {}).get('', {}).get('STATISTICS_MINIMUM') if args.stats else None
        if mn is not None and float(mn) <= -9999:
            problem('NODATA_UNDECLARED', f'nilai minimum {mn} kemungkinan NoData yang tidak dideklarasikan', f'gdal_edit.py -a_nodata {float(mn):g} {q}')
    unit = norm_unit(b.get('unit'))
    rep['unit'] = b.get('unit') or '-'
    if unit and unit not in ('m', 'ft'):
        problem('UNSUPPORTED_UNIT', f'satuan band "{b.get("unit")}" bukan m/ft', f'gdal_calc.py -A {q} --calc="A*0.01" --type=Float32 --NoDataValue=-9999 --outfile=hasil.tif && gdal_edit.py -units m hasil.tif   # contoh cm -> m')
    if not unit and not (crs and crs[2]):
        rep['notes'].append('satuan & referensi tinggi tidak tercatat -> isi manual di TileO, atau pakai CRS gabungan (mis. EPSG:9470+3855)')
    if crs and not crs[2] and not crs[4]:
        rep['notes'].append('tidak ada CRS vertikal -> Height reference & Vertical datum harus diisi manual')
    sc, off = b.get('scale', 1), b.get('offset', 0)
    if (sc, off) != (1, 0):
        rep['notes'].append(f'scale={sc} offset={off}: tinggi = nilai x scale + offset (semua file satu jenis harus sama)')
    if args.stats:
        md = (b.get('metadata') or {}).get('', {})
        if 'STATISTICS_MINIMUM' in md:
            lo, hi = float(md['STATISTICS_MINIMUM']) * sc + off, float(md['STATISTICS_MAXIMUM']) * sc + off
            rep['range'] = f'{lo:.2f}..{hi:.2f}'
            if hi > 9000 and unit != 'ft':
                problem('SUSPECT_VALUES', f'maksimum {hi:.0f} — mungkin satuan cm/dm atau NoData besar', None)
            if float(md.get('STATISTICS_VALID_PERCENT', 100)) == 0:
                problem('EMPTY_ELEVATION', 'tidak ada piksel valid', None)
    rep['cog'] = 'ya' if (info.get('metadata') or {}).get('IMAGE_STRUCTURE', {}).get('LAYOUT') == 'COG' else 'tidak'
    if rep['problems']:
        rep['status'] = 'PERLU PROSES'
    return rep, info

def group_checks(reps):
    """Pemeriksaan antar-file seperti rencana grup TileO (per satu jenis DEM/DSM/DTM)."""
    ok = [(r, i) for r, i in reps if i and i.get('geoTransform') and r['crs'] != '-']
    if len(ok) < 2: return []
    out = []
    ref_r, ref = ok[0]
    gt0 = ref['geoTransform']
    for r, i in ok[1:]:
        gt = i['geoTransform']
        name = os.path.basename(r['file'])
        if r['crs'] != ref_r['crs']:
            out.append(f'CRS_MISMATCH: {name} memakai {r["crs"]}, file pertama {ref_r["crs"]}')
            continue
        if not (math.isclose(gt[1], gt0[1], rel_tol=1e-9) and math.isclose(gt[5], gt0[5], rel_tol=1e-9)):
            out.append(f'RESOLUTION_MISMATCH: {name} piksel {gt[1]:.10g}, file pertama {gt0[1]:.10g}')
            continue
        col, row = (gt[0] - gt0[0]) / gt0[1], (gt[3] - gt0[3]) / gt0[5]
        fc, fr = abs(col - round(col)), abs(row - round(row))
        if fc > 1e-6 or fr > 1e-6:
            out.append(f'GRID_MISALIGNED: {name} bergeser {fc:.4f}/{fr:.4f} piksel dari grid file pertama')
        if r['type'] != ref_r['type']:
            out.append(f'DATA_TYPE_MISMATCH: {name} {r["type"]}, file pertama {ref_r["type"]}')
        b, b0 = i['bands'][0], ref['bands'][0]
        if (b.get('scale', 1), b.get('offset', 0)) != (b0.get('scale', 1), b0.get('offset', 0)):
            out.append(f'SCALE_OFFSET_MISMATCH: {name}')
        if norm_unit(b.get('unit')) != norm_unit(b0.get('unit')):
            out.append(f'UNIT_CONFLICT: {name} "{b.get("unit") or "-"}" vs "{b0.get("unit") or "-"}"')
        if r['nodata'] != ref_r['nodata']:
            out.append(f'INFO: NoData {name} ({r["nodata"]}) beda dengan file pertama ({ref_r["nodata"]}) — TileO tetap bisa, hasil memakai mask saja')
    # Perkiraan ukuran mosaik (batas default 4e9 piksel per jenis), dari file yang CRS-nya sama dengan file pertama.
    same = [(r, i) for r, i in ok if r['crs'] == ref_r['crs']]
    xs = [i['geoTransform'][0] for _, i in same] + [i['geoTransform'][0] + i['geoTransform'][1] * i['size'][0] for _, i in same]
    ys = [i['geoTransform'][3] for _, i in same] + [i['geoTransform'][3] + i['geoTransform'][5] * i['size'][1] for _, i in same]
    w, h = (max(xs) - min(xs)) / gt0[1], (max(ys) - min(ys)) / abs(gt0[5])
    note = f'Perkiraan mosaik: {w:,.0f} x {h:,.0f} = {w*h/1e9:.2f} miliar piksel'
    if w * h > 4e9: note += '  -> MOSAIC_TOO_LARGE (batas default 4 miliar); pecah per wilayah'
    elif w * h > 2e9: note += f'  (scratch publish sekitar {w * h * 10.4 / 1e9:.0f} GB; cek TILEO_MAX_SCRATCH_MB)'
    if len(reps) > 400: note += f'  -> {len(reps)} file melebihi batas default 400 file per grup'
    out.append(note)
    return out

def main():
    ap = argparse.ArgumentParser(description='Cek GeoTIFF elevasi untuk TileO (hanya baca).')
    ap.add_argument('files', nargs='+')
    ap.add_argument('--crs', help='CRS yang akan dipakai bila file tidak punya CRS, mis. EPSG:9470+3855')
    ap.add_argument('--stats', action='store_true', help='hitung min/max (lebih lambat, membuat .aux.xml kecuali GDAL_PAM_ENABLED=NO)')
    ap.add_argument('--csv', help='tulis ringkasan ke file CSV')
    ap.add_argument('--quiet', action='store_true', help='hanya tampilkan file yang bermasalah')
    args = ap.parse_args()
    os.environ.setdefault('GDAL_PAM_ENABLED', 'NO')  # jangan tulis .aux.xml di samping file sumber
    reps = [analyse(f, args) for f in args.files]
    for r, _ in reps:
        if args.quiet and r['status'] == 'SIAP': continue
        print(f"\n== {r['file']}  [{r['status']}]")
        for k in ('size', 'type', 'pixel', 'crs', 'nodata', 'mask', 'unit', 'range', 'cog'):
            if k in r: print(f'   {k:<7}: {r[k]}')
        for p in r['problems']: print(f'   ! {p}')
        for n in r['notes']: print(f'   - {n}')
        for fx in r['fix']: print(f'   > {fx}')
    gc = group_checks(reps)
    if gc:
        print('\n== Pemeriksaan antar-file (anggap semua file satu jenis)')
        for line in gc: print(f'   {line}')
    total = len(reps); ready = sum(r['status'] == 'SIAP' for r, _ in reps)
    group_problems = [line for line in gc if not line.startswith(('INFO', 'Perkiraan'))] + [line for line in gc if 'MOSAIC_TOO_LARGE' in line or 'melebihi batas' in line]
    print(f'\nRingkasan: {ready}/{total} file siap, {total - ready} perlu proses/tidak terbaca' + (f', {len(group_problems)} masalah antar-file.' if group_problems else '.'))
    if args.csv:
        with open(args.csv, 'w', newline='') as fh:
            w = csv.writer(fh); w.writerow(['file', 'status', 'crs', 'pixel', 'type', 'nodata', 'unit', 'range', 'masalah'])
            for r, _ in reps: w.writerow([r['file'], r['status'], r.get('crs'), r.get('pixel'), r.get('type'), r.get('nodata'), r.get('unit'), r.get('range', ''), ' | '.join(r['problems'])])
        print(f'CSV: {args.csv}')
    sys.exit(2 if any(r['status'] == 'TIDAK TERBACA' for r, _ in reps) else 1 if ready < total or group_problems else 0)

if __name__ == '__main__':
    main()
