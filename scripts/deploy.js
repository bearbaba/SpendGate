const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

/**
 * Deploy SpendGate to QDay Aevum Testnet (chain 44005).
 *
 *   npm run deploy:aevum
 *
 * Requires the owner testnet wallet to hold tQDAY (faucet: Discord /faucet
 * or https://faucet.qday.info). Writes deployments/aevum.json with the
 * contract address, deploy tx and block for the frontend and submission.
 */

const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const EXPLORER = "https://explorer-test.qday.info";

async function main() {
  const [owner, agent] = await ethers.getSigners();
  if (!owner) throw new Error("No owner signer. Set AEVUM_OWNER_KEY or the key file (see hardhat.config.js).");

  const network = await ethers.provider.getNetwork();
  console.log(`Network: chainId ${network.chainId}`);
  if (network.chainId !== 44005n) throw new Error(`Expected Aevum Testnet (44005), got ${network.chainId}.`);

  const ownerBal = await ethers.provider.getBalance(owner.address);
  console.log(`Owner/deployer: ${owner.address}`);
  console.log(`Owner tQDAY balance: ${ethers.formatEther(ownerBal)}`);
  if (ownerBal === 0n) {
    throw new Error(
      "Owner wallet has 0 tQDAY. Claim from the Discord faucet (/faucet) or https://faucet.qday.info, then re-run."
    );
  }

  const token = new ethers.Contract(TUSD8, ["function balanceOf(address) view returns (uint256)", "function symbol() view returns (string)", "function decimals() view returns (uint8)"], ethers.provider);
  console.log(`tUSD8 at ${TUSD8}: symbol=${await token.symbol()} decimals=${await token.decimals()}`);
  console.log(`Owner tUSD8 balance: ${ethers.formatUnits(await token.balanceOf(owner.address), 6)}`);

  const SpendGate = await ethers.getContractFactory("SpendGate", owner);
  const gate = await SpendGate.deploy(TUSD8, owner.address);
  const deployTx = gate.deploymentTransaction();
  console.log(`Deploy tx: ${deployTx.hash}`);
  await gate.waitForDeployment();
  const gateAddress = await gate.getAddress();
  const receipt = await deployTx.wait();
  console.log(`SpendGate deployed: ${gateAddress} (block ${receipt.blockNumber})`);
  console.log(`Explorer: ${EXPLORER}/address/${gateAddress}`);

  // Sanity: bytecode present and token wired correctly.
  const code = await ethers.provider.getCode(gateAddress);
  if (code === "0x") throw new Error("No bytecode at deployed address.");
  const wired = await gate.token();
  if (wired.toLowerCase() !== TUSD8.toLowerCase()) throw new Error(`token() mismatch: ${wired}`);

  const record = {
    network: "QDay Aevum Testnet",
    chainId: 44005,
    rpc: "https://rpc-test.qday.info",
    explorer: EXPLORER,
    token: { symbol: "tUSD8", address: TUSD8, decimals: 6 },
    spendGate: gateAddress,
    deployTx: deployTx.hash,
    deployBlock: receipt.blockNumber,
    owner: owner.address,
    agent: agent ? agent.address : null,
    deployedAt: new Date().toISOString(),
    explorerLinks: {
      contract: `${EXPLORER}/address/${gateAddress}`,
      deployTx: `${EXPLORER}/tx/${deployTx.hash}`,
      token: `${EXPLORER}/address/${TUSD8}`,
    },
  };
  const out = path.join(__dirname, "..", "deployments", "aevum.json");
  fs.writeFileSync(out, JSON.stringify(record, null, 2));
  console.log(`Wrote ${out}`);

  // Register the demo agent policy so scripts/demo.js can run immediately.
  if (agent) {
    const U = (n) => ethers.parseUnits(String(n), 6);
    const tx = await gate.registerAgent(agent.address, U(3), U(2.5), U(10), U(1.5), 2, false);
    console.log(`registerAgent tx: ${tx.hash}`);
    await tx.wait();
    console.log(`Demo agent registered: ${agent.address} (txCap 3, purchaseCap 2.5, dailyCap 10, threshold 1.5, minEvidence 2)`);
    record.registerAgentTx = tx.hash;
    fs.writeFileSync(out, JSON.stringify(record, null, 2));
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
