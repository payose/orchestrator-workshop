# Incident Orchestrator

A small multi-agent incident orchestrator in TypeScript, built from scratch with no agent framework, one capability at a time.

The scenario: a quote API ships a release where **priority orders return HTTP 500 while standard orders still succeed**. Over five stages you connect a model, give it tools, split the investigation across concurrent specialists, verify what they claim, and finally let it propose a rollback that runs only if you type `y`. The rollback is always simulated.

## The evidence: two tables linked only by time

```text
quote_events   id, time, order_type, quantity, http_status, error     <- what happened
deployments    version_id, release, deployed_at                        <- what shipped, and when
```

A request does not record which deployment served it. Telemetry can describe the failure pattern (which orders fail, and when failures began), but not the cause. The deployment history can say what shipped and when, but not whether anything broke. Each deployment is assumed to take 100% of traffic from its `deployed_at` until the next one, so the only way to connect a failure to a deployment is to line the two up in time. That is the orchestrator's job in stage 3, and the result is a **suspect, not a proven cause**.

| Stage | Capability                  | Run                                   | Adds                                         |
| ----- | --------------------------- | ------------------------------------- | -------------------------------------------- |
| 1     | Model connection            | `npx tsx examples/01-model.ts`        | `infer()`: `workers-ai.ts`, `runtime.ts`     |
| 2     | Agent with tools            | `npx tsx examples/02-agent.ts`        | the agent loop: `agent.ts`, `tools.ts`       |
| 3     | Multi-agent orchestration   | `npx tsx examples/03-orchestrate.ts`  | fork, merge, correlate: `delegate.ts`, `orchestrate.ts`, `correlate.ts` |
| 4     | Verification                | `npx tsx examples/04-verify.ts`       | claim checks + grading: `verify.ts`          |
| 5     | Human approval              | `npx tsx examples/05-approve.ts`      | propose, `Approve? (y/N)`, simulate: `remediation.ts` |

Each example is a short script over the same modules in `orchestrator/src/`. A later stage reuses the earlier ones and never copies them.

## Two modes, one code path

Every example runs locally by default. Add `--live` to run the same code against Cloudflare.

|             | local (default)                              | `--live`                                           |
| ----------- | -------------------------------------------- | -------------------------------------------------- |
| Model       | scripted, deterministic (`fixtures.ts`)      | Workers AI, via the REST API                        |
| Evidence    | seeded rows in in-memory SQLite              | D1, written by the deployed quote API, via REST     |
| Credentials | none                                         | Cloudflare account ID and API token                 |
| Approval    | you, at the terminal                         | you, at the terminal                                |

Local mode runs the real `db/schema.sql` in Node's built-in SQLite behind the same interface as D1. The scripted model behaves like an agent: it calls the tools it is offered, reads what they return, and reports in the requested format. That way the real loop, delegation, verifier, and approval flow all run. The mode is always explicit. `--live` exits with an error when it is not configured and never falls back to local fixtures.

## Setup

Node.js 22.18 or newer, and npm.

```bash
npm install
```

## Stage 1: model connection

```bash
npx tsx examples/01-model.ts
```

```text
[local] model: scripted (scenario healthy)

> In one sentence, what does an incident orchestrator do?
< (scripted reply) You asked: "In one sentence, what does an incident orchestrator do?". Add --live to ask a real model.
```

Everything later talks to the model through one function type, `Infer`: given messages and tool schemas, it returns either an answer or a tool call. `runtime.ts` picks the implementation. Pass your own prompt with `npx tsx examples/01-model.ts --live "Your prompt"`.

## Stage 2: an agent with tools

```bash
npx tsx examples/02-agent.ts
```

