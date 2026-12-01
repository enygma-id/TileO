# Persiapan data elevasi (DEM/DSM/DTM) dengan CLI

Panduan ini menjelaskan cara memeriksa GeoTIFF elevasi sebelum diunggah ke TileO (**Elevation groups** atau job elevasi satu file). Dari hasil pemeriksaan itu Anda tahu apakah file perlu diproses, misalnya dengan `gdal_translate`, `gdal_edit.py` atau `gdalwarp`, dan perintah mana yang tepat. Semua langkahnya memakai command line.

Prinsip utamanya: **jangan memproses file yang tidak perlu diproses**, dan bila memang perlu, **pilih proses yang tidak mengubah nilai tinggi**. Resampling (`gdalwarp`) mengubah piksel, jadi pakai hanya bila memang tidak ada cara lain.

> **Bisa juga lewat UI.** Sebagian besar langkah di panduan ini bisa dikerjakan di konsol TileO tanpa CLI (lihat §0). CLI tetap berguna untuk ratusan file sekaligus, konversi tinggi dengan grid geoid (§5.8), dan pemeriksaan sebelum upload.

---

## 0. Melakukan persiapan di UI

1. Buka **Create tiles → DEM group**, isi nama grup, lalu pilih atau seret beberapa file `.tif`.
2. Setiap file diperiksa saat upload. Kotak **Data check** menampilkan jumlah file siap, file yang **perlu persiapan**, file yang ditolak, dan sebaran CRS.
3. File tanpa CRS tidak dibuang. Statusnya *Needs preparation*, dengan diagnosis origin, ukuran piksel, dan apakah koordinatnya tampak derajat atau meter. Klik **Assign CRS…** pada file itu, atau **Assign CRS to N files without one** untuk semua file sekaligus. Daftar CRS sudah disaring sesuai jenis koordinat, misalnya *SRGI2013 + EGM2008 (DEMNAS)*. Pilih CRS, lalu **Apply**. Server menjalankan `gdal_translate -a_srs`, memverifikasi bahwa checksum piksel tidak berubah, lalu memeriksa ulang file.
4. Tombol 🔧 di tiap file membuka panel **Prepare**:
   - **CRS action** (panel A): *Assign/Replace* label CRS, *Strip the vertical CRS only* (lossless), *Reproject to another CRS* (misalnya EPSG:3857), atau *Resample onto the grid of another file*.
   - **Resampling** (panel B), muncul untuk reproyeksi dan resample: Bilinear (disarankan untuk DEM), Cubic, Cubic spline, Lanczos, Average, Mode, Nearest (ada peringatan untuk DEM).
   - **NoData** (angka, `nan`, atau `none`) dan **Band** untuk file multi-band.
5. Bila sebuah jenis punya `CRS_MISMATCH`, `RESOLUTION_MISMATCH`, atau `GRID_MISALIGNED`, tombol **Unify CRS & grid…** di judul jenis itu menyiapkan semua file yang bermasalah sekaligus.
6. Setiap file mencatat riwayat persiapannya (*Prepared: … (pixels unchanged)*). File aslinya disimpan dan bisa dikembalikan lewat **Restore original**.
7. Setelah semua pemeriksaan lolos, klik **Publish group**. Untuk grup yang sudah terbit, gunakan:
   - **Revise** untuk menyalin grup menjadi draf baru (rev 2, rev 3, …), lalu menambah file, menyiapkan, atau mengubah urutan prioritasnya;
   - **Reprocess** untuk membangun ulang dengan file dan pengaturan yang sama.

   Versi lama tetap tersedia sampai Anda menghapusnya.

Proses yang setara dengan kode TileO:

| UI | Setara CLI | Mengubah piksel? |
| --- | --- | --- |
| Assign / Replace CRS | `gdal_translate -a_srs EPSG:…` (§5.4) | Tidak, dan diverifikasi checksum |
| Strip the vertical CRS | `gdal_translate -a_srs <CRS horizontal>` | Tidak, dan diverifikasi |
| NoData / Band | `gdal_translate -a_nodata …` / `-b n` (§5.2, §5.5) | Tidak, dan diverifikasi |
| Resample onto the grid of another file | `gdalwarp -t_srs … -tr … -te … -r …` (§5.9) | Ya |
| Reproject to another CRS | `gdalwarp -t_srs EPSG:… -r …` (§5.9) | Ya |

---

## 1. Alur singkat

