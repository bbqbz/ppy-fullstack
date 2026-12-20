
import fs from "fs";
import { createRequire } from "module";
import { ethers } from "ethers";
const require = createRequire(import.meta.url);
const solc = require("solc");
const source = fs.readFileSync(new URL("./probe.sol", import.meta.url), "utf8");
const input = {
  language: "Solidity",
  sources: { "Probe.sol": { content: source } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "shanghai", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const err = (out.errors || []).filter((e) => e.severity === "error");
if (err.length) throw new Error(err.map((e) => e.formattedMessage).join("\n"));
const art = out.contracts["Probe.sol"]["Create2Probe"];
const used = new Set([
  "0x05000000000000000000000067656be1000000000000000000000000000099c5",
  "0x05000000000000000000000067656be10000000000000000000000000001957d",
]);
let salt;
for (const line of fs.readFileSync("salts-7777.jsonl", "utf8").trim().split("\n")) {
  const row = JSON.parse(line);
  if (!used.has(row.salt.toLowerCase())) { salt = row; break; }
}
const iface = new ethers.Interface(art.abi);
const makeData = iface.encodeFunctionData("make", ["0x7ce05C3BaB7C9A966deDEdc8748467655E84938b", salt.salt]);
fs.writeFileSync("/tmp/probe-tx.json", JSON.stringify({
  deployData: "0x" + art.evm.bytecode.object,
  makeData,
  salt,
}));
console.log("salt", salt.address);
