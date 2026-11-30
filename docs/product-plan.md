# Relay — redesign dan ekstensi Pterodactyl

**Keputusan:** Pterodactyl dan Wings tetap dipakai. Relay menjadi antarmuka tambahan, bukan control plane pengganti. Panel lama tetap bisa dibuka, dan mematikan Relay tidak memerlukan pemindahan workload atau pemulihan database Pterodactyl.

## Batas arsitektur

- **Pterodactyl tetap sumber kebenaran** untuk server, akun/izin, node, alokasi, dan operasi lifecycle. Relay membaca melalui API yang didukung. Tindakan standar yang kelak ditambahkan diteruskan lewat API Pterodactyl, bukan dikirim langsung dari Relay ke Wings.
- **Backend Relay menjadi perantara.** Browser tidak menyimpan kunci API Pterodactyl. Mulai dengan akses baca yang cakupannya terbatas, pemetaan identitas yang eksplisit, dan otorisasi per server. Jangan memakai kunci admin bersama untuk menampilkan data tenant. Jika izin tidak bisa dibuktikan, tolak akses.
- Database Relay hanya untuk data tambahan, misalnya preferensi, catatan, dan riwayat probe. Jangan menulis ke database Pterodactyl atau membuat inventaris server tandingan. Jangan mengganti konfigurasi Wings, merotasi token node, atau memigrasikan workload sebagai bagian dari redesign.
- Backend adopsi, recovery, dan kontrak Wings yang ada tetap sebagai bukti eksperimen staging. Jangan promosikan jalur tersebut menjadi default produk redesign.

## Urutan pengerjaan

| Tahap | Hasil yang dituju | Kriteria lulus |
| --- | --- | --- |
| **1. Redesign dashboard baca-saja** | Dashboard responsif, pencarian/filter server, status yang mudah dipindai, halaman detail, dan tautan kembali ke panel asli. | Data cocok dengan Pterodactyl staging, server yang tidak diizinkan tidak tampil, data lama diberi waktu pembaruan, dan panel asli tetap berjalan saat Relay dimatikan. |
| **2. Fitur pembeda pertama: Timeline Kesehatan** | Linimasa probe HTTP/TCP lintas server, durasi gangguan teramati, dan tautan ke detail insiden. | Uji sehat → gagal → pulih; bedakan kegagalan alat probe dari kegagalan workload; probe hanya memakai target yang disetujui; data dan izin antarserver terisolasi. |
| **3. Pusat Insiden dan ringkasan perubahan** | Catatan penanganan, riwayat status, ekspor ringkasan, serta notifikasi yang bisa disenyapkan. | Catatan dan riwayat tersimpan di Relay, akses dibatasi per server, rekam aksi pengguna, dan notifikasi tidak membocorkan data atau dikirim berulang saat terjadi flapping. |
| **4. Aksi cepat opsional** | Jalan pintas ke operasi yang sudah didukung Pterodactyl, dimulai dari satu aksi standar. | Aksi memakai izin pengguna dan API Pterodactyl; verifikasi respons dan hasil, tidak ada retry otomatis untuk hasil ambigu, dan panel lama melihat state yang sama. |

Fitur pembeda di atas adalah usulan produk, bukan klaim bahwa tidak ada plugin pihak ketiga yang serupa. Prioritas demo pertama adalah dashboard baca-saja dan satu Timeline Kesehatan yang berfungsi, bukan kelengkapan seluruh API upstream.

## Rilis

Rilis pertama adalah **pendamping opt-in**, bukan cutover. Uji Chromium dengan Pterodactyl staging, akses lintas pengguna, kegagalan API upstream, dan kemampuan menonaktifkan Relay tanpa dampak ke panel lama. Akses ke instance nyata tetap memerlukan persetujuan untuk instance dan cakupan akses tersebut; tidak ada deployment produksi yang diotorisasi oleh rencana ini.

[Roadmap penggantian lama](stage-10/pterodactyl-replacement.md) disimpan sebagai arsip teknis. Target paritas penuh, cutover controller, dan migrasi balik tidak lagi menjadi pekerjaan aktif atau syarat rilis redesign.

## Target: rilis produksi penuh sebagai pendamping

Seluruh tahap di atas wajib masuk rilis pertama: redesign dashboard, Timeline Kesehatan HTTP **dan TCP**, Pusat Insiden, ringkasan perubahan/ekspor, notifikasi, serta aksi cepat lewat API Pterodactyl. Tahap adalah urutan pengembangan, bukan pembagian fitur yang boleh ditunda. Demo staging adalah checkpoint internal, bukan rilis penuh.

### Gerbang rilis wajib

1. **Integrasi dan isolasi akses:** uji terhadap Pterodactyl nyata dengan pemilik, akun berbagi dan akun tanpa akses. Uji pencabutan akses, upstream timeout/rate limit, dan penolakan aksi yang tidak diizinkan. Tidak ada token upstream di browser atau log.
2. **Fitur baru:** buktikan probe HTTP/TCP untuk target yang diizinkan, transisi sehat → gagal → pulih, riwayat yang tetap ada setelah restart, akses insiden dan ekspor per server, notifikasi tanpa duplikat, dan pengaturan senyap. Uji aksi cepat terhadap hasil ambigu tanpa pengulangan otomatis.
3. **Operasi dan keamanan:** lint, build, budget, Foundation, Chromium desktop/mobile, load/soak pada cakupan kandidat, backup dan pemulihan database tambahan Relay, observabilitas, serta latihan menonaktifkan Relay tanpa mengganggu Pterodactyl atau Wings. Catat bukti setiap gerbang.
4. **Verifikasi produksi dan rollout:** perlu instance Pterodactyl dan origin Relay yang disetujui, cakupan pengguna, akses minimum, operator, dan jendela rilis. Jalankan verifikasi terbatas di produksi, kemudian perluas rollout hanya setelah semua gerbang lulus. Bila gagal, hentikan atau nonaktifkan Relay; tidak ada cutover node atau migrasi workload.

Estimasi 5–7 jam sebelumnya hanya untuk demo staging dan **bukan** estimasi rilis produksi penuh. Jangan beri status lulus pada gerbang yang belum diuji atau pada konfigurasi produksi yang belum disetujui.
