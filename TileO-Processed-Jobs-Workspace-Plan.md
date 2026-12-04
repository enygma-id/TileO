# Rencana TileO · Processed jobs dan Project Workspace

## Tujuan

Jadikan **Processed jobs** tempat untuk mencari semua hasil pemrosesan, termasuk Elevation Group. Dari kartu hasil, pengguna bisa membuka **Workspace** untuk menggabungkan beberapa layer, menggambar, menyimpan, dan mengunduh hasil kerja.

| Istilah | Fungsi |
| --- | --- |
| **Job** | Satu proses dan hasilnya, misalnya ortofoto, vektor, atau 3D Tiles. |
| **Elevation Group** | Satu paket elevasi yang berisi layer DEM, DSM, atau DTM beserta hasil turunannya. |
| **Workspace** | Papan kerja bernama yang menyimpan pilihan layer, tampilan peta, dan gambar pengguna. Satu hasil bisa dipakai di beberapa workspace tanpa menyalin file. |

Contoh: **Survei Yogyakarta** memuat ortofoto, layer DSM dan DTM dari satu Elevation Group, poligon batas survei, serta garis profil elevasi.

## Checklist urutan pekerjaan

Kerjakan dan tinjau **PR 1 → PR 2 → PR 3**. Sinkronkan tiap tahap dengan `main` setelah tahap sebelumnya masuk.

### PR 1 · Satukan Elevation Group ke Processed jobs

- [x] Definisikan entri daftar untuk job biasa dan Elevation Group. Gunakan ID asli untuk relasi; nama proyek hanya untuk tampilan dan pencarian.
- [x] Sediakan daftar gabungan dengan pencarian, filter jenis dan status, urutan yang stabil, serta paginasi dan total dari server. Pertahankan kontrak lama `GET /api/jobs`.
- [x] Buat satu kartu per Elevation Group dengan badge **Elevation Group**, label layer **DEM / DSM / DTM**, dan status. Pertahankan tombol **Salin nama** dan **Salin ID** pada kartu.
- [x] Tampilkan job publikasi dan hasil turunan seperti Terrain Tiles di detail kartu induk. Jika pencarian cocok dengan nama atau ID hasil turunan, tampilkan kartu induk satu kali.
- [x] Pindahkan aksi yang sudah tersedia, termasuk lanjutkan draft, lihat cakupan, preview, subset BBOX, AOI, unduh, revisi, dan lihat status. Pertahankan alur memulai upload melalui **Create tiles**.
- [x] Hapus panel Elevation groups yang terpisah setelah semua aksi tersedia di tempat baru. Sediakan filter **Draft** agar pekerjaan yang belum terbit tetap mudah ditemukan.
- [x] Ganti nama job yang sudah diproses dari menu kartu (`PATCH /api/jobs/:id`, hanya nama tampilan).
- [x] Unduh raw data job dari menu kartu (`GET /api/jobs/:id/raw`, mendukung Range).
- [x] Perbarui OpenAPI dan katalog `/docs` untuk daftar gabungan.
- [x] Verifikasi contoh grup dengan beberapa layer dan job turunan hanya menghasilkan satu kartu, termasuk saat pencarian dan berpindah halaman.

### PR 2 · Tambahkan Workspace, editor peta, dan GeoJSON