```text
[local] model: scripted (scenario healthy)
[local] evidence: seeded in-memory SQLite

[agent] tools: getErrorRate, getFailureWindow, queryQuoteEvents, listDeployments
[agent] step 1: getErrorRate({}) -> ok, 54 bytes
[agent] step 2: getFailureWindow({}) -> ok, 233 bytes
[agent] step 3: queryQuoteEvents({"httpStatus":500}) -> ok, 361 bytes
[agent] step 4: listDeployments({}) -> ok, 221 bytes

[agent] answered in 5 steps
  Total requests: 7
  HTTP 5xx: 2
  Error rate: 28.6%
  Failing order types: priority
  Last success: 2026-11-04T09:01:00.000Z
  First failure: 2026-11-04T10:00:00.000Z
  bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb priority 500
  aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa priority 500
  11111111-1111-4111-8111-111111111111 v1 2026-11-04T08:00:00.000Z
  22222222-2222-4222-8222-222222222222 v2 2026-11-04T09:30:00.000Z
```

`runAgent()` loops: the model proposes a tool call, the runtime runs it only if the tool was granted, and the result goes back to the model as an observation. It stops when the model answers, when the step budget runs out, or when the model keeps repeating the same call (the first repeat gets a reminder that it already has the result). All tools are read-only. `getFailureWindow` reports which order types fail, the first failure, and the last success of those order types before it: the window in which failures began.

## Stage 3: multi-agent orchestration

```bash
npx tsx examples/03-orchestrate.ts
```

```text
[telemetry] started with tools: getErrorRate, getFailureWindow, queryQuoteEvents
[deployment] started with tools: listDeployments
[telemetry] step 1: getErrorRate({}) -> ok, 54 bytes
[deployment] step 1: listDeployments({}) -> ok, 221 bytes
[telemetry] step 2: getFailureWindow({}) -> ok, 233 bytes
[deployment] succeeded in 2 steps
[telemetry] step 3: queryQuoteEvents({"httpStatus":500}) -> ok, 361 bytes
[telemetry] succeeded in 4 steps

[merge] succeeded: 2 of 2 specialists finished in 0.0s
  [telemetry] Total requests: 7
  [telemetry] HTTP 5xx: 2
  [telemetry] Error rate: 28.6%
  [telemetry] Failing order types: priority
  [telemetry] Last success: 2026-11-04T09:01:00.000Z
  [telemetry] First failure: 2026-11-04T10:00:00.000Z
  [telemetry] bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb priority 500
  [telemetry] aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa priority 500
  [deployment] 11111111-1111-4111-8111-111111111111 v1 2026-11-04T08:00:00.000Z
  [deployment] 22222222-2222-4222-8222-222222222222 v2 2026-11-04T09:30:00.000Z

[correlate] failure window (telemetry) against deployment times (deployment)
  last success   2026-11-04T09:01:00.000Z
  first failure  2026-11-04T10:00:00.000Z
  v1             2026-11-04T08:00:00.000Z
  v2             2026-11-04T09:30:00.000Z  <- deployed inside the window
  Suspected deployment: v2 (22222222-2222-4222-8222-222222222222), the only one between the last success and the first failure.
  This is a correlation in time, not proof that v2 caused the failures.
```

The same investigation is split between two specialists defined in `incident.ts`, and each sees only half of the evidence. The telemetry specialist's tools return request outcomes and times, never a release or version. The deployment specialist's tool returns versions and deploy times, never a request outcome. Neither can name a likely cause alone.

They run concurrently, so their steps interleave. `delegate()` gives each specialist a fresh history, only the tools it is allowed to use, and step and time budgets, and it returns only the conclusion. `investigate()` merges the conclusions and turns each failure into a finding, so one failed specialist never discards the others.

Then `correlate()` combines the two halves. Failures began after the last success and by the first failure. A deployment inside that window is the suspect. If no deployment, or more than one, falls inside the window, there is no suspect. `correlate()` reads only the specialists' conclusions, never the database. Without the deployment specialist there is nothing to correlate:

```bash
npx tsx examples/03-orchestrate.ts --scenario specialist-failure
```

