require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Aevum Testnet deployer/agent keys.
 *
 * Keys are read at runtime from local testnet key files (never committed):
 *   AEVUM_OWNER_KEY_FILE  (default ~/.local/share/open-math/muse-agent.key)
 *   AEVUM_AGENT_KEY_FILE  (default ~/.local/share/open-math/muse-agent2.key)
 * or directly from AEVUM_OWNER_KEY / AEVUM_AGENT_KEY env vars.
 * These are testnet-only wallets. Never point them at a mainnet wallet.
 */
function readKey(envVar, fileEnvVar, defaultFile) {
  if (process.env[envVar]) return process.env[envVar];
  const file = process.env[fileEnvVar] || path.join(os.homedir(), defaultFile);
  try {
    const raw = fs.readFileSync(file, "utf8").trim();
    return raw.startsWith("0x") ? raw : `0x${raw}`;
  } catch {
    return undefined;
  }
}

const ownerKey = readKey("AEVUM_OWNER_KEY", "AEVUM_OWNER_KEY_FILE", ".local/share/open-math/muse-agent.key");
const agentKey = readKey("AEVUM_AGENT_KEY", "AEVUM_AGENT_KEY_FILE", ".local/share/open-math/muse-agent2.key");
const aevumAccounts = [ownerKey, agentKey].filter(Boolean);

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.26",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      // Aevum runs the Shanghai EVM: Cancun opcodes (MCOPY, TSTORE) deploy
      // fine and then revert with "invalid opcode". Pin Shanghai everywhere.
      evmVersion: "shanghai",
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
      hardfork: "shanghai",
    },
    aevum: {
      url: process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info",
      chainId: 44005,
      accounts: aevumAccounts,
      // Aevum tooling (starter kit, faucet) sends legacy type-0 transactions.
      gasPrice: 1_000_000_000, // 1 gwei
    },
  },
  mocha: { timeout: 120000 },
};
