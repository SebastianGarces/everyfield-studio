---
name: decisions
description: "Apply when a task has an ambiguity that changes what gets built. Rule it yourself when it is reversible, record the ruling where the next agent will find it, and keep going. Escalate only irreversible or product-direction questions."
---

# Decisions

Do not stop for questions you can answer. A wrong reversible ruling costs one fix; a stalled
task costs a day (`principle-never-block-on-the-human`).

- **Code ruling** (naming, structure, a choice inside your owning paths): decide, and record what you decided, why,
  and how to revert it in the decision log (not set up yet).
- **Product ambiguity** (behavior, editing or publishing workflow, privacy): read the current spec and requirements
  for the feature. Do not rewrite the spec or treat a proposed change as permission. Record the concrete proposed
  change and the affected feature in the task review; the product owner reviews accepted contract changes before
  implementation. Continue independent authorized work while that decision is pending.
- **Escalate** irreversible or external actions (publishing to a real channel, deleting media, schema changes that
  drop data), a conflict with current approved behavior, or sensitive scope to the product owner
  (ask the owner in the current session), then end your turn; you resume with the answer. Local
  implementation naming/structure choices stay inside the current contract.
