# Rencana upload grup DEM/DSM/DTM dan API BBOX TileO

Satu grup mewakili satu area atau proyek dan dapat berisi satu atau beberapa jenis elevasi. Pengguna mengunggah beberapa GeoTIFF dalam satu alur, menentukan jenis setiap file, lalu menerbitkan satu mosaik COG untuk setiap jenis yang tersedia. Klien API memilih grup, jenis elevasi, dan BBOX untuk mengunduh GeoTIFF numerik pada area tersebut.

TileO sudah menerima satu GeoTIFF numerik per job elevasi, menghasilkan COG, serta menyediakan unduhan dan akses HTTP Range. Parameter BBOX di `source-preview` saat ini memfilter fitur vektor. Tambahkan endpoint subset elevasi tersendiri dengan kontrak grid, satuan, dan NoData. [API TileO](docs/API.md#jobs) · [Source preview](docs/API.md#source-preview-terrarium-pmtiles-and-wmts)

## Cakupan rilis pertama

- Terima GeoTIFF dan COG lokal yang mandiri, satu band numerik, dan memiliki georeferensi. Satu grup dapat berisi DEM, DSM, dan DTM. Masing-masing jenis memiliki daftar sumber dan cakupan sendiri. Request selalu memilih satu jenis secara eksplisit.
- Dalam satu jenis, wajibkan CRS horizontal yang ekuivalen, grid north-up dengan resolusi dan origin yang selaras pada kelipatan piksel, serta tipe data, scale, offset, satuan, dan referensi vertikal yang kompatibel. DEM, DSM, dan DTM dalam grup yang sama boleh punya grid dan cakupan berbeda.
- Validasi satuan dan datum vertikal dari metadata atau deklarasi pengguna ketika metadata tidak lengkap. Tolak konflik, termasuk dua raster orthometric dengan datum berbeda. Mosaik mempertahankan sampel asli dan metadata scale/offset. Reproyeksi untuk BBOX hanya mengubah koordinat horizontal.
- Terbitkan seluruh jenis dalam satu grup sekaligus setelah semua COG lolos validasi. Daftar sumber dan urutan prioritas tetap untuk grup yang sudah diterbitkan.

## Kontrak API yang diusulkan

| Endpoint | Perilaku |
| --- | --- |
| `POST /api/elevation-groups` | Buat draft dari nama grup dan daftar nama file. Kembalikan `groupId` dan slot unggah `fileId` melalui `201`. |
| `POST /api/elevation-groups/{groupId}/files/{fileId}` | Stream satu file dengan `application/octet-stream` ke slot draft. Kembalikan metadata inspeksi dan kesalahan yang menyebut file terkait. |
| `POST /api/elevation-groups/{groupId}/publish` | Terima manifest berisi jenis, deklarasi vertikal, dan urutan `fileId` per jenis. Validasi seluruh slot dan kompatibilitas tiap jenis. Bekukan manifest dan buat satu job melalui `202` dengan `jobId`. Request ulang untuk manifest yang sama mengembalikan job yang sama. |
| `GET /api/elevation-groups` | Daftar grup dengan paginasi, nama, jenis yang tersedia, dan status. |
| `GET /api/elevation-groups/{groupId}` | Detail status, `jobId` jika sudah dibuat, metadata cakupan per jenis, resolusi sumber, satuan, referensi vertikal, dan tautan subset. |
| `GET /api/elevation-groups/{groupId}/layers/{kind}/subset` | Buat GeoTIFF untuk satu jenis `dem`, `dsm`, atau `dtm` dari COG grup yang sudah siap. |
| `DELETE /api/elevation-groups/{groupId}` | Hapus draft atau grup dengan job yang sudah berhenti. Proses pembersihan berkas mengikuti status job dan respons subset yang masih berjalan. |

Unggah grup memakai beberapa request streaming yang dikelola sebagai satu operasi di UI. Bila transfer putus, pengguna dapat mengirim ulang file di slot yang gagal. Publish hanya berjalan saat semua slot selesai dan tidak ada upload aktif. Pengguna dapat memperbaiki jenis, deklarasi, atau urutan di manifest setelah penolakan validasi dan mencoba publish kembali dengan file yang sudah terunggah.

```sh
curl --get 'http://localhost:8090/api/elevation-groups/GROUP_ID/layers/dtm/subset' \
  --data-urlencode 'bbox=106.80,-6.25,106.90,-6.15' \
  --data-urlencode 'width=1024' \
  --data-urlencode 'height=1024' \
  --output dtm-subset.tif
```

- `bbox` wajib dalam urutan `west,south,east,north`, dengan longitude dan latitude WGS84 dalam derajat. Tolak nilai kosong, non-finite, di luar rentang longitude/latitude, sisi terbalik, luas nol, dan BBOX yang melintasi antimeridian.
- `width` dan `height` wajib berupa bilangan bulat positif. GeoTIFF satu band memakai CRS horizontal EPSG:4326, batas piksel terluar sesuai BBOX, dan resampling nearest-neighbor dari resolusi penuh. Metadata GeoTIFF menyimpan satuan, datum vertikal, dan scale/offset. Mask internal menyimpan validitas piksel.
- `200 image/tiff` jika ada piksel keluaran yang valid. Pada cakupan parsial, grid tetap mengikuti BBOX dan piksel di luar cakupan ditandai NoData. `204` dengan body kosong jika area tidak beririsan atau seluruh piksel pada grid yang diminta tidak valid.
- Gunakan `400` untuk parameter invalid, `404` untuk grup atau jenis yang tidak tersedia, `409` untuk grup yang belum siap, `413` untuk batas ukuran, `429` untuk kapasitas proses yang sedang penuh, dan `504` untuk timeout subset. Gunakan autentikasi serta format error API TileO.

## Tahapan implementasi

### 1. Grup, unggah, dan inspeksi

- [x] Tambahkan tabel grup dan slot sumber di SQLite. Simpan urutan sumber per jenis, ID berkas internal, ukuran, SHA-256, metadata inspeksi, serta ikatan ke job publish. Gunakan transaksi untuk mengunci manifest dan mencegah enqueue ganda saat publish bersamaan. Uji migrasi database yang sudah berisi job.
- [x] Gunakan kembali pola upload streaming TileO. Tulis ke staging privat dan pindahkan file hanya setelah transfer utuh serta lolos inspeksi. Validasi driver GeoTIFF dari isi berkas. Batasi ukuran per file, total byte dan jumlah file per grup, waktu inspeksi, serta ruang disk. Bersihkan staging transfer putus dan draft kedaluwarsa.
- [x] Perluas inspeksi untuk memeriksa affine transform, keselarasan grid, NoData/mask, scale/offset, dan metadata georeferensi horizontal dan vertikal. Kembalikan alasan penolakan per file. Hitung cakupan dan estimasi dimensi mosaik per jenis sebelum enqueue.
- [x] Tambahkan mode **Upload grup elevasi** pada konsol. Sediakan pilihan beberapa file, jenis elevasi per file, urutan prioritas, progres dan retry per file, serta ringkasan cakupan dan konflik sebelum **Terbitkan grup**. [API dan upload](src/api.ts) · [Inspeksi](src/inspect.ts) · [Penyimpanan job](src/jobs.ts) · [Konsol TileO](src/web/app.ts)

### 2. Mosaik dan penerbitan COG

- [x] Buat satu job publish dengan manifest grup yang dibekukan. Di worker, bangun satu mosaik pada grid sumber untuk setiap jenis. Gunakan kembali konfigurasi penulisan COG lossless dan pemeriksaan metadata elevasi. Validasi dimensi, georeferensi, nilai, mask dan metadata vertikal sebelum menandai grup siap.
- [x] Gunakan urutan sumber yang ditetapkan pengguna. Piksel valid dari file yang muncul terakhir menang. NoData dan piksel yang tertutup mask melewati lapisan itu sehingga nilai valid dari sumber berprioritas lebih rendah tetap muncul. Lubang antarsumber tetap NoData dan elevasi `0` yang valid tetap terbaca.
- [x] Uji `gdalbuildvrt -strict` untuk jalur mosaik dengan NoData yang kompatibel. Bentuk mask internal untuk keluaran dan gunakan komposisi berbasis blok bila GDAL yang dikemas belum memenuhi aturan overlap untuk mask sumber. Seluruh VRT dibuat server dari berkas terverifikasi. Cek ketersediaan `gdalbuildvrt` pada instalasi native, Docker, dan Windows sebelum mengaktifkan jalur tersebut. *(Diganti komposisi `gdalwarp` multi-sumber; lihat Keputusan desain.)* [Dokumentasi gdalbuildvrt](https://gdal.org/en/stable/programs/gdalbuildvrt.html) · [Rencana VRT TileO](TileO-GDAL-VRT-Plan.md)
- [x] Gunakan scratch per percobaan. Terbitkan direktori keluaran setelah semua COG tervalidasi. Hubungkan status grup ke queue, progress, cancel, dan retry yang sudah ada. Retry memakai manifest dan sumber yang sama. Atur cleanup keluaran parsial, sumber draft, dan artefak grup melalui satu alur penghapusan yang juga menangani job terkait. [Worker](src/worker.ts) · [Pipeline elevasi](src/elevation.ts) · [Tools doctor](src/doctor.ts)

### 3. Subset BBOX dan dokumentasi

- [x] Ambil COG yang dipilih dari manifest grup terbit. Lakukan pemeriksaan awal terhadap amplop cakupan, lalu baca jendela yang diperlukan dan buat GeoTIFF dengan grid keluaran eksplisit. Gunakan transformasi horizontal dan `-novshift` bila memakai `gdalwarp`. Tentukan kasus `204` dari mask keluaran setelah sampling. [Dokumentasi gdalwarp](https://gdal.org/en/stable/programs/gdalwarp.html)
- [x] Streaming file hasil dari scratch. Terapkan timeout dan batas paralel GDAL, batalkan proses jika klien terputus, lalu bersihkan file sementara setelah stream sukses, gagal, atau terputus. Sebagai titik awal uji beban, batasi hingga 4.096 piksel per sisi, 4.194.304 piksel total, dan dua proses subset paralel. Kalibrasikan batas dengan fixture representatif.
- [x] Tampilkan cakupan per jenis di konsol dan sediakan **Gunakan area peta** untuk mengisi BBOX serta menyalin request atau mengunduh hasil. Tangani area peta yang melintasi antimeridian dengan pesan validasi.
- [x] Tambahkan skema request, respons biner, contoh curl, batas, dan perilaku NoData di OpenAPI dan panduan API. [OpenAPI TileO](openapi.yaml) · [Panduan API](docs/API.md)

## Kriteria penerimaan

- [x] Satu grup berisi dua DTM bertetangga, satu DSM, dan satu DEM. Permintaan DTM yang melintasi sambungan mengembalikan nilai dari kedua sumber. Permintaan DSM atau DEM memakai cakupan dan nilai jenis yang dipilih.
- [x] Pada sumber yang bertumpuk, perubahan urutan hanya memengaruhi piksel valid yang bertumpuk. Mask dan NoData pada sumber prioritas membuka piksel valid di bawahnya. Lubang tetap NoData, termasuk pada subset parsial. Fixture mencakup nol, nilai negatif, dan scale/offset yang diterapkan sekali oleh pembaca.
- [ ] Subset dari raster sumber terproyeksi dapat dibuka di GDAL dan QGIS. *(GDAL terverifikasi otomatis; QGIS belum diperiksa manual.)* Uji otomatis memeriksa BBOX keluaran, CRS, dimensi, sampel nilai, satuan, mask, dan datum vertikal. Unit atau datum yang konflik dalam satu jenis ditolak saat publish.
- [x] BBOX yang keluar dari cakupan atau menghasilkan grid seluruhnya NoData mengembalikan `204`. BBOX invalid, jenis tidak tersedia, grup belum siap, request terlalu besar, dan klien tanpa autentikasi yang diperlukan menghasilkan status yang terdokumentasi.
- [ ] Upload putus bisa diulang per file. Publish ganda membuat satu job. Cancel, retry, restart worker, dan delete menangani sumber serta output parsial secara konsisten. Putusnya klien saat subset membersihkan proses dan file sementara. *(Semua teruji kecuali restart worker di tengah publish grup.)*
- [ ] Uji regresi job elevasi satu file, Quick Open TIFF, COG Range, dan terrain XYZ tetap lulus. Ukur latensi subset p50/p95 untuk 512² dan 1024², termasuk BBOX yang melintasi sambungan mosaik, serta penggunaan disk puncak saat publish dan melayani subset bersamaan. *(Regresi lulus dan latensi terukur pada fixture kecil; fixture representatif dan disk puncak belum diukur.)* [Tes elevasi](src/tests/elevation.test.ts) · [Tes browser elevasi](src/browser/elevation.spec.ts)

## Status implementasi (27 November 2026)

Seluruh tahap 1–3 sudah diimplementasikan. Kontrak API di atas berlaku dengan dua tambahan: `POST /api/elevation-groups/{groupId}/plan` untuk *dry run* validasi manifest, dan `GET /api/elevation-groups/{groupId}/layers/{kind}/cog` untuk membaca COG mosaik dengan HTTP Range. Tersedia juga `POST …/files` untuk menambah slot dan `DELETE …/files/{fileId}` untuk membuang slot dari draft. [Panduan API](docs/API.md#elevation-groups-and-bbox-subsets) · [OpenAPI](openapi.yaml)

| Bagian | Berkas |
| --- | --- |
| Inspeksi sumber, validasi manifest, perencanaan grid, komposisi, verifikasi piksel, subset | [elevation-group.ts](src/elevation-group.ts) |
| Tabel SQLite grup dan slot, pembekuan manifest dan enqueue dalam satu transaksi | [elevation-group-store.ts](src/elevation-group-store.ts) |
| Endpoint HTTP, upload streaming, pembersihan draft/staging/scratch | [elevation-group-api.ts](src/elevation-group-api.ts) |
| Cabang worker `elevation-group` (verifikasi SHA-256 sumber, publikasi atomik) | [worker.ts](src/worker.ts) |
| Panel konsol **Elevation groups** | [elevation-group.ts (web)](src/web/elevation-group.ts) |
| Uji | [unit](src/tests/elevation-group.test.ts) · [integrasi GDAL + worker](src/tests/elevation-group-integration.test.ts) · [browser](src/browser/elevation-group.spec.ts) |

### Keputusan desain

- **Komposisi memakai `gdalwarp` multi-sumber, bukan `gdalbuildvrt`.** Uji dengan GDAL 3.12 menunjukkan VRT `gdalbuildvrt -strict` sudah menghormati mask per-dataset. Namun `gdalwarp` pada grid sumber yang sama (`-r near -et 0 -ovr NONE`, `-te`/`-ts` eksplisit) langsung menghasilkan band alpha yang menjadi mask internal keluaran. Jalur ini juga tidak bergantung pada versi GDAL yang dikemas, dan hanya memerlukan `gdalwarp`, `gdal_translate`, serta driver COG yang sudah diperiksa `doctor`. Karena tidak ada resampling, nilai sampel tetap identik.
- **VRT pembungkus buatan server.** `gdalwarp` tidak membawa scale/offset/unit. Karena itu server menulis VRT dari berkas yang sudah diverifikasi: band nilai, band alpha sebagai `<MaskBand>`, CRS lengkap termasuk komponen vertikal, NoData, scale/offset, dan unit. COG ditulis dari VRT itu. Jalur subset memakai pola yang sama.
- **Kebijakan NoData.** NoData sumber dipertahankan hanya bila semua sumber dalam satu jenis memakai nilai yang sama. Jika tidak, keluaran menjadi *mask-only*. Dengan begitu piksel valid yang kebetulan bernilai sama dengan NoData sumber lain tidak ikut hilang. Mask internal selalu ditulis.
- **Verifikasi piksel sebelum READY.** Worker menghitung ulang komposit yang diharapkan dari sumber berprioritas (nilai dan mask, `Float64`) lalu membandingkannya persis dengan COG. Untuk mosaik hingga 1.048.576 piksel seluruh raster dibandingkan. Mosaik yang lebih besar dibandingkan pada jendela 256² di setiap sambungan, sudut, dan pusat sumber (maksimum 40 jendela). Sebelum diproses, setiap sumber dicek ulang SHA-256-nya, sehingga retry pasti memakai byte yang sama.
- **Semantik vertikal.** Satuan, referensi tinggi, dan datum dibaca dari metadata: unit band, CRS vertikal majemuk, dan CRS geografis 3D (elipsoidal). Deklarasi pengguna hanya mengisi kekosongan. Deklarasi yang bertentangan dengan metadata, campuran nilai dalam satu jenis, dan dua datum orthometric yang berbeda ditolak dengan `fileIds` terkait. Tinggi orthometric wajib punya datum. Kesetaraan CRS horizontal memakai ID otoritas atau, bila ID tidak ada, hash kanonik PROJJSON tanpa ID.
- **Status grup** diturunkan dari job: `DRAFT`, `QUEUED`, `PUBLISHING`, `READY`, `FAILED`, `CANCELLED`. Job publish grup disembunyikan dari daftar job umum karena sudah tampil di panel grup. `DELETE /api/jobs/{id}` untuk job grup mengembalikan `409 GROUP_OWNED_JOB`, sehingga penghapusan selalu lewat grup.
- **Konsol.** Jenis elevasi ditebak dari nama berkas (`dsm`/`dtm`), dan urutan prioritas diatur dengan tombol naik/turun. Plan diperiksa otomatis setiap kali ada perubahan. Upload berjalan di dua jalur paralel dan otomatis dicoba ulang bila server menjawab `429`. Konsol juga menampilkan footprint per jenis di peta, kotak BBOX, estimasi meter per piksel, tombol **Whole layer** dan **Use map area** (dengan pesan untuk area yang melintasi antimeridian), serta **Copy curl**.

### Bukti uji

- Unit (7 uji): parsing BBOX/ukuran, manifest, perencanaan grid dan konflik, kebijakan NoData, jendela verifikasi, CRS majemuk, migrasi database yang sudah berisi job, dan publish idempoten.
- Integrasi GDAL 3.12 dengan proses worker sungguhan: semua kriteria penerimaan 1–5 di bawah, termasuk upload terputus lalu diulang per slot, publish bersamaan yang menghasilkan satu job, cancel → retry dengan manifest beku, `401` tanpa token, `429` saat kapasitas penuh, HTTP Range pada COG, dan klien yang memutus koneksi tanpa meninggalkan scratch.
- Browser (Playwright, Chromium): upload tiga berkas, deklarasi vertikal, publish, unduh subset, dan hapus grup.
- Regresi: 151 uji `node --test` lulus dengan `TILEO_INTEGRATION=1`, termasuk job elevasi satu file, Quick Open TIFF, COG Range, dan terrain XYZ. Satu uji distribusi gagal di lingkungan lokal tanpa `TILEO_DISK_RESERVE_MB=0` karena `/tmp` hanya 2 GB; kegagalan ini tidak terkait perubahan ini.
- Latensi subset melintasi sambungan dengan fixture kecil (UTM 48S → EPSG:4326): 512² p50 451 ms / p95 591 ms; 1024² p50 507 ms / p95 524 ms. Waktu didominasi start proses GDAL.

### Masih terbuka

- Kalibrasi batas subset dan latensi dengan fixture representatif (ukuran produksi). Angka di atas berasal dari fixture kecil.
- Penggunaan disk puncak saat publish dan subset berjalan bersamaan belum diukur. `peakScratchBytes` sudah tercatat di metadata job.
- Pemeriksaan manual subset di QGIS. Otomatisasi baru memverifikasi via GDAL: CRS, batas, dimensi, nilai, mask, dan metadata vertikal.
- Uji khusus restart worker di tengah publish grup. Mekanisme yang ada sudah menangani kasus ini (`WORKER_INTERRUPTED`, pembersihan output yatim dengan sufiks `-elevation-group`), tetapi belum ada uji tersendiri.
- Verifikasi pada instalasi Docker dan Windows.

## Pengembangan lanjutan

Tambahkan grid keluaran native, opsi resolusi atau CRS, normalisasi sumber lintas grid, sumber COG dari S3/URL, versi grup, dan terrain tiles per jenis jika alur COG dan subset sudah stabil. Untuk grup dengan banyak sumber yang berjauhan, bandingkan biaya penyimpanan COG mosaik dengan indeks spasial atas COG per file.
