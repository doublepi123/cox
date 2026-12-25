import { pathToFileURL } from "node:url";

import { checkDshRuntimeLock, updateDshRuntimeLock } from "./lib/dsh-runtime-lock.ts";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...rest] = process.argv.slice(2);
  try {
    if (mode === "--check" && rest.length === 0) {
      const result = await checkDshRuntimeLock();
      console.log(`DSH runtime lock verified for ${result.dshVersion}.`);
    } else if (mode === "--update" && rest.length === 0) {
      const result = await updateDshRuntimeLock();
      console.log(`Updated DSH runtime lock for ${result.dshVersion}.`);
    } else {
      console.error("Usage: node scripts/dsh-runtime-lock.ts --check|--update");
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