```text
  analisa (hanya baca)  ──►  perbaiki metadata / grid  ──►  verifikasi  ──►  upload ke TileO
  cek_elevasi.py              gdal_translate / gdal_edit     checksum,         satu grup per wilayah,
  gdalinfo                    gdalwarp (bila terpaksa)       cek_elevasi.py    satu jenis per CRS
```

| Langkah | Alat | Mengubah piksel? |
| --- | --- | --- |
| Analisa | `gdalinfo`, `gdalsrsinfo`, `scripts/elevation/cek_elevasi.py` | Tidak |
| Memberi atau mengganti label CRS, NoData, satuan | `gdal_translate -a_srs/-a_nodata`, `gdal_edit.py` | Tidak |
| Mengubah format, kompresi, tipe data | `gdal_translate -of/-co/-ot` | Tidak (kecuali `-ot` ke tipe yang lebih sempit) |
| Reproyeksi, samakan resolusi, rapikan grid | `gdalwarp` | **Ya**, ada resampling |
| Konversi tinggi elipsoid ↔ orthometrik, ganti satuan | `gdalwarp` dengan CRS vertikal, `gdal_calc.py` | **Ya**, nilai tinggi berubah |

Alat yang dibutuhkan adalah GDAL ≥ 3.6 (`gdalinfo --version`) dan Python 3. Di Windows, jalankan lewat WSL, OSGeo4W Shell, atau QGIS Shell. Drive Windows di WSL ada di `/mnt/<huruf>`. Bila `/mnt/e` kosong, mount dulu dengan `sudo mount -t drvfs E: /mnt/e`.

---

## 2. Analisa manual dengan `gdalinfo`

```sh
gdalinfo file.tif                 # ringkasan
gdalinfo -stats file.tif          # + min/max/mean (menulis file.tif.aux.xml)
GDAL_PAM_ENABLED=NO gdalinfo -stats file.tif   # sama, tanpa menulis .aux.xml
gdalinfo -json file.tif           # untuk skrip
gdalsrsinfo -o wkt2 file.tif      # CRS lengkap
```

Bagian yang perlu dibaca:

| Baris di `gdalinfo` | Yang dicari | Tanda masalah |
| --- | --- | --- |
| `Driver: GTiff/GeoTIFF` | Harus GTiff | `AAIGrid`, `HFA`, `netCDF`, `EHdr` → konversi ke GeoTIFF |
| `Files:` | Hanya satu file | Ada `.tfw`, `.aux.xml`, `.ovr` atau `.msk` → georeferensi/mask ada di file pendamping |
| `Coordinate System is:` | Ada blok CRS | **Tidak ada** → `MISSING_CRS` |
| `COMPOUNDCRS[... VERTCRS[...]]` | CRS horizontal + vertikal | Tanpa `VERTCRS` → satuan dan referensi tinggi harus diisi manual |
| `Origin` / `Pixel Size` | Satuan sesuai CRS | Pixel `0.000075` (derajat) tetapi CRS UTM/meter → **label CRS salah** |
| `Pixel Size = (x,-y)` | x positif, y negatif | Ada nilai rotasi atau y positif → `NOT_NORTH_UP` |
| `Band 1 ... Type=` | `Float32`, `Int16` dll., 1 band | 3–4 band `Byte` → citra atau hillshade, **bukan** nilai tinggi |
| `NoData Value=` | Nilai kosong dideklarasikan | Tidak ada, padahal statistik `Minimum=-32767` atau `-9999` → NoData tidak tercatat |
| `Unit Type:` | `m`/`metre` atau `ft` | `cm`, `dm` atau kosong → periksa nilai, deklarasikan atau konversi |
| `Offset:` / `Scale:` | Biasanya 0 dan 1 | Nilai lain → tinggi = nilai × scale + offset |
| `LAYOUT=COG` | Opsional | Bukan masalah. TileO selalu membuat COG baru |

Contoh nyata DEMNAS yang **tidak** punya CRS (hasil GMT/NetCDF):

```text
Driver: GTiff/GeoTIFF
Size is 3333, 3333
Origin = (105.500000000000000,-6.500000000000000)        ← derajat, tetapi…
Pixel Size = (0.000075007500750,-0.000075007500750)
Metadata:
  NC_GLOBAL#history=grdmath global.grd diff.grd ADD = final_topo.grd
Corner Coordinates:                                       ← …tidak ada "Coordinate System is:"
Band 1 Block=3333x1 Type=Float32, ColorInterp=Gray
  NoData Value=nan
```

