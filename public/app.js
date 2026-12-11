let provider;
let contract;

const REFRESH_MS = 3000;
const SENSOR_STALE_MS = 15000; // sensor kirim tiap 5 detik; lebih dari 15 detik = dianggap diam

let paused = false;
let busy = false;
let again = false;

// Data terakhir dari server. Dipakai ulang saat filter diganti (tanpa fetch ulang).
const cache = { events: [], chainByHash: new Map(), db: null, dbError: null };

// ---------- Helper ----------
function esc(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function shortHash(h) {
  if (!h || typeof h !== "string") return "-";
  return h.slice(0, 10) + "..." + h.slice(-8);
}

// Ambang batas sama dengan classifyAirQuality() di subscriber.js
function classify(gasPpm) {
  if (gasPpm <= 300) return "Baik";
  if (gasPpm <= 600) return "Sedang";
  if (gasPpm <= 1000) return "Buruk";
  return "Berbahaya";
}

const AQ_CLASS = { Baik: "ok", Sedang: "mid", Buruk: "bad", Berbahaya: "danger" };

function aqPill(label) {
  if (!label) return "-";
  return `<span class="pill ${AQ_CLASS[label] || ""}">${esc(label)}</span>`;
}

// Tampilkan angka sensor; kalau bukan angka (DHT22 gagal baca) tampilkan "error"
function fmt(v, unit) {
  return typeof v === "number" && Number.isFinite(v)
    ? esc(v) + unit
    : '<span class="err">sensor error</span>';
}

function showError(id, msg) {
  const el = document.getElementById(id);
  el.style.display = "block";
  el.textContent = msg;
}

function clearError(id) {
  const el = document.getElementById(id);
  el.style.display = "none";
  el.textContent = "";
}

function val(id) {
  return document.getElementById(id).value;
}

function getRows() {
  return parseInt(val("rowsSelect"), 10) || 10;
}

// ---------- Live indicator ----------
// live    : refresh berhasil dan sensor mengirim data baru-baru ini
// idle    : terhubung ke blockchain, tapi tidak ada data sensor baru
// offline : gagal membaca blockchain
// paused  : auto-refresh dihentikan oleh pengguna
function setLive(state, detail) {
  document.getElementById("live").className = "live st-" + state;
  document.getElementById("liveText").textContent = {
    live: "LIVE", idle: "CONNECTED", offline: "OFFLINE", paused: "PAUSED",
  }[state];
  document.getElementById("liveDetail").textContent = detail || "";
}

function togglePause() {
  paused = !paused;
  document.getElementById("pauseBtn").textContent = paused ? "Resume" : "Pause";
  if (paused) {
    setLive("paused", "Auto-refresh paused");
  } else {
    requestRefresh();
  }
}

// ---------- Verifikasi hash ----------
// verified : hash hasil hitung ulang ditemukan di blockchain  -> data utuh
// tampered : data tidak cocok dengan hash yang tersimpan dan tidak ada di blockchain
// missing  : hash belum ada di blockchain (belum ter-mine / blockchain di-reset)
function verify(rec, chainByHash) {
  const ev = chainByHash.get(rec.recomputedHash);
  if (ev) return { state: "verified", ev };
  if (!rec.hashMatches) return { state: "tampered" };
  return { state: "missing" };
}

function statusBadge(v) {
  if (v.state === "verified") {
    const tip = `Block ${v.ev.blockNumber} | tx ${v.ev.transactionHash}`;
    return `<span class="pill ok" title="${esc(tip)}">✅ Verified</span>`;
  }
  if (v.state === "tampered") {
    return '<span class="pill danger" title="Isi data tidak cocok dengan hash yang tersimpan">❌ Tampered</span>';
  }
  return '<span class="pill mid" title="Hash tidak ditemukan di blockchain">⏳ Not on-chain</span>';
}

// ---------- Init ----------
async function init() {
  // Kontrol dipasang dulu supaya tetap berfungsi walau koneksi gagal
  document.getElementById("filterAQ").addEventListener("change", render);
  document.getElementById("filterStatus").addEventListener("change", render);
  document.getElementById("rowsSelect").addEventListener("change", () => {
    updateShown();
    requestRefresh(); // jumlah data berubah, ambil ulang dari server
  });
  document.getElementById("pauseBtn").addEventListener("click", togglePause);
  updateShown();

  const info = await fetch("/contract-ui.json").then((r) => r.json());
  if (info.error) {
    showError("chainError", "Failed to load contract info: " + info.error);
    setLive("offline", "Contract info not available");
    return;
  }

  document.getElementById("contractAddr").textContent = info.address;

  provider = new ethers.providers.JsonRpcProvider("/rpc");
  contract = new ethers.Contract(info.address, info.abi, provider);

  await refresh();
  setInterval(() => {
    if (!paused && !busy) refresh();
  }, REFRESH_MS);
}

function updateShown() {
  document.getElementById("shownN2").textContent = String(getRows());
}

// ---------- Latest sensor (MQTT, dari cache server) ----------
// Mengembalikan waktu pesan terakhir diterima server (atau null)
async function loadLatest() {
  const latestEl = document.getElementById("latestSensor");
  const updEl = document.getElementById("latestUpdatedAt");

  try {
    const latest = await fetch("/latest-sensor").then((r) => r.json());

    if (!latest.latest) {
      latestEl.innerHTML = "<i>No sensor message yet...</i>";
      updEl.textContent = "-";
      return null;
    }

    const s = latest.latest;
    const label = typeof s.gasPpm === "number" ? classify(s.gasPpm) : null;

    latestEl.innerHTML = `
      <b>Device:</b> <span class="pill">${esc(s.deviceId)}</span><br/>
      <b>Gas (MQ-135):</b> ${fmt(s.gasPpm, " ppm")} (ADC ${esc(s.gasRaw)}) ${aqPill(label)}<br/>
      <b>Temperature:</b> ${fmt(s.temperature, " °C")}<br/>
      <b>Humidity:</b> ${fmt(s.humidity, " %")}<br/>
      <b>Timestamp:</b> ${esc(new Date(s.timestamp).toLocaleString())}
    `;
    updEl.textContent = latest.updatedAt ? new Date(latest.updatedAt).toLocaleString() : "-";
    return latest.updatedAt || null;
  } catch (err) {
    latestEl.innerHTML = '<span class="err">Failed to load latest sensor data.</span>';
    return null;
  }
}

// ---------- Ambil data database ----------
async function loadDb() {
  try {
    const db = await fetch("/records?limit=" + getRows()).then((r) => r.json());
    if (db.error) throw new Error(db.error);
    cache.db = db;
    cache.dbError = null;
  } catch (err) {
    cache.dbError = err.message;
  }
}

// ---------- Tabel integritas (database vs blockchain) + filter ----------
function renderIntegrity() {
  const tbody = document.getElementById("dbRecords");
  tbody.innerHTML = "";

  if (cache.dbError) {
    showError("dbError", "Failed to read database records: " + cache.dbError);
    return;
  }
  clearError("dbError");
  if (!cache.db) return;

  const filterAQ = val("filterAQ");
  const filterStatus = val("filterStatus");

  // Terbaru di atas, lalu hitung status tiap data
  const all = cache.db.records
    .slice()
    .reverse()
    .map((rec) => ({ rec, v: verify(rec, cache.chainByHash) }));

  // Ringkasan dihitung dari semua data (tidak terpengaruh filter)
  const sum = { verified: 0, tampered: 0, missing: 0 };
  all.forEach((x) => sum[x.v.state]++);
  document.getElementById("sumVerified").innerText = sum.verified;
  document.getElementById("sumTampered").innerText = sum.tampered;
  document.getElementById("sumMissing").innerText = sum.missing;

  const shown = all.filter(
    (x) =>
      (filterAQ === "all" || x.rec.airQuality === filterAQ) &&
      (filterStatus === "all" || x.v.state === filterStatus)
  );

  document.getElementById("filterInfo").textContent =
    `Showing ${shown.length} of ${all.length} records`;

  if (all.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">No database records yet.</td></tr>';
    return;
  }
  if (shown.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">No records match the filter.</td></tr>';
    return;
  }

  for (const { rec, v } of shown) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${esc(new Date(rec.timestamp).toLocaleTimeString())}</td>
      <td><span class="pill">${esc(rec.deviceId)}</span></td>
      <td>${fmt(rec.gasPpm, " ppm")}</td>
      <td>${fmt(rec.temperature, " °C")}</td>
      <td>${fmt(rec.humidity, " %")}</td>
      <td>${aqPill(rec.airQuality)}</td>
      <td class="hash" title="${esc("recomputed: " + rec.recomputedHash + " | stored: " + rec.hash)}">${esc(shortHash(rec.recomputedHash))}</td>
      <td>${statusBadge(v)}</td>
    `;
    tbody.appendChild(tr);
  }
}

// ---------- Tabel blockchain (data + hasil transaksi) ----------
function renderChain() {
  const tbody = document.getElementById("records");
  tbody.innerHTML = "";
  const events = cache.events;

  if (events.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = '<td colspan="6" class="muted">No on-chain records yet.</td>';
    tbody.appendChild(tr);
    return;
  }

  const start = Math.max(0, events.length - getRows());

  for (let i = events.length - 1; i >= start; i--) {
    const ev = events[i];
    const ts = ev.args.timestamp.toNumber();

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${i}</td>
      <td><span class="pill">${esc(ev.args.deviceId)}</span></td>
      <td class="hash" title="${esc(ev.args.dataHash)}">${esc(shortHash(ev.args.dataHash))}</td>
      <td>${esc(ev.blockNumber)}</td>
      <td class="hash" title="${esc(ev.transactionHash)}">${esc(shortHash(ev.transactionHash))}</td>
      <td>${esc(new Date(ts * 1000).toLocaleString())}</td>
    `;
    tbody.appendChild(tr);
  }
}

