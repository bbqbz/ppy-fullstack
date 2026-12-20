#!/usr/bin/env node
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { keccak_256 } from "@noble/hashes/sha3";

const FACTORY = "0xc5c9fD43fAb50d17bb68f73b7F8D18917FcB7Ea0".toLowerCase();
const INIT_HASH = "0x5106e6ab3a80dda52901527b96013b732020be4146d5ae1b7d56b6db3ca82af7";
const OUT = new URL("./salts.jsonl", import.meta.url).pathname;
const WANT = Number(process.env.WANT || 32);
const TARGET = 0x07777777;

if (!isMainThread) {
  const { start, step, batch, factoryHex, initHex } = workerData;
  const buf = new Uint8Array(1 + 20 + 32 + 32);
  buf[0] = 0xff;
  buf.set(Buffer.from(factoryHex, "hex"), 1);
  buf.set(Buffer.from(initHex, "hex"), 1 + 20 + 32);
  const saltView = buf.subarray(21, 53);
  let n = BigInt(start);
  const stepN = BigInt(step);
  let checked = 0;
  const found = [];
  const t0 = Date.now();
  while (found.length < batch) {
    // write n as big-endian into last 16 bytes of salt; keep worker id in first bytes via start
    saltView.fill(0);
    let x = n;
    for (let i = 31; i >= 16; i--) {
      saltView[i] = Number(x & 0xffn);
      x >>= 8n;
    }
    // encode start/step fingerprint in high bytes
    saltView[0] = Number(step) & 0xff;
    const h = keccak_256(buf);
    // address = h[12..31]; low 28 bits
    const low28 = ((h[28] & 0x0f) << 24) | (h[29] << 16) | (h[30] << 8) | h[31];
    if (low28 === TARGET) {
      const saltHex = Buffer.from(saltView).toString("hex");
      const addrHex = Buffer.from(h.subarray(12)).toString("hex");
      found.push({ salt: "0x" + saltHex, address: "0x" + addrHex });
      parentPort.postMessage({ type: "found", salt: "0x" + saltHex, address: "0x" + addrHex, checked, ms: Date.now() - t0 });
    }
    n += stepN;
    checked++;
    if ((checked & 0xfffff) === 0) {
      parentPort.postMessage({ type: "progress", checked, ms: Date.now() - t0, found: found.length });
    }
  }
  parentPort.postMessage({ type: "done", found, checked, ms: Date.now() - t0 });
} else {
  const workersN = Math.max(1, Math.min(cpus().length, 8));
  const existingLines = existsSync(OUT) ? readFileSync(OUT, "utf8").trim().split("\n").filter(Boolean) : [];
  const have = new Set(existingLines.map((l) => JSON.parse(l).address.toLowerCase()));
  console.log(JSON.stringify({ workers: workersN, want: WANT, existing: have.size }));
  let need = Math.max(0, WANT - have.size);
  if (need === 0) {
    console.log("enough");
    process.exit(0);
  }
  const per = Math.ceil(need / workersN);
  const t0 = Date.now();
  let totalChecked = 0;
  let got = 0;
  await Promise.all(Array.from({ length: workersN }, (_, i) => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), {
      workerData: {
        start: String(BigInt(i + 1)),
        step: workersN,
        batch: per,
        factoryHex: FACTORY.slice(2),
        initHex: INIT_HASH.slice(2),
      },
    });
    w.on("message", (m) => {
      if (m.type === "progress") {
        const rate = Math.round(m.checked / (m.ms / 1000));
        console.log("progress w" + i, "checked", m.checked, "rate", rate, "/s", "found", m.found);
      } else if (m.type === "found") {
        if (!have.has(m.address.toLowerCase())) {
          appendFileSync(OUT, JSON.stringify({ salt: m.salt, address: m.address }) + "\n");
          have.add(m.address.toLowerCase());
          got++;
          console.log("FOUND", m.address, m.salt, "after", m.checked, "in", m.ms, "ms");
        }
      } else if (m.type === "done") {
        totalChecked += m.checked;
        console.log("worker", i, "done", m.checked, "in", m.ms, "ms");
        resolve();
      }
    });
    w.on("error", reject);
    w.on("exit", (code) => { if (code !== 0) reject(new Error("worker exit " + code)); });
  })));
  const ms = Date.now() - t0;
  console.log(JSON.stringify({ got, totalChecked, ms, perSec: Math.round(totalChecked / (ms / 1000)), nowHave: have.size }));
}