---

## 3. Analisa otomatis banyak file: `cek_elevasi.py`

Skrip `scripts/elevation/cek_elevasi.py` **hanya membaca** file. Untuk tiap file, skrip mencetak status, masalah dengan kode yang sama seperti pesan TileO, dan perintah perbaikan yang disarankan. Bila diberi lebih dari satu file, skrip juga menjalankan pemeriksaan antar-file seperti rencana grup TileO: CRS, resolusi, keselarasan grid, tipe data, NoData, dan perkiraan ukuran mosaik.

```sh
# Satu file
python3 scripts/elevation/cek_elevasi.py /mnt/e/DEMNas/Jawa/DEMNAS_1109-23_v1.0.tif

# Satu folder; tampilkan yang bermasalah saja; simpan CSV
python3 scripts/elevation/cek_elevasi.py --quiet --csv laporan.csv /mnt/e/DEMNas/Jawa/*.tif

# Tambah statistik min/max (lebih lambat, mendeteksi NoData tak tercatat & satuan aneh)
python3 scripts/elevation/cek_elevasi.py --stats --crs EPSG:9470+3855 /mnt/e/DEMNas/Jawa/DEMNAS_11*.tif
```

Arti status:

| Status | Arti |
| --- | --- |
| `SIAP` | File bisa diunggah apa adanya. Baca catatan (`-`), mungkin ada isian yang harus dilengkapi di TileO |
| `PERLU PROSES` | Ada masalah (`!`) dengan saran perintah (`>`) |
| `TIDAK TERBACA` | GDAL tidak bisa membuka file |

Kode keluar skrip: `0` berarti semua siap, `1` berarti ada yang perlu diproses atau ada masalah antar-file, `2` berarti ada file yang tidak terbaca. Kode ini bisa dipakai di skrip lain.

Pemeriksaan antar-file menganggap **semua file yang diberikan termasuk satu jenis** (misalnya semua DTM). Jalankan terpisah untuk DSM dan DTM.

### Contoh hasil: 279 tile DEMNAS Jawa

```text
crs    : 252 file tanpa CRS, 26 file "WGS 84 [EPSG:4326]", 1 file "WGS 84 / UTM zone 49S"
pixel  : semua 0.000075007500750 (≈ 8 m), Float32, grid selaras
nodata : 254 file NaN, 25 file tanpa NoData (laut bernilai 0)
! SUSPECT_CRS: DEMNAS_1608-41_v1.0.tif — CRS meter tetapi koordinat derajat
Perkiraan mosaik seluruh Jawa: 86,658 x 33,330 = 2.89 miliar piksel -> MOSAIC_TOO_LARGE
```

Kesimpulannya:
1. CRS **semua** file harus diberi ulang ke satu CRS yang sama. Ini termasuk 26 file yang sudah berlabel EPSG:4326 dan satu file yang salah label UTM. Kalau dibiarkan bercampur, grup akan menolak dengan `CRS_MISMATCH`.
2. Perbedaan NoData (NaN vs tidak ada) **tidak perlu diproses**. TileO tetap bisa menggabungkannya, dan hasilnya memakai mask internal.
3. Seluruh Jawa terlalu besar untuk satu grup, jadi harus dipecah per wilayah (lihat §6).

---

## 4. Pohon keputusan

```text
Bisa dibuka gdalinfo?
 ├─ tidak → file rusak / bukan raster. Unduh ulang.
 └─ ya
    Driver GTiff?            tidak → §5.1 konversi ke GeoTIFF
    1 band numerik?          tidak → §5.2 (RGB/hillshade bukan data tinggi)
    Ada georeferensi?        tidak → §5.3 (.tfw / koordinat sudut)
    North-up?                tidak → §5.9 gdalwarp
    Ada CRS?                 tidak → §5.4 beri CRS (gdal_translate -a_srs)
    CRS cocok dengan koordinat?  tidak → §5.4 ganti label CRS (BUKAN gdalwarp)
    Semua file satu jenis CRS-nya sama?        tidak → §5.4 (label) atau §5.9 (reproyeksi sungguhan)
    Resolusi & grid sama?                      tidak → §5.9 gdalwarp -tr -tap
    Tipe data / scale-offset sama?             tidak → §5.7
    NoData tercatat dengan benar?              tidak → §5.5
    Satuan m/ft & referensi tinggi diketahui?  tidak → §5.6 / §5.8
 → SIAP. Upload.
```

