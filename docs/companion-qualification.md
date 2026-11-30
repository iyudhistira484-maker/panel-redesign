# Kualifikasi Relay Companion

## Bukti staging

- Foundation [46382877056](https://github.com/iyudhistira484-maker/panel-redesign/actions/runs/46382877056) hijau untuk `27a7c0b`, termasuk kontrak legacy Panel/Wings dan Chromium desktop/mobile. Bukti ini mencakup akses pemilik dan kolaborator, pencabutan pemetaan kredensial, riwayat HTTP/TCP, catatan dan preferensi insiden, pemulihan aksi tertunda tanpa mengulang POST, pembandingan data sebelum dan setelah pemulihan database, dan akses langsung Pterodactyl setelah instance Companion terisolasi ditutup.
- Skenario beban tambahan memeriksa 32 pembacaan bercakupan pada konkurensi 8, pembatasan permintaan, dan tidak adanya token atau data server tetangga dalam respons. Skenario terpisah menyuntikkan HTTP 429 dan upstream yang tidak merespons melalui fixture loopback. Jangan anggap skenario ini lulus hingga Foundation revisi terkait hijau. Batch ini bukan soak atau bukti kapasitas produksi.

## Operasi staging

Bangun `/companion/` dengan `npm run build:companion`, jalankan migrasi staging, lalu `npm run companion:staging` dari root checkout. Runtime menolak lingkungan selain staging. Set `RELAY_COMPANION_CONFIG` ke file JSON absolut milik akun proses dengan izin `0600`: `upstream` untuk origin Panel, `accounts` untuk pemetaan UUID akun Relay ke Client API key per pengguna, dan `targets` untuk probe yang disetujui operator. Jangan simpan file ini dalam Git atau sertakan pada artefak CI. Konfigurasi kredensial dibaca ulang saat dibutuhkan; perubahan target memerlukan restart. Jalankan satu instance collector saja. Hentikan Companion secara independen untuk rollback; tidak ada pemindahan server atau perubahan Wings.

## Status rilis

**HOLD produksi.** Masih perlu soak dengan profil kandidat, penetapan batas retensi dan observabilitas operasional, dan verifikasi pada instance produksi yang disetujui. Bukti staging tidak merupakan persetujuan deployment atau hasil produksi.
