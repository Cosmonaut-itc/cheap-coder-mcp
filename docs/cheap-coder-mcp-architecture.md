# Cheap Coder MCP Architecture

## Overview

This document describes an architecture for using **Claude Code** and **Codex** as high-quality supervising agents while offloading simple, repetitive, read-heavy, or mechanically verifiable tasks to cheaper coding models such as **Qwen3-Coder-Next**.

The goal is **not** to replace Claude Code or Codex.

The goal is to preserve their weekly usage limits and context budget by delegating low-risk work to external models through a shared **Model Context Protocol (MCP)** server.

---

## Goals

- Keep Claude Code and Codex as the primary orchestration and review agents.
- Reduce premium-model token usage.
- Offload repository exploration and repetitive implementation work.
- Reuse the same MCP worker infrastructure from both Claude Code and Codex.
- Allow multiple specialized agents to use the same underlying cheap model.
- Keep cheap agents isolated from the main working tree.
- Make delegated tasks easy to review, test, and reject.
- Support switching between model providers without changing Claude Code or Codex configuration.

---

## Non-Goals

- Replacing Claude Code or Codex entirely.
- Allowing cheap models to make critical architectural decisions autonomously.
- Delegating high-risk security or database migration work without review.
- Giving worker agents unrestricted access to credentials or production infrastructure.
- Sending entire repositories through the premium model before delegation.

---

# High-Level Architecture

```text
                         ┌─────────────────────┐
                         │     Developer       │
                         └──────────┬──────────┘
                                    │
                  ┌─────────────────┴─────────────────┐
                  │                                   │
                  ▼                                   ▼
        ┌───────────────────┐              ┌───────────────────┐
        │    Claude Code    │              │       Codex       │
        │   Lead / Review   │              │   Lead / Review   │
        └─────────┬─────────┘              └─────────┬─────────┘
                  │                                   │
                  └─────────────────┬─────────────────┘
                                    │ MCP
                                    ▼
                       ┌──────────────────────────┐
                       │     cheap-coder-mcp      │
                       │                          │
                       │ Delegation + orchestration
                       └─────────────┬────────────┘
                                     │
                ┌────────────────────┼─────────────────────┐
                │                    │                     │
                ▼                    ▼                     ▼
        ┌───────────────┐    ┌───────────────┐     ┌───────────────┐
        │    Scout      │    │    Worker     │     │    Tester     │
        │    Qwen       │    │    Qwen       │     │    Qwen       │
        │  read-only    │    │ workspace-write│    │ workspace-write│
        └───────┬───────┘    └───────┬───────┘     └───────┬───────┘
                │                    │                     │
                └────────────────────┼─────────────────────┘
                                     ▼
                          ┌────────────────────┐
                          │ Temporary Worktree │
                          │ / Repository Tools │
                          └──────────┬─────────┘
                                     │
                                     ▼
                          ┌────────────────────┐
                          │ Tests / Diff / Log │
                          └──────────┬─────────┘
                                     │
                                     ▼
                        Claude Code / Codex
                         Final Review & Merge
```

---

# Core Design Principle

The premium model should delegate **before** reading large amounts of repository context.

Bad pattern:

```text
Claude/Codex
    ↓
Reads 40 files
    ↓
Consumes 50k+ tokens
    ↓
Sends summary/context to Qwen
```

Better pattern:

```text
Claude/Codex
    ↓
"Understand the authorization flow"
    ↓
cheap_coder.explore(...)
    ↓
Qwen reads 40 files directly
    ↓
Qwen returns a concise 1–3k token summary
    ↓
Claude/Codex continues from the summary
```

The cheap model must have its **own access to repository tools**.

---

# Components

## 1. Claude Code

Role:

- Lead engineer
- Planner
- Architectural decision maker
- High-risk implementation
- Final reviewer
- User-facing reasoning

Claude Code interacts with `cheap-coder-mcp` as an MCP tool server.