---

## 5. Resep perbaikan

Gunakan opsi pembuatan GeoTIFF yang sama di semua resep:

```sh
CO="-co COMPRESS=DEFLATE -co PREDICTOR=3 -co TILED=YES -co BIGTIFF=IF_SAFER"
# PREDICTOR=3 untuk Float32/Float64; untuk Int16/UInt16 pakai PREDICTOR=2
```

### 5.1 Bukan GeoTIFF (ASC, IMG, NetCDF, BIL, XYZ)

```sh
gdal_translate $CO input.asc hasil.tif
gdal_translate $CO NETCDF:"input.nc":z hasil.tif         # NetCDF: sebut variabelnya
gdal_translate $CO -a_srs EPSG:9488 input.xyz hasil.tif  # XYZ biasanya tanpa CRS
```

### 5.2 Lebih dari satu band, atau berupa citra

Data tinggi selalu satu band numerik. Bila filenya RGB atau hillshade (3–4 band `Byte`), file itu **bukan** DEM, dan memilih band pertama tidak menghasilkan data tinggi. Mintalah data aslinya. Bila memang multi-band dan tinggi ada di band tertentu:

```sh
gdal_translate $CO -b 1 input.tif hasil.tif
```

### 5.3 Georeferensi di file pendamping (`.tfw`, `.aux.xml`) atau tidak ada

`gdal_translate` membaca file pendamping lalu menulis semuanya ke dalam satu GeoTIFF:

```sh
gdal_translate $CO -a_srs EPSG:9488 input.tif hasil.tif   # .tfw tidak menyimpan CRS → beri -a_srs
```

Bila tidak ada georeferensi sama sekali tetapi koordinat sudutnya diketahui dari penyedia:

```sh
gdal_translate $CO -a_srs EPSG:9488 -a_ullr <ULX> <ULY> <LRX> <LRY> input.tif hasil.tif
```

### 5.4 CRS tidak ada atau salah label (`MISSING_CRS`, `SUSPECT_CRS`, `CRS_MISMATCH`)

Bila koordinat di file **sudah benar** dan hanya labelnya yang hilang atau salah, beri label dengan `-a_srs`. Cara ini **tidak mengubah piksel** maupun koordinat.

```sh
# Ke file baru (sumber tetap utuh) — disarankan
gdal_translate $CO -a_srs EPSG:9470+3855 input.tif hasil.tif

# Langsung di file (cepat, mengubah file asli — buat cadangan dulu)
gdal_edit.py -a_srs EPSG:9470+3855 input.tif
```

Cara memilih CRS:

| Koordinat `Origin` | Kemungkinan CRS | Kode |
| --- | --- | --- |
| Derajat (mis. `105.5, -6.5`), data BIG/Indonesia terbaru | SRGI2013 geografis | `EPSG:9470` |
| Derajat, data global atau lama | WGS 84 | `EPSG:4326` |
| Meter (mis. `600000, 9300000`), Indonesia | SRGI2013 / UTM 46N–54S | `EPSG:9476`–`9494` (mis. 48S = `9488`) |
| Meter, data lama | WGS 84 / UTM | `EPSG:32748` (48S), `32749` (49S), … |

Tambahkan **CRS vertikal** bila diketahui. Dengan begitu TileO langsung tahu satuan, referensi tinggi dan datum, dan Anda tidak perlu mengisinya manual:

| Tinggi data | Tambahkan | Contoh lengkap |
| --- | --- | --- |
| Orthometrik EGM2008 (DEMNAS) | `+3855` | `EPSG:9470+3855` |
| Orthometrik INAGeoid2020 | CRS gabungan resmi | `EPSG:9529` (SRGI2013 + INAGeoid2020 v1) |
| Orthometrik EGM96 | `+5773` | `EPSG:4326+5773` |
| Elipsoid (GNSS, sebagian LiDAR) | CRS 3D | `EPSG:9469` (SRGI2013 3D), `EPSG:4979` (WGS 84 3D) |

Untuk memeriksa sebuah kode sebelum dipakai, jalankan `projinfo EPSG:9470+3855` atau `gdalsrsinfo EPSG:9529`.

**Jangan** memakai `gdalwarp -s_srs A -t_srs B` hanya untuk mengganti label. `gdalwarp` memindahkan dan me-resample piksel. Pakai `gdalwarp` hanya bila data memang harus dipindah ke CRS lain (§5.9).