function render() {
  renderIntegrity();
  renderChain();
}

// ---------- Refresh ----------
async function requestRefresh() {
  if (busy) {
    again = true; // jalankan lagi begitu refresh yang sedang berjalan selesai
    return;
  }
  await refresh();
}

async function refresh() {
  busy = true;

  try {
    clearError("chainError");

    const block = await provider.getBlockNumber();
    document.getElementById("block").innerText = block;

    const count = (await contract.getCount()).toNumber();
    document.getElementById("count").innerText = count;

    // Semua event DataStored = hash + hasil transaksi (block, tx hash)
    const events = await contract.queryFilter(contract.filters.DataStored(), 0, "latest");
    const chainByHash = new Map();
    events.forEach((ev) => chainByHash.set(ev.args.dataHash, ev));
    cache.events = events;
    cache.chainByHash = chainByHash;

    const updatedAt = await loadLatest();
    await loadDb();
    render();

    const clock = new Date().toLocaleTimeString();
    if (paused) {
      setLive("paused", "Auto-refresh paused");
    } else {
      const age = updatedAt ? Date.now() - Date.parse(updatedAt) : null;
      if (age !== null && age <= SENSOR_STALE_MS) {
        setLive("live", `Sensor data ${Math.round(age / 1000)}s ago · refreshed ${clock}`);
      } else {
        setLive("idle", `No sensor data in the last ${SENSOR_STALE_MS / 1000}s · refreshed ${clock}`);
      }
    }
  } catch (err) {
    console.error("Refresh error:", err);
    showError(
      "chainError",
      "Failed to read from local blockchain. Make sure Hardhat node is running and contractInfo.json has the latest deployed address."
    );
    setLive("offline", "Cannot reach the local blockchain");
  } finally {
    busy = false;
    if (again) {
      again = false;
      refresh();
    }
  }
}

init();