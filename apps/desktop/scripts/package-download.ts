import { setTimeout as delay } from "node:timers/promises";

const attempts = 3;

export async function downloadPackagingAsset(
  url: string,
  fetchAsset: typeof fetch = fetch,
  wait: (milliseconds: number) => Promise<unknown> = delay,
) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let response: Response;
    try {
      response = await fetchAsset(url, { signal: AbortSignal.timeout(120_000) });
    } catch (error) {
      if (attempt === attempts) throw error;
      console.warn(`Packaging download transport failed (${attempt}/${attempts}): ${url}`);
      await wait(1_000 * attempt);
      continue;
    }
    if (response.ok) {
      try {
        return Buffer.from(await response.arrayBuffer());
      } catch (error) {
        if (attempt === attempts) throw error;
        console.warn(`Packaging download body failed (${attempt}/${attempts}): ${url}`);
        await wait(1_000 * attempt);
        continue;
      }
    }
    await response.body?.cancel().catch(() => undefined);
    if (
      attempt === attempts ||
      (response.status !== 408 && response.status !== 429 && response.status < 500)
    ) {
      throw new Error(`Download failed (${response.status}): ${url}`);
    }
    console.warn(`Packaging download HTTP ${response.status} (${attempt}/${attempts}): ${url}`);
    await wait(1_000 * attempt);
  }
  throw new Error("Packaging download attempts exhausted.");
}
