---
name: ralph-plan
description: A planning and execution workflow for breaking down features into actionable steps and executing these steps iteratively. "Ralph" almost always refers to this workflow.
---

## Phase 1: Planning

When the user asks to plan a feature for Ralph (or mentions "ralph plan", "ralph", or wants a step-by-step implementation plan for automated execution), follow this process:

## Process

1. **Interview the user** to understand the feature requirements:
   - Ask clarifying questions about scope, approach, edge cases, and technical constraints
   - Understand the project structure, tech stack, and existing patterns
   - Identify dependencies between steps
   - Don't ask too many questions at once — have a conversation

2. **Produce a detailed markdown plan** with the following structure:

```markdown
## Context

[Summary of the project, tech stack, key decisions, and relevant background. This section is included in every iteration's prompt so the agent has full context.]

## Steps

- [ ] **Step 1: [Title]**

  [Detailed description of what to implement]

  **Acceptance criteria:**
  - [How to validate this step works — tests to run, behavior to verify, etc.]
  - [Each criterion should be concrete and verifiable]

- [ ] **Step 2: [Title]**

  [...]

## Notes

[Cross-cutting concerns, conventions to follow, things every step should keep in mind]
```

## Guidelines for Steps

- Each step should be **scoped to fit in a single agent session** (~one focused task)
- Steps should be **ordered by dependency** — earlier steps should not depend on later ones
- Each step should include **acceptance criteria** (how to validate the step works)
- Steps should be **atomic** — each step should leave the codebase in a working state
- Include steps for testing and validation, not just implementation
- Include file paths and specific technical details where helpful

## Saving the Plan

- Save the plan in `.ralph/` in the project root with an appropriate name for the feature
- The user may provide a custom path instead or specify the name of the plan file
- The plan file will be read and updated by the Ralph execution loop

## Important

- The plan must use markdown checkboxes (`- [ ]`) for each step — this is how Ralph tracks progress
- Step titles must follow the format `**Step N: Title**` exactly
- The Context section is critical — it's the only project context each execution iteration receives
- Be thorough in the Context section: include tech stack, project structure, conventions, and any decisions made during planning

---

## Phase 2: Execution

When the user asks to **run** or **execute** a Ralph plan (e.g., "ralph run", "ralph execute", "run the plan", "execute the plan", "continue the plan"), use the agent team approach described below.

### Identifying the Plan File

The user may specify a plan file path explicitly (e.g., "ralph run docs/my-plan.md") or it may be obvious from context (e.g., a document just discussed). If no path is specified or inferrable, check `.ralph/*.md` for any incomplete plan files and ask the user to confirm.

Any markdown file can serve as a Ralph plan — it doesn't need to follow the exact Ralph planning format. The worker will read the file, understand the current state, and figure out what to do next.

### Execution Modes

- **Default (continuous):** Run steps until the plan is complete or no progress is detected. Triggered by: "ralph run", "ralph execute", "run the plan".
- **Step-by-step:** Run exactly one step, then pause and report back to the user. Triggered by: "ralph step", "ralph run 1", "run one step", "run the next step", or any phrasing that implies running a single step and pausing.
- **N iterations:** Run up to N steps. Triggered by: "ralph run N", "run N steps", "run ralph with N iterations".

### How to Execute

Use any appropriate work delegation feature to execute each step in an isolated session. Prefer interactive features that allow the user to follow along if available (e.g. teammates, parallel sessions) and fallback to non-interactive features otherwise (e.g. Task, subagents, subprocesses). As a last resort, you may execute the work yourself directly if no such feature is available, but you should then validate with the user first.

**For each iteration:**

1. **Pre-flight check:** Verify git working tree is clean (`git status --porcelain`). If dirty, ask the user to commit or stash before continuing.

2. **Snapshot the plan:** Read the plan file and count checked (`- [x]`) vs unchecked (`- [ ]`) steps.

3. **Spawn a new worker:**
   - Name (if required): "ralph-worker-#" (increment # each time)
   - Model (if configurable): same as yours, unless directed otherwise
   - Use this prompt:

   ```
   You are executing the next step of a multi-step implementation plan.

   ## Instructions

   1. Read the plan file at `{PLAN_PATH}`.
   2. Find the step that makes the most sense to be worked on next. THIS MAY NOT BE THE FIRST IN THE LIST! Browse the code and docs as needed to fully understand what's next.
   3. Depending on the size of the steps, you may decide to combine some, or implement only part of one. Make sure you can do that in a single context window.
   4. Proceed to build.
   5. Validate your work — run tests, build, lint, whatever is appropriate for this project. You may want to try the feature yourself if appropriate tools are available to you.
   6. Update the plan file at `{PLAN_PATH}` to mark your progress (check boxes, notes, etc.). You may also add implementation details that you think will be useful in future iterations (file names to read, design choices that aren't part of the original plan...)
   7. Commit your changes but do not push. NEVER add a co-author to the commit.

   **IMPORTANT: Always leave the codebase in a working state before terminating. It is better to not implement a feature than implement something with bugs.**
   If you struggle with making a step work, consider whether you can revert some of your changes so that the step is at least partially complete.
   Then, update the plan accordingly, and add details about your progress: which part works, what you tried, what issues you faced, maybe ideas about things you could have attempted instead.
   If all else fails, do a git reset to revert all your changes. Again, document what you tried to give the next iteration a better chance at succeeding, then terminate.

   When you are done, send a message to "team-lead" via SendMessage summarizing what you did, which step(s) you completed, and any issues encountered. Then shut down.
   ```

4. **Wait for the worker to complete**

5. **Check progress:** Check the worker successfully committed and updated the plan file, and the working directory is still clean.

6. **Report to user:** Briefly summarize: which step(s) were completed, the latest git commit, and how many steps remain.

7. **Move on to the next iteration:** If the plan isn't yet complete and you haven't yet run the number of iterations requested, spawn a new worker for the next step (i.e. go back to step 3).
   - If no progress was made in this iteration, you may try the iteration again with a new worker.
   - If the problem isn't likely to be solved with a new attempt (i.e. there is a legitimate blocker), stop and escalate to the user instead.
   - If no progress is made after 2 attempts, stop and escalate to the user regardless.

### Important Behaviors

- **Always check git status before spawning.** If dirty, stop and ask the user — never spawn a worker on a dirty tree.
- **No-progress detection is critical.** If two consecutive iterations make no progress, stop and escalate to the user rather than burning context.
- **The user can interrupt at any time.** Between iterations, the codebase should always be in a clean committed state.
- **Don't duplicate the worker's job.** Your role as the lead is to orchestrate: spawn, monitor, check progress, re-spawn. Don't read code or make changes yourself during execution.
- **One worker at a time.** Since workers modify the same git tree, never run two ralph workers concurrently. Wait for the current worker to finish and commit before spawning the next.

### Tips

- Replace `{PLAN_PATH}` in the worker prompt template with the actual plan file path before spawning