```text
[deployment] failed: Inference failed: model overloaded (scripted failure)
...
[merge] partial: 1 of 2 specialists finished in 0.0s
  ...
  [deployment] failed: Inference failed: model overloaded (scripted failure)

[correlate] failure window (telemetry) against deployment times (deployment)
  last success   2026-11-04T09:01:00.000Z
  first failure  2026-11-04T10:00:00.000Z
  No suspect: no specialist reported the deployment history.
```

Nothing here checks whether the findings are true.

## Stage 4: verification

```bash
npx tsx examples/04-verify.ts
```

```text
[verify] telemetry: 8 claims checked
  VERIFIED     request bbbbbbbb is priority 500 - Evidence row: priority, HTTP 500 at 2026-11-04T10:01:00.000Z.
  VERIFIED     request aaaaaaaa is priority 500 - Evidence row: priority, HTTP 500 at 2026-11-04T10:00:00.000Z.
  VERIFIED     total requests = 7 - Evidence: 7.
  VERIFIED     HTTP 5xx = 2 - Evidence: 2.
  VERIFIED     error rate = 28.6 - Evidence: 0.286.
  VERIFIED     failing order types = priority - Evidence: priority.
  VERIFIED     last success = 2026-11-04T09:01:00.000Z - Evidence: 2026-11-04T09:01:00.000Z.
  VERIFIED     first failure = 2026-11-04T10:00:00.000Z - Evidence: 2026-11-04T10:00:00.000Z.

[verify] deployment: 2 claims checked
  VERIFIED     version 11111111 is v1, deployed 2026-11-04T08:00:00.000Z - Evidence: release v1, deployed 2026-11-04T08:00:00.000Z.
  VERIFIED     version 22222222 is v2, deployed 2026-11-04T09:30:00.000Z - Evidence: release v2, deployed 2026-11-04T09:30:00.000Z.

[verify] investigation succeeded, confidence 100% (10 known, 0 uncertain)
```

`verifyInvestigation()` looks up every cited request ID, version ID, figure, and time: the failing order types, the last success, the first failure, and each deploy time. An invented request ID, such as `12345 priority 500`, is reported as not found. Verified claims become known facts and everything else is labelled uncertain. A specialist that finishes without a single checkable claim keeps the grade at partial. The investigation is graded as the worse of two checks: did the specialists finish, and does the evidence back them? To see a hallucination caught:

```bash
npx tsx examples/04-verify.ts --scenario hallucination
```

```text
  CONTRADICTED request bbbbbbbb is standard - Evidence says priority, HTTP 500 at 2026-11-04T10:01:00.000Z.
...
[verify] investigation partial, confidence 90% (9 known, 1 uncertain)
  - [telemetry] request bbbbbbbb is standard (contradicted): Evidence says priority, HTTP 500 at 2026-11-04T10:01:00.000Z.
  - Treat 1 unsupported claim as unknown and re-query the evidence before acting.
```

## Stage 5: human approval

```bash
npx tsx examples/05-approve.ts
```

```text
[proposal] rollback (simulated)
  target:   v1 (11111111-1111-4111-8111-111111111111)
  reason:   v2 is the only deployment between the last success and the first failure. Suspected from timing, not proven to be the cause.
  evidence:
    - [telemetry] verified: failures began after 2026-11-04T09:01:00.000Z and by 2026-11-04T10:00:00.000Z
    - [deployment] verified: v2 (22222222) deployed 2026-11-04T09:30:00.000Z
    - while v1 (11111111) served: 3 requests, no HTTP 5xx
    - since v2 was deployed: 2 of 4 requests returned HTTP 5xx

Approve? (y/N) y
[human] approved
[remediation] Simulated rollback to v1 (11111111-1111-4111-8111-111111111111). No Cloudflare deployment was changed.
```

The script waits at `Approve? (y/N)`. Only `y` or `yes` approves. Enter, `n`, anything else, or closed input (for example in CI) rejects:

```text
Approve? (y/N) n
[human] rejected. Nothing was executed.
```

`remediation.ts` keeps the three steps apart:

- `proposeRemediation()` proposes rolling back the suspect only when every claim the correlation rests on was verified in stage 4: the first failure, the last success, and both deploy times. Before it proposes anything, it checks the evidence: the suspect must still be the current deployment, and the deployment before it must have served traffic without errors.
- `askApproval()` reads your answer.
- `executeRemediation()` throws unless it is given `approved`, and even then it only simulates the rollback.

The reason states the caveat: you are approving a rollback on a timing correlation, not on proof. To script the answer, pipe it in: `echo y | npx tsx examples/05-approve.ts`. Without a suspect there is no proposal and no prompt:

```bash
npx tsx examples/05-approve.ts --scenario specialist-failure
```

```text
[proposal] none: No suspect: no specialist reported the deployment history.
```

### Local scenarios

| `--scenario`         | What the scripted model does                                  | Best seen in |
| -------------------- | ------------------------------------------------------------- | ------------ |
| `healthy` (default)  | every agent reports accurately                                | all stages   |
| `specialist-failure` | inference fails for the deployment specialist, so there is nothing to correlate | 03, 05 |
| `hallucination`      | the first failing request is mislabelled as a standard order  | 04           |

## Live mode

Live mode runs the same examples against Workers AI and D1 through the Cloudflare REST API. The only thing you deploy is the quote API (Worker `incident-quote-api`). It writes real evidence to a new D1 database (`incident-quote-evidence`), and the orchestrator reads that evidence. Both names are new, so following these steps never changes an existing Worker or database. If you have run an earlier version of this project, do not point it at that database: the schema has changed.

### 1. Credentials (enough for stage 1)

Create an API token in the Cloudflare dashboard (**My Profile → API Tokens → Create Token → Custom token**) with two account permissions, **Workers AI: Read** and **D1: Edit**. Then:

```bash
export CLOUDFLARE_ACCOUNT_ID=<your account ID>        # shown by: npx wrangler whoami
export CLOUDFLARE_API_TOKEN=<the token>
npx tsx examples/01-model.ts --live
```

The model defaults to `@cf/meta/llama-3.3-70b-instruct-fp8-fast`. To use another Workers AI model that supports function calling, set `WORKERS_AI_MODEL`. Smaller models follow the required output format less reliably, and the verifier reports that as unsupported claims.

Wrangler also reads `CLOUDFLARE_API_TOKEN`. Run the `wrangler` commands below in a shell where it is **not** set (they use `npx wrangler login`), or add **Workers Scripts: Edit** to the token.

### 2. Evidence (needed for stages 2-5)

```bash
npx wrangler login
npx wrangler d1 create incident-quote-evidence
```

Copy the printed `database_id` into `quote-api/wrangler.jsonc`, replacing `REPLACE_WITH_YOUR_DATABASE_ID`. Then apply the schema, deploy the healthy release, and send it traffic:

```bash
npx wrangler d1 execute incident-quote-evidence --remote --file db/schema.sql --config quote-api/wrangler.jsonc
npx wrangler deploy --config quote-api/wrangler.jsonc
npx tsx scripts/traffic.ts https://incident-quote-api.<your-subdomain>.workers.dev
```

```text
[traffic] quote-api release v1 (version <v1 version id>)
[traffic] priority -> HTTP 200 x4
[traffic] standard -> HTTP 200 x6
```

This traffic matters twice. It gives telemetry a last success before the failures, which bounds the failure window, and it shows that v1 served traffic without errors, which the rollback planner requires. Now ship the broken release and send traffic again:

```bash
npx wrangler deploy --config quote-api/wrangler.jsonc --var RELEASE:v2 PRIORITY_BUG:true
npx tsx scripts/traffic.ts https://incident-quote-api.<your-subdomain>.workers.dev
```

```text
[traffic] quote-api release v2 (version <v2 version id>)
[traffic] priority -> HTTP 500 x4
[traffic] standard -> HTTP 200 x6
```