Di dalam satu grup, semua file satu jenis harus memakai CRS horizontal yang **sama**. SRGI2013 dan WGS 84 dianggap berbeda walaupun selisihnya hanya sentimeter. Pilih salah satu, lalu beri label yang sama ke semua file.

### 5.5 NoData

```sh
# NoData ada tetapi tidak tercatat (mis. -32767)
gdal_edit.py -a_nodata -32767 input.tif
gdal_translate $CO -a_nodata -32767 input.tif hasil.tif      # versi file baru

# Menyeragamkan NoData antar-file (opsional; TileO tetap bisa tanpa ini)
gdalwarp -srcnodata -32767 -dstnodata nan -ot Float32 $CO input.tif hasil.tif
```

Jangan menjadikan `0` sebagai NoData pada data pesisir. Laut atau pantai yang memang bernilai 0 m akan ikut hilang.

### 5.6 Satuan tinggi

```sh
# Nilai sudah meter, hanya label satuan yang kosong
gdal_edit.py -units m input.tif

# Nilai dalam cm → meter
gdal_calc.py -A input.tif --calc="A*0.01" --type=Float32 --NoDataValue=-9999 --outfile=hasil.tif
gdal_edit.py -units m hasil.tif

# Nilai dalam kaki → meter
gdal_calc.py -A input.tif --calc="A*0.3048" --type=Float32 --NoDataValue=-9999 --outfile=hasil.tif
```

Tanda satuan bukan meter: maksimum di atas 9.000 untuk daratan Indonesia (`--stats`), atau nilai yang terlalu kecil di pegunungan.

### 5.7 Tipe data atau scale/offset berbeda (`DATA_TYPE_MISMATCH`, `SCALE_OFFSET_MISMATCH`)

```sh
gdal_translate $CO -ot Float32 input_int16.tif hasil.tif               # Int16 → Float32, nilai sama
gdal_translate $CO -ot Float32 -unscale input_scaled.tif hasil.tif     # terapkan scale/offset ke nilai
```

### 5.8 Tinggi elipsoid ↔ orthometrik (mengubah nilai)

Hanya lakukan bila memang perlu. Misalnya, satu grup tidak boleh mencampur tinggi elipsoid dengan orthometrik. Konversi butuh grid geoid:

```sh
# EGM2008: grid diunduh otomatis dari CDN PROJ
PROJ_NETWORK=ON gdalwarp -s_srs EPSG:9469 -t_srs EPSG:9470+3855 -r bilinear $CO lidar_elipsoid.tif hasil_orthometrik.tif

# INAGeoid2020 (SRGI2013 + INAGeoid2020 v1): grid INAGEOID2020v1.gtx tidak ada di CDN PROJ.
# Unduh dari BIG, taruh di folder data PROJ (lihat `projinfo --searchpaths`), lalu:
gdalwarp -s_srs EPSG:9469 -t_srs EPSG:9529 -r bilinear $CO lidar_elipsoid.tif hasil_inageoid.tif
```

Untuk memastikan grid geoid benar-benar dipakai, jalankan `projinfo -s EPSG:9469 -t EPSG:9470+3855 -o PROJ -q`. Output harus berisi `vgridshift`.

### 5.9 Reproyeksi, resolusi atau grid berbeda (`CRS_MISMATCH`, `RESOLUTION_MISMATCH`, `GRID_MISALIGNED`, `NOT_NORTH_UP`)

Ini satu-satunya kasus yang **wajib** resampling. Samakan semua file ke satu grid bersama memakai `-tr` (resolusi) dan `-tap` (sejajarkan ke kelipatan resolusi), supaya tile-tile tersebut bisa digabung tanpa celah:

```sh
gdalwarp -t_srs EPSG:9488 -tr 8 8 -tap -r bilinear -dstnodata nan -ot Float32 $CO input.tif hasil.tif
```

| `-r` | Pakai untuk |
| --- | --- |
| `bilinear` | DTM/DEM halus (pilihan aman) |
| `cubic` | DTM yang sangat halus; bisa menimbulkan sedikit overshoot |
| `near` | DSM dengan tepi bangunan tajam, atau bila nilai asli harus dipertahankan |
| `average` | Memperkecil resolusi (downsampling) |

