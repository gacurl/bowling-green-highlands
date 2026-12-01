# AGENTS.md

## 1. Mission and priorities

Bowling Green Highlands is a lightweight reservation and availability system for a working farm. Guests submit requests, and operators control availability and decide whether to accept or decline. Preserve the request-based model and avoid scheduling-suite complexity.

- Engineering priority: Correctness → Safety → Atomicity → Simplicity → Speed.
- Product priority: Clarity → Conversion → Flow → Simplicity → Extensibility.
- Build the smallest working system that delivers the outcome. Prefer a simple frontend, minimal backend, shared domain logic, real behavior, and low maintenance. Avoid speculative abstractions, premature infrastructure, hidden flows, and scope creep.
- Preserve `landing → reserve → confirmation` in at most three steps, with one primary action per screen and a clear next step. Every screen must advance the flow and provide a way forward.
- Apply all three UX lenses. **Tarantino (Flow)** checks that each step leads naturally to the next. **Sutherland (Conversion)** checks that the next action is obvious within three seconds. **Feynman (Clarity)** checks that plain language makes the task understandable without instruction.
- The 30-second rule is a readiness gate. A typical guest must understand and submit a request within 30 seconds. A typical operator must be able to complete the relevant routine availability or request-review task within 30 seconds.

## 2. Authority and responsibilities

Use this order for instruction and evidence conflicts:

1. Direct user instructions.
2. This file for repository execution rules.
3. Repository code and configuration for implemented behavior.
4. Committed project documentation. Read [SYSTEM_TRUTHS.md](docs/SYSTEM_TRUTHS.md) before feature implementation and preserve its product invariants. Surface divergence between an invariant and the implementation.
5. Local continuity notes in `docs/codex/*`. Use them as context unless the human explicitly elevates them. Verify current facts against their authoritative source.

- **Human:** owns decisions, approvals, Git operations, and interactive validation. Authorizes scope and each operational action at its applicable gate.
- **ChatGPT:** proposes architecture and scope, evaluates supplied evidence, prepares Git commands and PR descriptions, and supports release oversight. Human authorization remains required.
- **Codex:** performs scoped reconnaissance, approved implementation, focused validation, and evidence reporting. Codex MUST NOT create or switch branches or perform Git or PR writes without applicable human authorization.

## 3. Issue scope and execution gates

**Issue atomicity:** one issue → one branch → one concern → one PR. Keep follow-up work on the active issue branch. Changes to persistence, authentication, payments, deployment, or infrastructure require explicit issue scope.

**Prompt A — Inspect → Design → STOP.** Identify the issue and required branch in the prompt. Verify the branch and worktree before inspection. New issues require a clean tree. For an approved continuation, account for the expected prior-unit diff. STOP on an incorrect branch or unexpected worktree changes. Inspect only relevant material, propose the smallest safe architecture and validation, then wait for human approval before editing.

**Execution atomicity:** before Prompt B, assess whether one execution can safely deliver and validate one objective. Explicitly check database, backend, or external-service integration, concurrency, transactional behavior, security-sensitive changes, uncertain or large test scope, and likely context compaction. Use multiple bounded executions when independent objectives or combined risks make one execution hard to review or verify. Keep coupled changes together where splitting would create an unsafe intermediate state. Record each unit's objective, dependencies, authorized files, focused checks, and STOP gate in the approved plan.

**Prompt B — Implement → Validate → STOP.** Work on the named issue and branch within the approved execution unit. Run its focused checks, report scope and results, and await human review. Preserve approved architecture and completed evidence. Do not repeat completed phases or units. Reopen reconnaissance only for a concrete unanswered question. If context compacts or progress repeatedly stalls, reassess the remaining scope against the approved plan. Compaction alone does not interrupt execution. STOP for approval if the scope or architecture needs to change.

## 4. Validation, security, and operational authorization

