---
name: maintain-formal-verification
description: "Apply when a diff touches a path named in any .agents/skills/formal-*/map.json, or a formal/ model: update the model and map, rerun the formal check, the conformance test and the trace replay, and file a task for a real weakness by its id only."
---

# Maintain formal verification

A formal model is worth what its tie to the code is worth. When code it models changes, the model changes in the
same branch, or the check proves something about code that no longer exists.

`<formal-cmd>` below is the repo's one formal check command (not built yet; no permissions code exists);
`<tracker>` is the private task tracker (not set up yet; ask the owner where tasks and proofs are recorded). See
`.agents/skills/create-formal-verification-skill/SKILL.md` for the layout.

## When it applies

Your diff touches a file named in a map, or a model under `formal/`. List the mapped files:

```sh
node -e 'for (const f of require("fs").globSync(".agents/skills/formal-*/map.json")) { const m = JSON.parse(require("fs").readFileSync(f)); for (const e of [...m.actions, ...(m.rules ?? []), ...m.properties]) for (const c of e.code) console.log(c.file, c.function, "<-", e.name, f) }' | sort -u
```

Today that is the permissions map (`.agents/skills/formal-permissions/map.json`). Until the permissions model and code
exist its entries are placeholders and the list is empty.

Once it exists, a pre-push or CI step (none yet; run `bun run typecheck`) should enforce this:
fail a branch that changes, deletes or renames a mapped file without changing that map or the model folder its
`"model"` names, and list the files. When you followed the steps below and the behavior did not change, so neither the
model nor the map needs an edit, add the trailer `Formal-model: unchanged` to a branch commit's message; the step then
passes and names that commit.

## Steps

1. **Decide whether the behavior changed.** Read the map entries for each function you touched and the model
   operators they point to. A refactor that keeps every allow and refuse the same changes only the map. A change to
   who may do what, when a check runs, or which state a step reads changes the model.
2. **Update the model** in `formal/<subsystem>/`: the action's guard or effect, or the rule operator the action and the
   outcome table share. A new operation is a new action in `Next` and new outcome rows. A new requirement or ruling may
   add a property; give it a letter in the subsystem skill.
3. **Update the map** (`.agents/skills/formal-<subsystem>/map.json`) for every moved, renamed, added or removed
   function, action, rule or property, with its requirement or decision ids.
4. **Rerun the formal check:** `<formal-cmd>`. It must pass every property, report the outcome table and the traces
   current and pass the map check. When you changed the model on purpose, run `<formal-cmd> --write` and read the
   `outcomes.json` diff: each changed row is a permission that changed, and it must be the one you meant. The same
   run regenerates `traces.json`; any model change can reshuffle every behavior, so do not read that diff line by line,
   but the command must still report that the traces cover every action. A new action in `Next` must be added to the
   subsystem's `SIMULATIONS` entry (its translation and its coverage list).
5. **Rerun the conformance test** on a throwaway local Postgres (see `.agents/skills/verify/SKILL.md`) with
   `bun test <conformance test file>`. A row that fails means the code and the model disagree: fix whichever is wrong
   for this task.
6. **Rerun the trace replay** the same way, after regenerating the traces. It must pass when the model or a mapped path
   changed, and when a new model action appears it fails until the replay has a handler for it. Replay a few fresh
   seeds too (`<formal-cmd> --traces <dir> --seed <n>`, then `FORMAL_TRACES=<dir> bun test <replay test file>`): a
   disagreement prints its seed, and a code weakness it finds is handled as below.
7. **Keep the demonstrations working.** If you moved a guard that a mutation in the formal workflow test edits, update
   that edit and the subsystem skill's demonstration together; never delete one to make the test pass. Run that test.
8. Say in your summary which model actions, rules or properties changed and why, name the outcome rows that changed,
   and give the trace and step counts `<formal-cmd>` printed.

## A filed nightly seed

If a nightly fresh-seed replay exists (none yet) and its incident names a seed and a
commit where the replay disagreed:

1. Reproduce it locally with the incident's commands, at its commit, and read the disagreement the replay prints: the
   behavior, the step, model and code side by side.
2. Decide which side is wrong. When the model is (it allows or refuses what the requirement or ruling says the code
   should, or it misses state the code keeps), fix the model and the map as in the steps above, regenerate, replay that
   seed green, and say in the PR that the nightly seed found a model mistake and what changed.
3. When the code is, it is a real weakness: file it in `<tracker>` as below, with the seed and the behavior number, and
   name it by its task id only everywhere public. Do not fix it in an unrelated task.

## A real weakness

When TLC finds a counterexample, or the conformance test or the trace replay a disagreement, that shows the **code**
breaks a property (not a model mistake), and fixing it is outside your task:

1. File it in `<tracker>`, with the counterexample, the property, the affected operation and how to reproduce it
   (for a replay disagreement, the seed and the behavior number). The tracker is private; that is where the detail
   lives.
2. Keep your branch green without hiding it: leave the property and the code as they are, and tell the product owner
   if the check cannot pass without a fix.
3. In anything committed or published (code comments, the model, the skill, commit messages, the summary, PR body),
   name it by task id only, for example "a weakness tracked in <task-id>". Never the route, field, input, role pair or
   steps that trigger it. Treat the repository as public (`.agents/skills/pr/SKILL.md`).
