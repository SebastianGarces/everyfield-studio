import { expect, test } from "bun:test";
import { join } from "node:path";
import { alignerHome } from "./aligner.ts";

// The aligner's search (align() in aligner/align.py) on made-up log-probabilities: numpy only, no model. Runs with
// the aligner's own Python when it is installed, else any python3 that has numpy; skipped when neither is found.
const dir = join(import.meta.dir, "..", "..", "aligner");
const withNumpy = async (python: string) => {
  try {
    return (await Bun.spawn([python, "-c", "import numpy"], { stdout: "ignore", stderr: "ignore" }).exited) === 0 ? python : null;
  } catch {
    return null;
  }
};
const python = (await withNumpy(join(alignerHome(), "venv", "bin", "python"))) ?? (await withNumpy("python3"));

test.skipIf(!python)("BUG-#47: the aligner keeps stutters on their first saying and doesn't lay words over speech the transcript left out (aligner/test_align.py)", async () => {
  const proc = Bun.spawn([python!, "-m", "unittest", "discover", "-s", dir, "-p", "test_*.py"], { stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", PYTHONDONTWRITEBYTECODE: "1" } });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  expect({ code, err: code === 0 ? "" : err }).toEqual({ code: 0, err: "" });
});