Claude does not need to know which provider hosts the cheap model.

---

## 2. Codex

Role:

- Lead engineer
- Planner
- Complex implementation
- Final reviewer
- Integration
- Validation

Codex uses the same MCP server.

This keeps the offloading infrastructure independent of either premium coding agent.

---

## 3. cheap-coder-mcp

A small MCP server, ideally implemented in TypeScript.

Responsibilities:

1. Receive delegated tasks.
2. Select the appropriate worker role.
3. Select the model/provider.
4. Prepare an isolated worktree when required.
5. Expose repository tools to the worker.
6. Run the worker agent loop.
7. Execute validation commands.
8. Return a concise structured result.
9. Clean up temporary worktrees when appropriate.

Example stack:

```text
TypeScript
Node.js / Bun
MCP SDK
OpenAI-compatible model APIs
simple-git / child_process
Zod
```

---

# Worker Roles

Multiple worker personas can use the same underlying model.

For example, all of the following could use `Qwen3-Coder-Next`.

---

## Scout

Purpose:

- Repository exploration
- Finding implementations
- Understanding flows
- Locating symbols
- Mapping dependencies

Permissions:

```text
read-only
```

Typical tasks:

- "Find where payroll calculations are performed."
- "Trace how authentication reaches this API route."
- "Find every location that writes to this database table."
- "Explain how this feature is structured."
- "Locate tests related to this module."

Expected output:

```json
{
  "summary": "...",
  "important_files": [],
  "important_symbols": [],
  "data_flow": [],
  "risks": [],
  "recommended_next_steps": []
}
```

---

## Worker

Purpose:

- Small implementations
- Mechanical refactors
- CRUD
- Repetitive changes
- Type errors
- Lint fixes

Permissions:

```text
workspace-write
```

Typical tasks:

- Rename a field across a module.
- Add a simple API handler following an existing pattern.
- Convert repeated logic into a helper.
- Fix straightforward TypeScript errors.
- Add validation matching existing code.

Worker should operate in a temporary Git worktree.

---

## Tester

Purpose:

- Add tests
- Fix tests
- Reproduce bugs
- Run targeted test suites
- Generate mocks and fixtures

Permissions:

```text
workspace-write
```

Typical tasks:

- Add unit tests for an existing function.
- Reproduce a reported edge case.
- Expand coverage around a bug fix.
- Update fixtures after a schema change.

---

## Optional: Documentation Agent

Purpose:

- README updates
- API documentation
- JSDoc
- Migration documentation
- Changelogs

Permissions:

```text
workspace-write
```

---

## Optional: Migration Worker

Use only for **mechanical migrations**, not schema or architectural decisions.

Examples:

- Rename imports.
- Update API usage after a dependency change.
- Replace deprecated helper calls.

The parent premium agent must provide exact migration instructions.

---

# MCP Tool Surface

Start small.

Recommended initial tools:

```text
cheap_coder.explore
cheap_coder.implement
cheap_coder.test
```

Additional tools can be added later.

---

## `cheap_coder.explore`

Example input:

```json
{
  "task": "Understand how employee permissions are resolved.",
  "paths": ["src/auth", "src/api"],
  "constraints": [
    "Do not modify files",
    "Identify entry points and authorization checks"
  ]
}
```

Returns:

```json
{
  "status": "completed",
  "summary": "...",
  "files_read": [
    "src/auth/permissions.ts",
    "src/api/middleware.ts"
  ],
  "important_symbols": [
    "resolvePermissions",
    "authorizeRequest"
  ],
  "findings": [],
  "recommended_next_steps": []
}
```

---

## `cheap_coder.implement`

Example input:

```json
{
  "task": "Add an optional department filter to the employee search endpoint.",
  "paths": ["src/api/employees"],
  "constraints": [
    "Follow existing query patterns",
    "Do not modify database schema",
    "Run relevant tests"
  ]
}
```

