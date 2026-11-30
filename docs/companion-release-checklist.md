# Relay Companion — keputusan rollout

**Keputusan saat ini: HOLD.** Checklist ini bukan persetujuan deployment. Relay adalah pendamping opt-in; tidak ada cutover Panel, perubahan node Wings, atau upgrade paket Instabox.

## Bukti yang harus tersedia sebelum membuka produksi

- [ ] Catat SHA kandidat dan tautan Foundation hijau untuk SHA yang sama. Salin durasi, jumlah pembacaan, p95, dan perubahan RSS dari anotasi soak. Jangan menyamakan RSS runner dengan penggunaan memori Instabox.
- [ ] Catat instance Pterodactyl serta origin HTTPS Companion yang disetujui, operator, jendela rilis, dan daftar akun/server yang masuk cakupan. Simpan persetujuan di kanal operator; jangan masukkan token atau cookie dalam dokumen ini.
- [ ] Catat kuota dan penggunaan aktual paket yang ada. Tentukan batas p95, error, RSS, ruang database, dan peringatan sebelum pengujian; ukur lagi selama soak kandidat. Jika tidak muat, hentikan rilis tanpa upgrade.
- [ ] Siapkan runtime produksi opt-in, proxy HTTPS, database khusus Relay, kunci Client API unik per pengguna, backup dan latihan restore. Runtime `companion:staging` bukan runtime produksi; jangan menyiasati guard dengan menyetel `RELAY_ENV=staging` di host produksi.

## Urutan verifikasi setelah persetujuan target

1. Verifikasi akses langsung ke Panel sebelum Companion diaktifkan; catat hasil kontrol awal.
2. Aktifkan Companion untuk cakupan baca terbatas. Cocokkan inventaris dengan Panel untuk pemilik dan kolaborator; periksa server di luar cakupan dan akun tanpa akses. Pastikan respons dan log tidak mengandung kunci.
3. Periksa probe pada target yang diizinkan, timeline, catatan, ekspor, dan pengaturan senyap. Latih kegagalan upstream di staging, bukan dengan mengganggu workload produksi.
4. Setelah baca lulus, uji satu aksi **Mulai server** hanya pada server yang secara eksplisit diizinkan dan siap dimulai. Cocokkan status Relay dengan Panel; jika hasil ambigu, periksa status tanpa mengirim ulang aksi.
5. Uji penghentian Companion: nonaktifkan route Companion dan hentikan proses Relay. Periksa Panel, Wings, dan workload melalui jalur langsung. Jangan merotasi kredensial node atau memulihkan database Panel sebagai bagian dari rollback.
6. Perluas cakupan hanya setelah seluruh bukti dan hasil batas penggunaan disetujui operator. Jika ada pelanggaran batas, kebocoran cakupan, atau rollback gagal, keputusan tetap **HOLD**.

## Runtime kandidat (belum di-deploy)

`npm run companion:candidate` mendukung `RELAY_ENV=production` hanya dengan `RELAY_COMPANION_PRODUCTION_OPT_IN=1`. Runtime bind ke loopback, memakai allowlist rute Companion, dan membutuhkan `RELAY_COMPANION_DATABASE_URL` untuk skema lokal khusus `relay_companion_*`, akun layanan `relay_*`, serta riwayat migrasi 1–57 berstatus `ready`. Runtime tidak melakukan migrasi atau menyalin data staging. Operator harus menyiapkan skema kosong yang memenuhi kontrak dan identitas pilot secara terpisah sebelum startup. Jangan arahkan koneksi ke database Panel.

Aksi **Mulai server** mati secara default. Setelah verifikasi baca dan persetujuan server, `RELAY_COMPANION_ENABLE_START=1` dan `RELAY_COMPANION_START_SERVER=<UUID-yang-disetujui>` membatasi endpoint ke satu server; izin pemilik tetap harus lolos di Pterodactyl. Pakai konfigurasi private yang sama seperti staging dan reverse proxy HTTPS; cabut opt-in dan hentikan proses untuk menonaktifkan Companion.

Untuk skema baru dan kosong, operator yang sudah mendapat persetujuan dapat menjalankan `npm run companion:schema-init` dengan opt-in kandidat **dan** `RELAY_COMPANION_SCHEMA_INIT=1`. Jalankan sebagai langkah terpisah sebelum runtime, dengan akun migrasi khusus skema tersebut; gunakan akun runtime tanpa DDL untuk melayani trafik. Perintah menolak skema yang sudah berisi tabel dan tidak mendukung downgrade. Bila inisialisasi terputus, jangan menjalankannya ulang pada skema parsial: inspeksi dan buat kembali skema kosong sesuai prosedur operator. Tidak ada inisialisasi otomatis saat deploy.
