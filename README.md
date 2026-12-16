## Local Hardhat Deployment
- RPC: http://127.0.0.1:8545
- Contract: AirQualityData
- Address: 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512

## System Overview & Testing Notes

Sistem **Smart Air Quality IoT** mencatat data sensor kualitas udara melalui MQTT, melakukan *hashing* SHA-256 di backend, dan menyimpannya ke *smart contract* `AirQualityData` pada jaringan lokal Hardhat[cite: 3].

### Testing & Verification Flow
1. **Validasi Data Tidak Valid (`testInvalid.js`):** Menguji penolakan payload sensor di luar rentang wajar sebelum dicatat ke blockchain.
2. **Utilitas Verifikasi Smart Contract (`tools/`):**
   * `tools/checkCode.js` — memeriksa keberadaan kontrak ter-deploy pada alamat lokal[cite: 4].
   * `tools/printStoreSig.js` — memverifikasi *signature* fungsi penyimpanan kontrak[cite: 4].
   * `tools/verifyCountAndLast.js` — memastikan jumlah total record dan data terakhir tercatat di blockchain[cite: 4].
3. **Web Dashboard (`http://localhost:3000`):**
   * Menampilkan *Latest Block*, *Total Records (on-chain)*, dan *Latest Sensor Data (MQTT)*.
   * Menampilkan daftar riwayat record beserta *Hash*, *Block*, *Tx Hash*, dan *Timestamp*.
   * Melakukan **Hash Integrity Check (Database vs Blockchain)** untuk memverifikasi status integritas data (`Verified`, `Tampered`, dan `Not on-chain`).
