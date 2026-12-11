const express = require("express");
const path = require("path");
const http = require("http");
const fs = require("fs");
const crypto = require("crypto");
const mqtt = require("mqtt");

const app = express();
const PORT = 3000;

// Hardhat local RPC
const HARDHAT_RPC_HOST = "127.0.0.1";
const HARDHAT_RPC_PORT = 8545;

// MQTT (sama dengan sensor.js dan subscriber.js)
const BROKER_URL = "mqtt://broker.hivemq.com";
const TOPIC = "jaliko/smart-air/air/data";

// Database sederhana yang ditulis oleh subscriber.js
const DB_FILE = path.join(__dirname, "air-quality-data.jsonl");

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

// Serve ethers v5 UMD build
app.get("/ethers.js", (req, res) => {
  res.sendFile(
    path.join(__dirname, "node_modules", "ethers", "dist", "ethers.umd.min.js")
  );
});

// Provide contract address + ABI to the UI
app.get("/contract-ui.json", (req, res) => {
  try {
    const cfg = JSON.parse(
      fs.readFileSync(path.join(__dirname, "config", "contractInfo.json"), "utf8")
    );

    const artifact = JSON.parse(
      fs.readFileSync(path.join(__dirname, cfg.abiPath), "utf8")
    );

    res.json({
      address: cfg.address,
      abi: artifact.abi,
    });
  } catch (e) {
    res.status(500).json({
      error: "Failed to read contract config/ABI",
      detail: e.message,
    });
  }
});

// RPC proxy to avoid browser CORS issues
app.post("/rpc", (req, res) => {
  const data = JSON.stringify(req.body);

  const options = {
    hostname: HARDHAT_RPC_HOST,
    port: HARDHAT_RPC_PORT,
    path: "/",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(data),
    },
  };

  const proxyReq = http.request(options, (proxyRes) => {
    let body = "";
    proxyRes.on("data", (chunk) => (body += chunk));
    proxyRes.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      res.send(body);
    });
  });

  proxyReq.on("error", (err) => {
    res.status(500).json({
      error: "RPC proxy failed (is Hardhat node running?)",
      detail: err.message,
    });
  });

  proxyReq.write(data);
  proxyReq.end();
});

// ===== Database (air-quality-data.jsonl) =====
// Rumus hash HARUS sama persis dengan hashReading() di subscriber.js
function hashReading(d) {
  const canonical = JSON.stringify([
    d.deviceId,
    d.gasRaw,
    d.gasPpm,
    d.temperature,
    d.humidity,
    d.timestamp,
  ]);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

// Baca data dari database, lalu hitung ulang hash dari isi datanya.
// "hash"           = hash yang tersimpan saat data diterima
// "recomputedHash" = hash yang dihitung sekarang dari data yang ada di file
// Kalau data diubah, recomputedHash tidak lagi sama dengan hash di blockchain.
function readRecords(limit) {
  if (!fs.existsSync(DB_FILE)) return { total: 0, records: [] };

  const lines = fs
    .readFileSync(DB_FILE, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "");

  const records = [];
  for (const line of lines.slice(-limit)) {
    try {
      const r = JSON.parse(line);
      const recomputedHash = hashReading(r);
      records.push({ ...r, recomputedHash, hashMatches: recomputedHash === r.hash });
    } catch (_) {
      // lewati baris yang rusak
    }
  }

  return { total: lines.length, records };
}

// GET /records?limit=50  (urutan: terlama -> terbaru)
app.get("/records", (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 500);
  try {
    res.json(readRecords(limit));
  } catch (e) {
    res.status(500).json({ error: "Failed to read database", detail: e.message });
  }
});

// ===== MQTT latest sensor cache (in-memory) =====
let latestSensor = null;
let latestSensorUpdatedAt = null;

const mqttClient = mqtt.connect(BROKER_URL, {
  connectTimeout: 10_000,
  reconnectPeriod: 2_000,
});

mqttClient.on("connect", () => {
  console.log("✅ Server connected to MQTT:", BROKER_URL);
  mqttClient.subscribe(TOPIC, (err) => {
    if (err) console.error("❌ Server MQTT subscribe error:", err.message);
    else console.log("👂 Server listening MQTT topic:", TOPIC);
  });
});

mqttClient.on("message", (topic, message) => {
  try {
    latestSensor = JSON.parse(message.toString());
    latestSensorUpdatedAt = new Date().toISOString();
  } catch (_) {
    // ignore invalid payloads
  }
});

mqttClient.on("reconnect", () => console.log("🔄 Server reconnecting MQTT..."));
mqttClient.on("error", (err) => console.error("❌ Server MQTT error:", err.message));

app.get("/latest-sensor", (req, res) => {
  res.json({
    latest: latestSensor,
    updatedAt: latestSensorUpdatedAt,
  });
});

// Hanya bisa dibuka dari komputer ini (aman di Wi-Fi kelas)
app.listen(PORT, "127.0.0.1", () => {
  console.log(`🚀 Dashboard running at http://localhost:${PORT}`);
});