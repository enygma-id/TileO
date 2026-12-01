# Audit kehilangan fitur GeoJSON — 9 November 2026

## Kesimpulan

Job `c042280b-1477-491d-b764-982b33e50bc3` kehilangan **17 dari 37 bangunan (45,95%)** meskipun menggunakan Preserve. Penyebabnya adalah opsi pembacaan paralel Tippecanoe `-P` pada FeatureCollection yang diformat ke banyak baris. Pemotongan input di batas baris memutus struktur JSON; Tippecanoe melanjutkan dengan sebagian fitur dan keluar dengan kode 0.

## Bukti input dan output asli

- Input sampel: `samples/TileO-Samples-01/data/footprints.geojson`.
- SHA-256 sampel dan upload `data/input/c042280b-1477-491d-b764-982b33e50bc3.geojson` identik: `66e0438121fd668bbc9e37d4f0db490a1f8972025dd0224a83aebb68173506b4`. Cocok dengan manifest sampel.
- Input valid ketika dibaca dengan JSON parser dan GDAL: 37 Polygon, EPSG:4326.
- Pengaturan job asli: zoom 0–16, Preserve, Auto, semua atribut, batch off, normalisasi direct.
- Output asli: `data/output/c042280b-1477-491d-b764-982b33e50bc3-1.mbtiles`. Decode seluruh tile pada zoom 16 menghasilkan 20 fitur dengan 20 nilai properti `id` unik. Sampel ini seluruhnya berada dalam satu tile zoom 16, sehingga angka tersebut bukan hitungan parsial dari satu bagian dataset.
- Log: `data/logs/c042280b-1477-491d-b764-982b33e50bc3-1.log` memuat `Found ] at top level`, `Reached EOF without all containers being closed`, kemudian `20 features` dan `Exit: 0`.
- ID bangunan yang hilang: `921294`, `921295`, `921298`, `921300`, `921301`, `998984`, `998985`, `998986`, `998990`, `998991`, `998992`, `998993`, `998994`, `998995`, `998996`, `1000481`, `1000858`.

## Akar masalah dan celah validasi

`planVectorNormalization()` memilih jalur direct untuk WGS84 GeoJSON yang mempunyai properti `id`, untuk menghindari penggantian nama properti oleh GDAL. Jalur tersebut meneruskan FeatureCollection asli ke Tippecanoe. Sebelumnya `tippecanoeArgs()` selalu memasang `-P`, yang membutuhkan record fitur mandiri pada setiap baris. Input sampel mempunyai geometri, properti, dan metadata koleksi yang melintasi banyak baris.

`run()` menganggap exit 0 sebagai sukses. `validate()` memeriksa integritas SQLite, metadata, rentang zoom, serta payload sampel; tidak membandingkan kelengkapan fitur dengan input. Itulah sebabnya hasil parsial tetap berstatus `SUCCEEDED` dan `validation.passed`. `tileFeatureCount` berasal dari metadata, bukan audit identitas fitur terhadap sumber. Celah validasi umum ini belum diubah oleh perbaikan yang dibatasi pada pemilihan mode baca.

Reproduksi memakai image lokal `tileo-release:0.1.0-candidate` (`9d06592c23fe`), Tippecanoe v2.79.0: opsi tiling sama dengan job asli, dengan dan tanpa `-P`. Pembacaan paralel kembali mencatat error parsing dan menghasilkan fitur parsial; jumlahnya dapat berubah mengikuti jumlah thread/batas potongan. Pembacaan serial membaca seluruh 37 fitur tanpa error parsing.

## Perbaikan dan verifikasi

- `src/vector.ts`: `-P` hanya dipasang untuk input `.geojsonl`. FeatureCollection `.geojson`/`.json` dibaca serial. Jalur file normalisasi GeoJSONL tetap mendukung pembacaan paralel; jalur stdin tetap tanpa `-P`.
- `src/tests/footprints.test.ts`: uji aturan pemilihan mode baca, ditambah regresi pada sampel asli untuk direct, batch file, dan batch stream. Setiap jalur wajib menghasilkan 37 bangunan unik di zoom 16, mempertahankan semua atribut, serta mempertahankan batas poligon dalam toleransi kuantisasi grid MVT. Perbandingan batas dilakukan dua arah; titik kolinear boleh dihapus selama batas tetap sesuai.
- Build TypeScript/esbuild lulus.
- Pengujian lokal terkait vector: 31 lulus, 4 integrasi dilewati karena native tools tidak tersedia di host Windows.
- Integrasi di container dengan GDAL/Tippecanoe: **14 lulus, 0 gagal, 0 dilewati**, mencakup regresi footprints dan adapter GeoJSON terproyeksi/GPKG/FlatGeobuf/Shapefile/KML serta preservasi atribut `id`.
- `git diff --check` lulus.

## Hasil untuk diperiksa

Hasil uji dan hasil pipeline baru disimpan terpisah di `artifacts/geojson-audit/`. File `footprints-preserve-fixed.mbtiles` dibuat melalui fungsi `inspect()` dan `vector()` yang telah diperbaiki, dengan pengaturan zoom/Preserve/Auto yang sama dengan job asli. Metadata dan log tersedia sebagai `fixed-pipeline.json` dan `fixed-pipeline.log`.

Output job lama dan database job tidak diganti. Worker yang sudah berjalan perlu dimulai ulang dengan build baru, lalu job perlu diproses ulang. Image Docker yang sudah ada juga belum dibangun ulang.

Jumlah 37 dibuktikan pada zoom maksimum 16. Pada zoom rendah, poligon sangat kecil masih dapat menghilang atau berubah akibat grid tile meskipun Preserve; perbaikan ini mengatasi kehilangan saat parsing, bukan mengubah batas representasi MVT.
