/**
 * Curated smart-contract targets for voice-driven live incident triage.
 * Callers can reference contracts by name over phone audio (e.g. "VaultWithdraw",
 * "BridgeRelayer", "PriceOracleRouter") or submit custom Solidity source code.
 */
export const CONTRACT_TARGETS = {
  VaultWithdraw: {
    name: "VaultWithdraw.sol",
    aliases: ["vaultwithdraw", "vault withdraw", "vault", "withdraw", "eth vault", "treasury vault"],
    chain: "Ethereum Mainnet",
    address: "0x7a25...488D",
    tvlAtRisk: "$18.4M",
    source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract VaultWithdraw {
    mapping(address => uint256) public balances;
    address public owner;

    constructor() {
        owner = msg.sender;
    }

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw(uint256 amount) external {
        require(balances[msg.sender] >= amount, "insufficient");
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
        balances[msg.sender] -= amount;
    }

    function emergencySweep(address payable to) external {
        require(tx.origin == owner, "not owner");
        to.send(address(this).balance);
    }
}`,
  },

  BridgeRelayer: {
    name: "BridgeRelayer.sol",
    aliases: ["bridgerelayer", "bridge relayer", "bridge", "relayer", "cross-chain", "crosschain"],
    chain: "Arbitrum / Base Bridge",
    address: "0x4B91...9E02",
    tvlAtRisk: "$42.1M",
    source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract BridgeRelayer {
    address public relayerSigner;

    function executeMessage(
        address target,
        bytes calldata payload,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        bytes32 digest = keccak256(abi.encodePacked(target, payload));
        address recovered = ecrecover(digest, v, r, s);
        require(recovered == relayerSigner, "bad sig");
        target.delegatecall(payload);
    }

    function setRelayer(address nextRelayer) external {
        require(tx.origin == relayerSigner, "unauthorized");
        relayerSigner = nextRelayer;
    }
}`,
  },

  PriceOracleRouter: {
    name: "PriceOracleRouter.sol",
    aliases: ["priceoraclerouter", "price oracle", "oracle", "router", "amm", "lending"],
    chain: "Optimism Lending Pool",
    address: "0x91cF...2A19",
    tvlAtRisk: "$9.7M",
    source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.7.6;

interface IUniswapV2Pair {
    function getReserves() external view returns (uint112, uint112, uint32);
}

contract PriceOracleRouter {
    IUniswapV2Pair public pair;
    address public admin;

    function getCollateralPrice() public view returns (uint256) {
        (uint112 r0, uint112 r1, ) = pair.getReserves();
        return (uint256(r1) * 1e18) / uint256(r0);
    }

    function setPair(address nextPair) external {
        pair = IUniswapV2Pair(nextPair);
    }
}`,
  },
};

export function resolveContractTarget(query = "") {
  const trimmed = String(query || "").trim();
  if (!trimmed) {
    return { ...CONTRACT_TARGETS.VaultWithdraw, custom: false };
  }

  // If caller passed raw Solidity code directly
  if (
    /pragma\s+solidity|contract\s+\w+|function\s+\w+\s*\(/i.test(trimmed)
  ) {
    const match = trimmed.match(/contract\s+(\w+)/);
    return {
      name: match ? `${match[1]}.sol` : "CustomSnippet.sol",
      chain: "Custom Submission",
      address: "inline-snippet",
      tvlAtRisk: "Custom Target",
      source: trimmed,
      custom: true,
    };
  }

  const normalized = trimmed.toLowerCase().replace(/\.sol$/i, "").trim();
  for (const [key, contract] of Object.entries(CONTRACT_TARGETS)) {
    if (
      key.toLowerCase() === normalized ||
      contract.aliases.some((alias) => normalized.includes(alias))
    ) {
      return { ...contract, custom: false };
    }
  }

  return { ...CONTRACT_TARGETS.VaultWithdraw, custom: false };
}

export function listContractTargets() {
  return Object.entries(CONTRACT_TARGETS).map(([id, c]) => ({
    id,
    name: c.name,
    chain: c.chain,
    address: c.address,
    tvlAtRisk: c.tvlAtRisk,
  }));
}