Returns:

```json
{
  "status": "completed",
  "worktree": "cheap-worker-abc123",
  "summary": "...",
  "changed_files": [],
  "tests": {
    "command": "bun test src/api/employees",
    "passed": true
  },
  "diff_summary": "...",
  "warnings": []
}
```

---

## `cheap_coder.test`

Example input:

```json
{
  "task": "Add regression tests for duplicate payroll entries.",
  "paths": ["src/payroll"],
  "constraints": [
    "Do not change production behavior"
  ]
}
```

---

# Git Worktree Isolation

Implementation agents should not work directly in the developer's current working tree.

Recommended flow:

```text
main repository
     │
     ├── developer working tree
     │
     └── temporary worker worktree
```

Example:

```bash
git worktree add \
  ../.cheap-coder/worktrees/task-abc123 \
  -b cheap-coder/task-abc123
```

Worker performs changes inside:

```text
../.cheap-coder/worktrees/task-abc123
```

After completion:

```text
Qwen
  ↓
modifies files
  ↓
runs tests
  ↓
git diff
  ↓
returns summary
  ↓
Claude/Codex reviews
```

The parent agent can then:

- apply the diff,
- cherry-pick the worker commit,
- request corrections,
- or discard the worktree.

---

# Why Worktrees

Benefits:

- Protects uncommitted user changes.
- Prevents competing agents from modifying the same files.
- Makes worker output easy to discard.
- Allows parallel workers.
- Provides an auditable branch/diff.
- Makes retries safer.

---

# Model Provider Layer

The MCP server should abstract the inference provider.

```text
Worker role
    ↓
ModelRouter
    ↓
┌────────────┬────────────┬────────────┬────────────┐
│ OpenRouter │ DeepInfra  │ Bedrock    │ Local GPU  │
└────────────┴────────────┴────────────┴────────────┘
```

Example interface:

```ts
interface CodingModel {
  run(request: AgentRequest): Promise<AgentResponse>;
}
```

Provider implementations:

```text
OpenRouterCodingModel
DeepInfraCodingModel
BedrockCodingModel
OllamaCodingModel
```

---

# Suggested Model Routing

Example:

```text
very cheap / trivial
    ↓
Qwen3-Coder-30B

simple coding
    ↓
Qwen3-Coder-Next

complex / ambiguous / high risk
    ↓
Return task to Claude Code or Codex
```

The router should consider:

- risk,
- expected context size,
- need for write permissions,
- testability,
- ambiguity,
- historical worker success rate.

---

# Delegation Policy

The premium agent should prefer offloading tasks that are:

- well specified,
- mechanically verifiable,
- read-heavy,
- repetitive,
- low risk,
- narrow in scope.

---

## Delegate

Good candidates:

```text
Repository exploration
Code search
Simple test generation
Lint fixes
TypeScript fixes
Documentation
CRUD
Mechanical refactors
Renames
Mock generation
Fixture generation
Simple bugs
Dependency usage searches
Test execution
Log analysis
```

---

## Keep in Premium Agent

Do not automatically delegate:

```text
Architecture
Security-sensitive code
Authentication design
Authorization design
Database schema changes
Production migrations
Complex distributed bugs
Ambiguous requirements
Large cross-cutting refactors
Final code review
Critical business logic
```

---

# Suggested AGENTS.md / CLAUDE.md Policy

```md
## Cheap model delegation

Prefer the `cheap_coder` MCP tools for tasks that are:

- well specified
- mechanically verifiable
- read-heavy
- repetitive
- low risk

### Delegate

Use `cheap_coder.explore` for:

- repository exploration
- searching implementations
- tracing code flows
- finding relevant files
- dependency discovery

Use `cheap_coder.implement` for:

- simple CRUD
- repetitive changes
- renames
- lint fixes
- straightforward type errors
- small refactors that follow an existing pattern

Use `cheap_coder.test` for:

- simple unit tests
- regression tests
- fixtures
- mocks
- reproducing localized bugs

### Do not delegate

Keep the following in the primary agent:

- architecture decisions
- security-sensitive work
- auth changes
- database schema changes
- production migrations
- ambiguous or poorly scoped bugs
- final code review

### Review requirement

All code produced by cheap workers must be reviewed by the primary agent before integration.
```