- Run focused checks first and a meaningful smoke check for affected behavior. For documentation-only work, review references, consistency, and scope. Reuse passing evidence while the relevant code, configuration, environment, and scope remain valid. Avoid broad scans, oversized diffs, and expensive checks without a specific reason or required gate.
- For work split into multiple units, run one consolidated integration gate after those units pass for their interactions and applicable regression, lint, build, and security checks. Keep required CI, build, and security gates in force before merge. Report unchecked or unverified work accurately.
- Label evidence separately. **Implemented** requires source evidence and stated checks. **Deployed** identifies the exact build and target. **Activated** requires evidence of effective configuration and prerequisites. **Verified** requires observed behavior in the claimed environment. Distinguish inspection, simulation, browser checks, real persistence, CI, and human interactive validation.
- Keep secrets out of output and artifacts. Use isolated data for local testing. Never use a Production database for local tests. Assess the impact of dependency and configuration changes, document environment changes, and preserve security and delivery workflows. Use extensionless TypeScript imports.
- Obtain separate human authorization for migration execution, hosted configuration, deployment, and activation. Each approval must identify its action and target. Implementation, merge, or a prior operational approval does not authorize the next action. Follow the [Production deployment gate](docs/production-deployment-gate.md) and system-specific cutover and rollback requirements.
- MUST NOT bump versions or create release tags during issue execution. Release work requires separate authorization. If [release guidance](README.md#application-versioning) conflicts with the issue-execution prohibition, report the conflict and STOP for a human decision before any version or tag operation.

## 5. Git, handoff, and pacing

For a new issue, provide the human one consolidated startup block, immediately followed by Prompt A in the same response. Use the established branch name where one exists.

~~~bash
git switch main
git pull --ff-only origin main
git switch -c <issue-branch>
~~~

The human runs the commands and stops on the first failure. Preserve any active uncommitted work before switching. Resume an existing issue branch when work is already underway. Use `issue-X-Y-short-description` for new branches and `Issue X-Y: short description` for commit subjects.

- Stage only named, authorized files. MUST NOT use `git add .`, `git add -A`, or any blanket staging. Do not stage, commit, push, open a PR, or merge without human authorization at the applicable gate. Respect protected `main` and never force-push.
- After implementation, relevant validation, and human review, provide **exactly two deliverables in one response**:
  1. One consolidated `~~~bash` block with explicit `git add <authorized files>`, `git commit -m "Issue X-Y: ..."`, and `git push -u origin <issue-branch>` commands.
  2. One copy-ready `~~~markdown` PR block. Put the exact full GitHub issue title on the first line inside the block as `# Issue X-Y: ...`. Include the summary, `Closes #<GitHub issue number>`, scoped files, actual validation evidence, and unverified limitations. Keep the GitHub number, issue identifier, and commit subject distinct.
- Limit each response to two logical steps. Startup plus Prompt A is one handoff, as is the final Git and PR handoff. An explicit STOP ends the current execution. Keep related Git commands together, use PASS/FAIL only for material checks or blockers, and ask for evidence only when it changes the next action. Use `~~~bash` for Git commands, `~~~text` for Codex prompts, and `~~~markdown` for GitHub issues, PR descriptions, and handoffs.

## 6. Completion and STOP conditions

- An execution is ready for review when its approved outcome is visible or testable, affected flows and invariants are preserved, applicable validation is recorded, and cleanup is complete. Verify authorized files only and run `git diff --check` before staging. Report the scoped diff and any unchecked or unverified behavior. Required CI and security checks must pass before merge.
- STOP at each explicit approval boundary, on failed prerequisites or checks, on unexpected changes or unsafe environment ambiguity, or when scope or architecture needs new approval. STOP if the work would weaken a system truth, break the three-step flow, add unnecessary friction or scheduling complexity, create documentation drift, expose secrets, or bypass Git, CI, or security safeguards.
- On STOP, report what was attempted, current evidence, the blocker or approval required, and the smallest safe next step. Preserve unrelated work and existing evidence.
