# Pengelompokan dan verifikasi identifikasi burung

Implementasi pada branch `dev`, berdasarkan keputusan pengguna 3–4 Desember 2026. Fitur ini memakai model sementara yang sudah terintegrasi. Tidak ada perubahan bobot model, training, atau metode pendeteksian spesies di luar kelas pelatihan.

## Alur pengguna

1. Jalankan identifikasi seperti sebelumnya, atau buka rekaman yang sudah selesai pada riwayat.
2. Halaman hasil menampilkan jumlah spesies, durasi unik hasil teridentifikasi, baris tanpa nama spesies, dan penghitung sudah dicek/jumlah baris.
3. Ringkasan mengelompokkan hasil berdasarkan spesies. Pengurutan tersedia menurut durasi, skor model tertinggi, atau jumlah segmen.
4. **Dengarkan** atau **Cek & beri nama** membuka detail dengan filter kelompok tersebut. **Lihat semua hasil** membuka seluruh baris.
5. Detail menyediakan pencarian nama ilmiah/lokal, filter status, skor model, pengecekan, dan pagination.
6. Admin memilih **Edit**, mengoreksi nama ilmiah dan nama lokal/umum, lalu menyimpan. Baris otomatis menjadi sudah dicek. Tambahan spesies pada waktu yang sama membentuk baris terpisah.
7. Admin dapat memilih beberapa baris pada halaman saat ini dan menandainya sudah dicek. Pilihan tidak otomatis mencakup halaman lain.
8. Pembatalan centang meminta konfirmasi. Koreksi admin dikosongkan dan nama kembali ke prediksi model. Baris tambahan admin tetap tersimpan sebagai belum dicek, tanpa nama aktif, karena tidak memiliki prediksi model asal.
9. Unduh Excel untuk laporan akhir. Hasil verifikasi tidak memicu training.

## Confidence dan status yang belum dikonfirmasi

- Model tetap menghasilkan beberapa spesies pada satu rentang waktu. Nama prediksi pada hasil utama ditampilkan jika confidence **lebih dari 0,50**, bukan sama dengan 0,50.
- Keluaran model asli tetap disimpan, termasuk prediksi di bawah ambang tampilan. Batas inference model yang lama tidak diubah.
- Prediksi rendah dan keluaran lama `no_detection` ditampilkan secara netral sebagai **Belum ada nama spesies**. Skor rendah tidak otomatis menjadi `unknown` atau menjadi bukti ketiadaan burung.
- Label `unknown` yang secara eksplisit sudah berasal dari model tetap ditampilkan sebagai **Label unknown dari model**, dengan penjelasan bahwa metode pembeda keberadaan burung belum dikonfirmasi.
- Koreksi admin menjadi nama utama. Sistem tidak memindahkan confidence spesies model lama menjadi confidence untuk nama baru dari admin. Jika nama berubah, kolom skor pada hasil utama kosong, sedangkan skor model asli tetap tersedia pada Excel.
- Pengelompokan status suara burung yang jenisnya belum diketahui versus suara burung yang tidak terdeteksi masih **menunggu konfirmasi Syafiq**. Poin ini wajib dicantumkan pada PPT progress berikutnya. Implementasi ini tidak mengklaim kemampuan tersebut sudah tersedia.

## Durasi dan penghitung

- Dua spesies pada detik 0–3 menghasilkan dua baris untuk verifikasi.
- Ringkasan masing-masing spesies menampilkan 3 detik, dengan keterangan bahwa durasi antarspesies dapat bertumpang tindih.
- Total durasi hasil teridentifikasi menghitung rentang waktu yang sama sekali, sehingga contoh tersebut menghasilkan total 3 detik.
- Jumlah deteksi pada kelompok menghitung rentang segmen unik untuk kelompok itu. Penghitung verifikasi menghitung baris, termasuk tambahan admin.
- Ringkasan dihitung dari seluruh hasil pada database, bukan hanya baris pada halaman yang sedang dibuka.

## Hak akses dan migrasi

Migrasi baru: `202612040001_bird_review`.

- `User.role` membedakan `admin` dan `viewer` untuk pengeditan/verifikasi. Backend memeriksa role, kepemilikan rekaman, status selesai, dan versi baris.
- Akun bootstrap lama yang dibuat skrip seed dengan nama `Administrator Prototipe` mendapat role `admin` pada migrasi. Akun lainnya mendapat `viewer` secara default.
- Skrip seed menetapkan role admin bagi akun pada `SEED_ADMIN_EMAIL`, tanpa mengganti password akun yang sudah ada. Jangan menjalankan seed dengan email sembarang karena langkah tersebut memberikan hak admin pada akun yang dipilih.
- Peran viewer tetap dapat membaca hasil miliknya. Perubahan ini tidak mengubah aturan unggah/training yang sudah tersedia atau memberikan akses lintas pemilik rekaman.
- Role tidak dipercayakan pada input browser. Dua pembaruan yang memakai versi baris lama menghasilkan 409. Verifikasi beberapa baris bersifat atomik.
- Migrasi menambah kolom tanpa menghapus prediksi lama. Tidak ada perubahan atau penghapusan dataset/model pengguna.

Backend dan frontend perlu dirilis bersama. CI/CD pada `main` menerapkan migrasi sebelum deploy. Perubahan lokal pada `dev` belum berarti fitur tersedia di Production.

## Preview dan unduhan potongan