---

# Worker Agent Loop

A worker should operate like a small coding agent, not a single LLM call.

```text
Task
 ↓
Plan
 ↓
Search repository
 ↓
Read relevant files
 ↓
Execute tools
 ↓
Modify files if authorized
 ↓
Run tests
 ↓
Inspect failures
 ↓
Retry if reasonable
 ↓
Generate final report
```

---

# Tool Access for Workers

Recommended tools:

```text
read_file
list_directory
glob
grep
search_symbol
git_diff
git_status
run_command
write_file
apply_patch
run_tests
```

Role restrictions should be enforced by the MCP server.

Example:

| Tool | Scout | Worker | Tester |
|---|---:|---:|---:|
| read_file | ✅ | ✅ | ✅ |
| glob | ✅ | ✅ | ✅ |
| grep | ✅ | ✅ | ✅ |
| git_diff | ✅ | ✅ | ✅ |
| write_file | ❌ | ✅ | ✅ |
| apply_patch | ❌ | ✅ | ✅ |
| run_tests | ✅ | ✅ | ✅ |
| arbitrary shell | restricted | restricted | restricted |

---

# Security Boundaries

Workers should not automatically receive:

```text
.env
production credentials
AWS keys
database passwords
private SSH keys
deployment credentials
cloud admin tokens
```

Recommended policy:

```text
Repository access: yes
Development test commands: yes
Production credentials: no
Network access: optional/restricted
Deployment commands: no
Infrastructure mutation: no
```

---

# Shell Command Policy

Do not give the cheap worker unrestricted shell access.

Prefer an allowlist:

```text
git
rg
find
ls
cat
bun test
npm test
pnpm test
tsc
eslint
prettier
vitest
jest
```

Commands such as the following should require premium-agent/user approval:

```text
rm -rf
git push
git reset --hard
terraform apply
kubectl
aws
gcloud
vercel deploy
database migrations
package publishing
```

---

# Result Contract

Workers should return concise structured information.

Example:

```json
{
  "status": "completed",
  "role": "worker",
  "model": "qwen3-coder-next",
  "summary": "Added department filtering to employee search.",
  "files_changed": [
    "src/api/employees/search.ts",
    "src/api/employees/search.test.ts"
  ],
  "tests": {
    "passed": true,
    "command": "bun test src/api/employees"
  },
  "warnings": [],
  "needs_premium_review": true
}
```

Avoid dumping huge logs into Claude or Codex.

Instead:

```text
Test output: 4,800 lines
    ↓
Worker analyzes locally
    ↓
Returns:
"3 failures caused by stale fixture IDs.
Relevant failures: ..."
```

---

# Context Optimization

The biggest savings come from avoiding premium-model repository reads.

Preferred information flow:

```text
Premium agent sends:
- task
- relevant paths
- constraints
- acceptance criteria

Cheap worker handles:
- file discovery
- reading
- grep
- tests
- logs
- mechanical edits

Premium agent receives:
- summary
- important paths
- diff
- test status
- unresolved questions
```

---

# Example Workflow: Repository Exploration

User asks:

```text
Explain how payroll permissions work.
```

Flow:

```text
Developer
    ↓
Claude Code
    ↓
cheap_coder.explore
    ↓
Scout/Qwen
    ↓
reads auth + payroll files
    ↓
maps execution flow
    ↓
returns 1,500-token report
    ↓
Claude explains and reasons from report
```

Claude never needs to ingest all 30–50 files.

---

# Example Workflow: Simple Feature

User asks:

```text
Add an optional department filter to employee search.
```

Flow:

```text
Codex
  ↓
determines task is low risk
  ↓
cheap_coder.implement
  ↓
MCP creates worktree
  ↓
Qwen finds existing query pattern
  ↓
Qwen implements filter
  ↓
Qwen adds test
  ↓
Qwen runs tests
  ↓
MCP returns diff + test results
  ↓
Codex reviews implementation
  ↓
Codex applies or corrects it
```

---

# Example Workflow: Bug

```text
User
 ↓
"Payroll duplicates one record in this edge case"
 ↓
Claude
 ↓
cheap_coder.test
 ↓
Tester/Qwen
 ↓
reproduces issue
 ↓
writes failing test
 ↓
returns cause hypothesis
 ↓
Claude performs or delegates fix
```

---

# Parallel Delegation

Worktrees allow multiple workers to run concurrently.

```text
                   Codex
                     │
          ┌──────────┼───────────┐
          │          │           │
          ▼          ▼           ▼
       Scout       Tester      Worker
          │          │           │
          ▼          ▼           ▼
      Worktree A  Worktree B  Worktree C
```

Example:

```text
Scout:
"Map authentication flow"

Tester:
"Create regression test"

Worker:
"Update API types"
```

Codex later combines results.

---

# Cost-Aware Routing

The MCP can track:

```text
input tokens
output tokens
cost
latency
success/failure
retries
tests passed
premium-agent corrections required
```

Example metrics:

```json
{
  "model": "qwen3-coder-next",
  "provider": "openrouter",
  "input_tokens": 48210,
  "output_tokens": 4210,
  "cost_usd": 0.0092,
  "duration_ms": 18342,
  "tests_passed": true
}
```

Over time this allows routing decisions based on actual performance.

---

# Quality Feedback Loop

Store worker performance by task category.

Example:

```text
Qwen3-Coder-Next

Repository exploration: 96% accepted
Test generation:        91% accepted
CRUD:                   89% accepted
Refactor:               82% accepted
Bug fixing:             74% accepted
Architecture:           43% accepted
```

The router can then automatically keep poorly performing task categories in Claude/Codex.

---

# Suggested Directory Structure

```text
cheap-coder-mcp/
├── src/
│   ├── server.ts
│   │
│   ├── tools/
│   │   ├── explore.ts
│   │   ├── implement.ts
│   │   └── test.ts
│   │
│   ├── agents/
│   │   ├── scout.ts
│   │   ├── worker.ts
│   │   ├── tester.ts
│   │   └── prompts.ts
│   │
│   ├── models/
│   │   ├── router.ts
│   │   ├── openrouter.ts
│   │   ├── deepinfra.ts
│   │   ├── bedrock.ts
│   │   └── local.ts
│   │
│   ├── repo/
│   │   ├── worktree.ts
│   │   ├── git.ts
│   │   ├── search.ts
│   │   └── files.ts
│   │
│   ├── execution/
│   │   ├── shell.ts
│   │   ├── tests.ts
│   │   └── permissions.ts
│   │
│   ├── telemetry/
│   │   ├── usage.ts
│   │   └── metrics.ts
│   │
│   └── schemas/
│       ├── requests.ts
│       └── responses.ts
│
├── config/
│   ├── models.json
│   ├── commands.json
│   └── policies.json
│
├── tests/
├── package.json
├── tsconfig.json
└── README.md
```

---

# Example Model Configuration

```json
{
  "roles": {
    "scout": {
      "provider": "openrouter",
      "model": "qwen/qwen3-coder-next",
      "temperature": 0.1
    },
    "worker": {
      "provider": "openrouter",
      "model": "qwen/qwen3-coder-next",
      "temperature": 0.1
    },
    "tester": {
      "provider": "openrouter",
      "model": "qwen/qwen3-coder-next",
      "temperature": 0.1
    }
  }
}
```

---

# Future Routing