Bila resolusinya sudah sama dan grid hanya bergeser sebagian piksel, gunakan `-tap` dengan resolusi aslinya. `GRID_MISALIGNED` di TileO berarti sebuah file bergeser kurang dari satu piksel terhadap file pertama.

---

## 6. Proses massal (batch)

### 6.1 Memberi CRS ke banyak file: `beri_crs.sh`

`scripts/elevation/beri_crs.sh` menjalankan `gdal_translate -a_srs` untuk setiap `.tif` di sebuah folder dan menulis hasilnya ke folder lain. Sumbernya tidak diubah. Setiap hasil diverifikasi dengan **checksum piksel** (`gdalinfo -checksum`). Hasil hanya disimpan bila checksum-nya sama dengan sumber. Bila dijalankan ulang, file yang sudah ada dilewati, sehingga aman dilanjutkan setelah terputus.

```sh
bash scripts/elevation/beri_crs.sh EPSG:9470+3855 /mnt/e/DEMNas/Jawa /mnt/e/DEMNas/Jawa_crs
# → /mnt/e/DEMNas/Jawa_crs/_log.csv berisi file,status,checksum_sumber,checksum_hasil
```

Opsi `-a_srs` menggantikan CRS yang sudah ada, jadi file yang salah label (misalnya `DEMNAS_1608-41` berlabel UTM 49S) dan file berlabel EPSG:4326 ikut diseragamkan.

Alternatif lebih cepat yang langsung mengubah file asli (buat cadangan dulu):

```sh
for f in /mnt/e/DEMNas/Jawa/DEMNAS_*.tif; do gdal_edit.py -a_srs EPSG:9470+3855 "$f"; done
```

### 6.2 Proses lain secara massal

Pola yang sama berlaku untuk perintah lain. Tulis hasilnya ke folder baru, lalu periksa ulang:

```sh
mkdir -p hasil
for f in sumber/*.tif; do
  gdalwarp -q -t_srs EPSG:9488 -tr 8 8 -tap -r bilinear -dstnodata nan -ot Float32 $CO "$f" "hasil/$(basename "$f")"
done
python3 scripts/elevation/cek_elevasi.py --quiet hasil/*.tif
```

Untuk ratusan file di mesin multi-core, jalankan paralel dengan `xargs`:

```sh
ls sumber/*.tif | xargs -P 4 -I{} sh -c 'gdal_translate -q -a_srs EPSG:9470+3855 '"$CO"' "{}" "hasil/$(basename "{}")"'
```

### 6.3 Satu grup atau beberapa grup

Batas default satu grup TileO:
- **400 file** (`TILEO_ELEVATION_GROUP_MAX_FILES`, bisa dinaikkan sampai 5.000);
- **4 miliar piksel** per jenis (`TILEO_ELEVATION_GROUP_MAX_PIXELS`), dihitung dari kotak pembatas seluruh file, **termasuk celah kosong** di antaranya;
- ruang scratch untuk pemrosesan (`TILEO_MAX_SCRATCH_MB`).

Seluruh Jawa (279 tile, sekitar 2,9 miliar piksel) muat dalam satu grup, asalkan ruang scratch cukup (perkiraan sekitar 30 GB; `TILEO_MAX_SCRATCH_MB`, default 32 GB). Memecah per wilayah tetap berguna agar publish dan revisi lebih cepat. `cek_elevasi.py` mencetak perkiraan ukuran mosaik untuk sekumpulan file. Untuk DEMNAS, cara memecah yang mudah adalah menurut dua digit pertama nomor lembar (strip bujur 1,5°):

| Prefix | File | Bujur | Perkiraan piksel |
| --- | --- | --- | --- |
| `DEMNAS_11*` | 26 | 105,0–106,5° BT | 0,60 miliar |
| `DEMNAS_12*` | 45 | 106,5–108,0° | 0,67 miliar |
| `DEMNAS_13*` | 40 | 108,0–109,5° | 0,60 miliar |
| `DEMNAS_14*` | 44 | 109,5–111,0° | 0,80 miliar |
| `DEMNAS_15*` | 46 | 111,0–112,5° | 0,60 miliar |
| `DEMNAS_16*` | 46 | 112,5–114,0° | 0,87 miliar |
| `DEMNAS_17*` | 23 | 114,0–115,5° | 0,60 miliar |
| `DEMNAS_18*` | 9 | 115,5–116,5° | 0,18 miliar |

Setiap kelompok di atas menjadi satu grup. Contoh pemeriksaan satu kelompok:

```sh
python3 scripts/elevation/cek_elevasi.py --quiet /mnt/e/DEMNas/Jawa_crs/DEMNAS_12*.tif
```

---

## 7. Verifikasi setelah diproses

```sh
# 1. Nilai piksel tidak berubah (untuk proses label/format saja)
gdalinfo -checksum sumber.tif | grep Checksum
gdalinfo -checksum hasil.tif  | grep Checksum          # harus sama

# 2. Perbandingan lengkap, abaikan CRS & metadata yang memang sengaja diubah
gdalcompare.py -skip_srs -skip_metadata -skip_binary sumber.tif hasil.tif
#    → "Differences Found: 0" berarti piksel, ukuran dan geotransform identik.
#      Bila ada piksel beda, muncul "Pixels Differing: N" dan "Maximum Pixel Difference".

# 3. CRS dan metadata
gdalinfo hasil.tif | sed -n '/Coordinate System/,/^Data axis/p' | head -5

# 4. Siap untuk TileO?
python3 scripts/elevation/cek_elevasi.py --stats hasil/*.tif
```

Setelah `gdalwarp` atau `gdal_calc.py`, checksum **pasti** berbeda. Bandingkan statistik `--stats` (min, max, mean) dan lihat hasilnya secara visual di QGIS.

---

## 8. Daftar periksa sebelum upload

- [ ] Satu band numerik, GeoTIFF mandiri tanpa file pendamping
- [ ] CRS ada dan cocok dengan koordinat (derajat ↔ geografis, meter ↔ proyeksi)
- [ ] Semua file **satu jenis** (DEM/DSM/DTM) memakai CRS horizontal, resolusi dan grid yang sama
- [ ] Tipe data dan scale/offset sama untuk semua file satu jenis
- [ ] NoData tercatat (atau memang tidak ada piksel kosong)
- [ ] Satuan tinggi m/ft dan referensi tinggi diketahui, lewat CRS gabungan atau diisi di TileO
- [ ] Satu grup ≤ 400 file dan ≤ 4 miliar piksel per jenis (`cek_elevasi.py` menghitungnya)
- [ ] `cek_elevasi.py` menyatakan `SIAP` tanpa masalah antar-file

---

## 9. Kode pesan TileO dan resepnya

| Kode TileO | Arti | Resep |
| --- | --- | --- |
| `NOT_GEOTIFF`, `UNSUPPORTED_DRIVER` | Bukan TIFF/GeoTIFF | §5.1 |
| `UNREADABLE_GEOTIFF` | GDAL gagal membaca | Unduh ulang; cek `gdalinfo` |
| `NOT_SELF_CONTAINED` | Bergantung pada file pendamping | §5.3 |
| `BAND_COUNT`, `UNSUPPORTED_ELEVATION` | Bukan 1 band numerik, atau berpalet | §5.2 |
| `MISSING_GEOREFERENCE` | Tidak ada geotransform | §5.3 |
| `NOT_NORTH_UP` | Grid berotasi | §5.9 |
| `MISSING_CRS` | Tidak ada CRS | §5.4 |
| `MISSING_EXTENT` | CRS tidak bisa diubah ke WGS84 | CRS salah atau rusak, §5.4 |
| `CRS_MISMATCH` | CRS berbeda dalam satu jenis | §5.4 (label) / §5.9 (reproyeksi) |
| `RESOLUTION_MISMATCH`, `GRID_MISALIGNED` | Resolusi atau grid berbeda | §5.9 |
| `DATA_TYPE_MISMATCH`, `SCALE_OFFSET_MISMATCH` | Tipe atau skala berbeda | §5.7 |
| `UNIT_CONFLICT`, `UNSUPPORTED_UNIT`, `UNIT_REQUIRED` | Satuan berbeda, tidak didukung atau tidak ada | §5.6, atau isi **Unit** di TileO |
| `HEIGHT_REFERENCE_REQUIRED`, `VERTICAL_DATUM_REQUIRED` | Referensi tinggi atau datum tidak tercatat | CRS gabungan (§5.4), atau isi di TileO |
| `*_CONFLICT` | Isian di TileO bertentangan dengan metadata file | Samakan isian, atau perbaiki metadata file |
| `MOSAIC_TOO_LARGE`, `SCRATCH_LIMIT` | Grup terlalu besar | §6.3 |
| `EMPTY_ELEVATION` | Tidak ada piksel valid | Periksa NoData (§5.5) |