- Keputusan 4 Desember 2026: preview tersedia selama **30 hari sejak proses berakhir**, selama objek audio masih ada di Supabase. Sistem mempertahankan batas 24 jam hanya untuk unggahan/antrean yang belum selesai diproses.
- Migrasi `202612040002_audio_retention_30_days` memperpanjang rekaman lama berstatus akhir yang belum ditandai terhapus. File yang sudah dihapus tetap tidak tersedia. Jadwal Vercel Cron tetap bulanan dan penghapusan tidak memilih audio hasil yang belum mencapai 30 hari.
- Browser memperoleh URL baca bertenggat melalui endpoint yang memeriksa pemilik rekaman dan masa simpan audio. Bucket tetap privat.
- Audio dibaca langsung dari Storage dalam bagian transfer yang sudah ada. Byte audio tidak melewati body respons Vercel dan potongan preview tidak disimpan ulang di Supabase.
- Browser membatasi cache ke dua bagian transfer dan memeriksa SHA-256 agar byte sesuai rekaman yang dianalisis. WAV dipotong menurut frame PCM dan dibungkus kembali sebagai WAV. MP3 diindeks berdasarkan frame codec, dibaca dengan konteks sebelum/sesudah segmen, lalu browser mendekode fragmen pendek menjadi WAV.
- Potongan mengikuti rentang segmen maksimal 3 detik, termasuk tail yang lebih pendek. Preview MP3 melibatkan batas frame dan decoder codec sehingga tidak boleh dipakai sebagai bukti ketepatan batas sampai tingkat sampel. Analisis model tetap memakai audio sumber seperti sebelumnya.
- Preview pertama pada bagian akhir MP3 panjang dapat membutuhkan pembacaan beberapa bagian untuk membentuk indeks. Browser tidak mendekode seluruh rekaman panjang ke RAM.
- Setelah masa simpan berakhir atau audio sudah dibersihkan, endpoint menolak preview dan UI menonaktifkan tombol. Hasil, koreksi, dan Excel tetap tersedia.
- Pembacaan file yang terpotong atau gagal didekode menghasilkan pesan kesalahan, bukan status deteksi baru.

## Excel

Ekspor mempertahankan waktu, skor model, sumber model, dan menambahkan informasi:

- Hasil utama yang mengikuti koreksi aktif.
- Prediksi model asli, termasuk nama umum.
- **Prediksi oleh admin**, untuk nama ilmiah serta nama lokal/umum.
- Status verifikasi dan waktu verifikasi UTC.
- Penanda asal baris, yaitu model atau tambahan admin.

Excel menyimpan prediksi asli yang mungkin tidak ditampilkan sebagai nama pada website karena skornya tidak melewati 50%. Kolom hasil utama mengikuti ambang tampilan dan koreksi aktif; prediksi rendah tetap berada pada kolom prediksi model, bukan dinyatakan sebagai hasil utama teridentifikasi. Nilai diekspor sebagai teks/angka, bukan formula. Ekspor tetap dibagi maksimal 10.000 baris per file sesuai batas prototipe. Tombol ekspor seluruh hasil tidak mengikuti filter tabel.

## Pengujian

Tes backend mencakup batas confidence tepat 50%, pengelompokan dan durasi unik, peran admin/viewer, isolasi pemilik, koreksi yang mempertahankan prediksi asli, tambahan spesies, pembatalan yang mengosongkan koreksi, konflik versi, verifikasi massal atomik, XLSX, serta penolakan preview setelah audio berakhir.

Tes preview WAV memeriksa hasil PCM lintas bagian dan penolakan potongan sumber yang tidak lengkap. Uji browser dilakukan terpisah terhadap API dan database lokal terisolasi dengan data fixture. Pengujian fixture bukan evaluasi ilmiah model atau bukti konfigurasi Production.

CI tetap memakai PostgreSQL lokal pada port 55439 dan database `eis_ci`. Untuk lingkungan pengujian yang portnya dicadangkan Windows, `EIS_TEST_DATABASE_PORT` dapat menetapkan port lokal lain. Pengaman tes tetap mewajibkan host lokal serta database uji bernama `eis_ci`; tes cleanup juga mendukung nama database uji khusus cleanup. Jangan mengarahkan tes ke database aplikasi atau cloud.

Verifikasi 4 Desember 2026: build frontend dan backend berhasil, 8 tes otomatis lulus, serta uji Chrome dengan API dan database fixture lulus untuk ringkasan, koreksi, dialog pembatalan, baris tambahan yang dipertahankan, verifikasi beberapa baris, pencarian, Excel, preview WAV, preview MP3 pada awal/tengah/tail, dan tampilan mobile. Hasil ini merupakan pengujian integrasi lokal, bukan evaluasi akurasi atau uji Production. Perubahan masih menunggu commit/push dan deployment melalui alur CI/CD.

Pembaruan retensi 4 Desember 2026: build frontend/backend berhasil dan seluruh **10 tes otomatis lulus** setelah penambahan dua tes retensi. Tes baru memeriksa migrasi rekaman lama, preview setelah 24 jam dan pada hari ke-29, penolakan pada batas 30 hari atau setelah file ditandai terhapus, perlindungan pembersihan sebelum masa akses berakhir, serta retensi saat proses selesai/gagal/dibatalkan/terputus dan worker dicabut. Storage menggunakan fixture, tanpa unggahan atau penghapusan audio cloud pengguna.