Later the architecture can support different models for different jobs:

```text
Scout
  ↓
cheap/fast coding model

Worker
  ↓
Qwen3-Coder-Next

Tester
  ↓
Qwen3-Coder-Next

Complex worker
  ↓
stronger open-weight coding model

Lead / reviewer
  ↓
Claude Code / Codex subscription
```

---

# Failure Handling

Worker should stop and escalate when:

- requirements are ambiguous,
- task scope expands unexpectedly,
- architectural decisions are required,
- security-sensitive code is encountered,
- tests cannot be run,
- existing tests fail for unrelated reasons,
- database schema changes appear necessary,
- credentials are required.

Example result:

```json
{
  "status": "escalated",
  "reason": "The requested change requires modifying the authorization model.",
  "findings": [
    "Current role resolution assumes one organization per user.",
    "Requested behavior requires multi-organization permissions."
  ],
  "recommended_action": "Return to premium agent for architecture decision."
}
```

---

# Recommended Initial Version

Avoid building the full system immediately.

## V1

Implement only:

```text
cheap_coder.explore
cheap_coder.implement
cheap_coder.test
```

with:

```text
Provider:
OpenRouter

Model:
Qwen3-Coder-Next

Roles:
Scout
Worker
Tester

Isolation:
Git worktrees

Premium clients:
Claude Code
Codex
```

---

# V1 Request Flow

```text
Claude Code / Codex
        │
        ▼
  MCP tool request
        │
        ▼
 cheap-coder-mcp
        │
        ├── validate request
        ├── select role
        ├── create worktree if needed
        ├── invoke Qwen
        ├── expose repo tools
        ├── run tests
        └── summarize result
        │
        ▼
Claude Code / Codex
        │
        ▼
final review
```

---

# Recommended Evolution

## Phase 1

```text
Explore
Implement
Test
```

Measure whether usage actually falls.

## Phase 2

Add:

```text
Model routing
Cost tracking
Automatic task classification
Parallel workers
```

## Phase 3

Add:

```text
Historical performance routing
Per-repository policies
Task-level budgets
Local-model fallback
Provider failover
```

---

# Final Architecture

```text
                         DEVELOPER
                             │
                 ┌───────────┴───────────┐
                 │                       │
                 ▼                       ▼
          CLAUDE CODE                  CODEX
        Lead / Architect          Lead / Architect
        Final Reviewer            Final Reviewer
                 │                       │
                 └───────────┬───────────┘
                             │
                             │ MCP
                             ▼
                    ┌──────────────────┐
                    │ cheap-coder-mcp  │
                    │                  │
                    │ Task Router      │
                    │ Policy Engine    │
                    │ Cost Tracker     │
                    │ Worktree Manager │
                    └────────┬─────────┘
                             │
          ┌──────────────────┼──────────────────┐
          │                  │                  │
          ▼                  ▼                  ▼
       SCOUT              WORKER              TESTER
       Qwen               Qwen                Qwen
    read-only          workspace-write     workspace-write
          │                  │                  │
          └──────────────────┼──────────────────┘
                             │
                             ▼
                      Git Worktrees
                             │
                 ┌───────────┼───────────┐
                 │           │           │
                 ▼           ▼           ▼
               Files        Tests       Git
                 │           │           │
                 └───────────┼───────────┘
                             │
                             ▼
                    Structured Result
                             │
                             ▼
                    CLAUDE / CODEX
                       Final Review
```

---

# Core Rule

> Use premium models for judgment.  
> Use cheap models for labor.

Claude Code and Codex should remain responsible for:

- deciding what should be done,
- resolving ambiguity,
- architecture,
- risk,
- final validation.

The external coding model should primarily perform:

- repository exploration,
- repetitive implementation,
- testing,
- mechanical transformations,
- large-volume reading.

That separation is what makes the architecture useful for extending premium-model usage rather than merely adding another model to the stack.
