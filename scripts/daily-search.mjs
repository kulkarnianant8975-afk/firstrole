import { setTimeout as delay } from "node:timers/promises";
import { env } from "./runtime-env.mjs";
import { advanceDaily } from "../server/api.mjs";

const continuous = process.argv.includes("--worker");
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => stop.abort());

async function wait(ms) {
  await delay(ms, undefined, { signal: stop.signal }).catch(error => {
    if (error.name !== "AbortError") throw error;
  });
}

// Each advance commits one durable step. The worker wakes on the next hour or sooner
// when a source retry becomes due. Employer discovery windows remain four hours.
do {
  try {
    while (!stop.signal.aborted) {
      const response = await advanceDaily(env);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Background job search failed.");
      console.log(JSON.stringify(result));
      if (result.status !== "running") {
        if (!continuous && result.status === "partial") process.exitCode = 1;
        break;
      }
      if (result.busy && !continuous) break;
      if (result.busy) await wait(5000);
      if (result.nextAttemptAt) {
        const waitTime = Math.max(0, result.nextAttemptAt - Date.now());
        if (!continuous && waitTime > 30_000) break;
        await wait(waitTime);
      }
    }
  } catch (error) {
    console.error(error.message);
    if (!continuous) process.exitCode = 1;
  }
  if (continuous && !stop.signal.aborted) {
    const hour = 60 * 60 * 1000;
    const nextHour = Math.floor((Date.now() + 30 * 60_000) / hour + 1) * hour - 30 * 60_000;
    await wait(nextHour - Date.now());
  }
} while (continuous && !stop.signal.aborted);