The quote API records each request in `quote_events` with no release or version, and records each Worker version in `deployments` (with the version's creation time) the first time that version serves a request. Do not load the local fixtures into D1. In live mode, all evidence comes from real requests.

### 3. Run the stages live

```bash
export D1_DATABASE_ID=<the database_id from step 2>
npx tsx examples/02-agent.ts --live
npx tsx examples/03-orchestrate.ts --live
npx tsx examples/04-verify.ts --live
npx tsx examples/05-approve.ts --live
```

The output has the same shape as in local mode, but it starts with `[live] model: Workers AI ...` and `[live] evidence: D1 database ...` and shows your own request IDs, version IDs, and times. The model's wording, step counts, and timings vary from run to run. Even when you approve, the rollback is simulated, and your Cloudflare deployments are never changed. To actually recover, redeploy v1 yourself: `npx wrangler deploy --config quote-api/wrangler.jsonc`.

If a variable is missing, the example stops before doing anything:

```text
Error: Live mode needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN. See README.md, "Live mode".
```

## Tests and type checks

```bash
npx tsx --test "tests/*.test.ts"
npx tsc
```

`tests/correlate.test.ts` checks that neither specialist's tools expose the other half of the evidence, and that neither specialist alone yields a suspect. `tests/examples.test.ts` runs every example as a subprocess and answers the approval prompt on stdin. `tests/live-path.test.ts` runs the live code path without the network. The real quote API writes the evidence, and the orchestrator reaches it and the model through the same REST adapters `--live` uses, served by a fake Cloudflare API.

## Repository layout

```text
examples/
  01-model.ts ... 05-approve.ts   one runnable script per stage
  shared.ts                        terminal output only
orchestrator/src/
  runtime.ts       local vs --live: which model and which evidence       (stage 1)
  workers-ai.ts    Infer over Workers AI: messages and tool schemas in, answer or tool call out
  cloudflare.ts    live mode: Workers AI and D1 over the Cloudflare REST API
  fixtures.ts      local mode: seeded evidence and the scripted model
  agent.ts         runAgent(): the agent loop                              (stage 2)
  tools.ts         the read-only tools agents can be granted
  evidence.ts      the evidence queries behind the tools and the verifier
  incident.ts      the incident, the prompts, and the specialist plan
  delegate.ts      delegate(): one specialist, fresh history, restricted tools, budgets  (stage 3)
  orchestrate.ts   investigate(): concurrent fork, merge
  correlate.ts     correlate(): failure window x deployment times -> suspect
  verify.ts        claim checks, assessment, grading                       (stage 4)
  remediation.ts   propose, ask, execute (simulated)                       (stage 5)
quote-api/
  wrangler.jsonc   Worker config (incident-quote-api): D1 + version metadata, release vars
  src/index.ts     POST /quote, healthy (v1) and broken (v2) releases
db/
  schema.sql       the evidence tables (linked only by time), for D1 and local SQLite
  types.ts         the D1 subset the code depends on
  local.ts         in-memory SQLite with the D1 interface
scripts/
  traffic.ts       live mode: send quotes to the deployed quote API
tests/             node:test suites for every module, every example, and the live path
```

## Limitations

- **Remediation is simulated.** An approved proposal prints what would happen and changes nothing.
- **Verification is mechanical.** It checks cited request IDs, version IDs, release labels, HTTP statuses, order types, and the total, 5xx, and error-rate figures. It cannot judge free-form reasoning, which is why agents are asked for a fixed output format.
- **Correlation is not causation.** The suspect is the only deployment inside the failure window. An unrelated change at the same time (config, a dependency, traffic) would look the same. The proposal says so, and a human decides.
- **One deployment at a time.** Each deployment is assumed to take 100% of traffic until the next one. Gradual rollouts would need per-request version data, which this design leaves out on purpose.
- **The plan is fixed in code.** `SPECIALISTS` in `incident.ts` decides who investigates what. No model chooses whom to delegate to.
- **One evidence window.** Tools and verification read the whole `quote_events` table, so repeated live runs accumulate traffic.
- **The quote API is public.** That is fine for a demo but not for production.
