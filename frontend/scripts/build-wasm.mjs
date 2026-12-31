/* wasm/cfd.c → components/vent/kernel.ts (바이너리를 글자로 담아 따로 내려받지 않게 한다) */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
execFileSync("clang", ["--target=wasm32", "-O3", "-ffast-math", "-msimd128", "-mbulk-memory", "-nostdlib", "-Wl,--no-entry", "-Wl,--import-memory", "-Wl,--global-base=1024", "-Wall", "-Wl,-z,stack-size=16384", "-o", "cfd.tmp.wasm", "wasm/cfd.c"], { stdio: "inherit" });
const b = readFileSync("cfd.tmp.wasm");
rmSync("cfd.tmp.wasm");
writeFileSync("components/vent/kernel.ts", `/* wasm/cfd.c 에서 만든 파일. 손으로 고치지 말고 node scripts/build-wasm.mjs */\nexport const KERNEL = "${b.toString("base64")}";\n`);
console.log(b.length, "bytes");
