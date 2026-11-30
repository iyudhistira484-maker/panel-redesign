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
