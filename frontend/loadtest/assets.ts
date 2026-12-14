import { globSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const cwd = "dist/client/assets";
const patterns = ["*.js", "look.worker-*.js", "welcome-*.js", "add-*.js", "*.css"];
console.table(
  patterns.map((pattern) => {
    const files = globSync(pattern, { cwd });
    if (!files.length) throw Error(`No production assets matched ${pattern}`);
    let bytes = 0;
    let gzipBytes = 0;
    for (const file of files) {
      const data = readFileSync(`${cwd}/${file}`);
      bytes += data.length;
      gzipBytes += gzipSync(data, { level: 9 }).length;
    }
    return { pattern, files: files.length, bytes, gzipBytes };
  }),
);
