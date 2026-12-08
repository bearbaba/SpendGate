const { ethers } = require("hardhat");

/** Read-only Aevum status check: chain, balances, deployment sanity. */

const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";

async function main() {
  const signers = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const block = await ethers.provider.getBlockNumber();
  console.log(`Chain ID: ${network.chainId} · Block: ${block}`);

  const token = new ethers.Contract(TUSD8, ["function balanceOf(address) view returns (uint256)"], ethers.provider);
  const names = ["owner", "agent"];
  for (let i = 0; i < signers.length; i++) {
    const s = signers[i];
    const gas = await ethers.provider.getBalance(s.address);
    const bal = await token.balanceOf(s.address);
    console.log(`${names[i] || `signer${i}`}: ${s.address} — ${ethers.formatEther(gas)} tQDAY, ${ethers.formatUnits(bal, 6)} tUSD8`);
  }

  try {
    const deployment = require("../deployments/aevum.json");
    const gate = await ethers.getContractAt("SpendGate", deployment.spendGate);
    console.log(`SpendGate: ${deployment.spendGate}`);
    console.log(`  token(): ${await gate.token()}`);
    console.log(`  owner(): ${await gate.owner()}`);
    console.log(`  nextPaymentId: ${await gate.nextPaymentId()}`);
    console.log(`  totals — released ${ethers.formatUnits(await gate.totalReleased(), 6)}, refunded ${ethers.formatUnits(await gate.totalRefunded(), 6)}, escrowed ${ethers.formatUnits(await gate.totalEscrowed(), 6)} tUSD8`);
    console.log(`  lastReceiptHash: ${await gate.lastReceiptHash()}`);
  } catch {
    console.log("No deployments/aevum.json yet — run npm run deploy:aevum after funding the owner wallet.");
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
