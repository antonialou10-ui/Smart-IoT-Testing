const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");

async function main() {
  const AirQualityData = await ethers.getContractFactory("AirQualityData");
  const contract = await AirQualityData.deploy();
  await contract.deployed();

  console.log("✅ AirQualityData deployed to:", contract.address);

  // Tulis otomatis alamat contract ke config/contractInfo.json
  const cfgDir = path.join(__dirname, "..", "config");
  fs.mkdirSync(cfgDir, { recursive: true });

  const cfg = {
    address: contract.address,
    abiPath: "artifacts/contracts/AirQualityData.sol/AirQualityData.json",
    networkUrl: "http://127.0.0.1:8545",
  };
  fs.writeFileSync(path.join(cfgDir, "contractInfo.json"), JSON.stringify(cfg, null, 2));
  console.log("📝 Updated config/contractInfo.json");
}

main().catch((error) => {
  console.error("❌ Deploy failed:", error);
  process.exitCode = 1;
});