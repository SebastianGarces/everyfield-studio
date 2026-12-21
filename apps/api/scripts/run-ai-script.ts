import { createDb, type Db } from "@studio/db";

/** Keep the parent alive through CLI cleanup and metering, including on repeated interrupts. */
export async function runAiScript(run: (db: Db, signal: AbortSignal) => Promise<void>) {
  const { db, close } = createDb(undefined, { max: 1 });
  const controller = new AbortController();
  const interrupt = (name: "SIGINT" | "SIGTERM") => {
    if (controller.signal.aborted) return;
    process.exitCode = name === "SIGINT" ? 130 : 143;
    controller.abort(new Error(`Interrupted by ${name}`));
  };
  const onInt = () => interrupt("SIGINT");
  const onTerm = () => interrupt("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  try {
    await run(db, controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    console.error(controller.signal.reason.message);
  } finally {
    try {
      await close();
    } finally {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
    }
  }
}
