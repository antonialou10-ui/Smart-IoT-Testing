const hre = require("hardhat");
const cfg = require("../config/contractInfo.json");

async function main() {
  const airData = await hre.ethers.getContractAt("AirQualityData", cfg.address);

  const deviceId = "esp32-air-001";
  const hash = "5ef10b04607b84cbc14a9d379a5b18208d2122c9d3e4991fec7a8ef7278753b0";

  const tx = await airData.storeData(deviceId, hash);
  console.log("⛓️ tx sent:", tx.hash);

  await tx.wait();
  console.log("✅ tx mined");

  const count = await airData.getCount();
  console.log("📦 count:", count.toString());

  const rec = await airData.getRecord(count.toNumber() - 1);
  console.log("📄 last record:", rec);
}

main().catch((e) => {
  console.error("❌ test failed:", e);
  process.exitCode = 1;
});