- [x] Simpan workspace, referensi layer, pengaturan peta, dan gambar di server. Referensikan hasil berdasarkan ID job atau ID grup dan jenis layer.
- [x] Tambahkan tab **Workspaces** dengan nama, jumlah layer, dan jumlah gambar. Sediakan aksi buat workspace kosong, buka, ubah nama, dan hapus.
- [x] Tambahkan aksi **Tambahkan ke workspace** pada kartu job dan Elevation Group. Pengguna bisa memilih workspace yang sudah ada atau membuat workspace dengan layer awal.
- [x] Izinkan tambah dan lepas layer, ubah urutan, tampilkan atau sembunyikan layer, dan atur transparansi untuk layer yang mendukungnya.
- [x] Simpan posisi peta dan tampilan layer. Saat sumber dihapus, tandai layer **Sumber tidak tersedia** dan pertahankan gambar pengguna. Menghapus workspace tidak menghapus hasil pemrosesan.
- [x] Pakai ulang editor AOI untuk membuat **titik, garis, dan poligon**. Tambahkan pilih, ubah atau hapus titik sudut, hapus fitur, serta undo dan redo.
- [x] Tambahkan nama dan catatan pada gambar, serta ukuran panjang, luas, atau keliling sesuai jenis geometri. Tampilkan pesan saat geometri tidak valid.
- [x] Sediakan impor GeoJSON dan unduhan GeoJSON untuk fitur terpilih atau semua gambar. Fitur ini dapat dipakai di workspace kosong.
- [x] Verifikasi alur buka job → tambah layer → gambar → simpan → muat ulang → unduh GeoJSON. Verifikasi juga bahwa menghapus workspace tidak menghapus file sumber.

### PR 3 · Hubungkan gambar dengan analisis elevasi

- [x] Saat memilih poligon, izinkan pengguna memilih layer DEM/DSM/DTM dari workspace, memeriksa cakupan dan ukuran grid, lalu melihat statistik minimum, maksimum, rata-rata, dan persentase piksel valid.
- [x] Sediakan unduhan **GeoTIFF** untuk satu layer dan **ZIP** berisi GeoJSON, beberapa GeoTIFF, serta manifest untuk beberapa layer. Gunakan kembali API AOI agar aturan mask, satuan, dan NoData konsisten.
- [x] Saat memilih garis, tampilkan grafik profil elevasi dan unduhan **CSV**. Biarkan sampel yang tidak memiliki data tetap kosong.
- [x] Sediakan **DSM − DTM** untuk pasangan yang grid, satuan, dan referensi vertikalnya kompatibel. Tampilkan alasan jika pasangan yang dipilih tidak bisa diproses.
- [x] Perbarui OpenAPI, katalog `/docs`, dan [panduan API AOI](docs/API.md#areas-of-interest-aoi) dengan contoh dari workspace.
- [x] Verifikasi alur workspace campuran dengan ortofoto dan Elevation Group, termasuk poligon yang hanya sebagian tercakup data, poligon berlubang, garis tanpa cakupan, serta pasangan DSM dan DTM yang tidak kompatibel.

## Kriteria selesai

- [x] Pengguna menemukan job biasa dan Elevation Group di satu daftar. Setiap grup terlihat jelas dan muncul satu kali.
- [x] Pengguna dapat menyimpan dan membuka ulang workspace dengan layer, pengaturan peta, dan gambar yang sama.
- [x] Pengguna dapat menggambar dan mengunduh GeoJSON tanpa layer elevasi, lalu memakai gambar yang sama untuk analisis atau unduhan elevasi setelah layer yang sesuai ditambahkan.

## Status verifikasi

- Build TypeScript dan bundled browser module berhasil. Pemeriksaan dokumentasi, whitespace, pengujian API workspace, dan pemeriksaan aset statis lulus.
- Uji integrasi lokal memakai worker, GDAL, dan Chromium. Berhasil mencari hasil turunan berdasarkan ID, memeriksa paginasi, membuat workspace campuran ortofoto dan Elevation Group, menggambar dan mengimpor titik/garis/poligon berlubang, menyimpan lalu membuka ulang, mengekspor GeoJSON, memeriksa statistik, GeoTIFF, ZIP, profil dan CSV, serta alasan penolakan datum berbeda. Uji juga menghapus sumber job dan workspace lalu memastikan gambar dan keluaran grup tetap tersedia.
- File GeoTIFF DEMNAS_1109-23_v1.0_crs.tif dan atmo.r7548367903976691562.tif sudah ada di working tree sebelum pengerjaan lanjutan dan dibiarkan apa adanya.
- Perubahan belum di-commit atau di-push. Rencana PR 1 → PR 2 → PR 3 tetap menjadi urutan review setelah pemisahan perubahan.
