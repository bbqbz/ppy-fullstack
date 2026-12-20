import fs from "fs";
import { createRequire } from "module";
import { ethers } from "ethers";
const require = createRequire(import.meta.url);
const solc = require("/workspace/ppy-deploy/node_modules/solc");
const source = fs.readFileSync("/workspace/ppy-deploy/vanity777/probe.sol", "utf8");
const input = {
  language: "Solidity",
  sources: { "Probe.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "shanghai",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errs = (out.errors || []).filter((e) => e.severity === "error");
if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
const art = out.contracts["Probe.sol"]["Create2Probe"];
const iface = new ethers.Interface(art.abi);
const impl = "0x0AaEF694cFf80A59586e6FDAAafe3B346f934874";
const factory = "0x47a6B2D6f0d61B016D776C566DE7982952C754AA";
const salt = ethers.id("debug-clone-3");
const makeData = iface.encodeFunctionData("make", [impl, salt]);
const tokenIface = new ethers.Interface([
  "function launcher() view returns (address)",
  "function initialize(string,string,string,string,string,string,string,address)",
]);
const payload = {
  probeDeploy: "0x" + art.evm.bytecode.object,
  makeData,
  initData: tokenIface.encodeFunctionData("initialize", ["n", "s", "", "", "", "", "", factory]),
  launcherSel: tokenIface.encodeFunctionData("launcher", []),
  factory,
  impl,
  salt,
};
fs.writeFileSync("/tmp/debug-payload.json", JSON.stringify(payload));
console.log("ok", salt);
