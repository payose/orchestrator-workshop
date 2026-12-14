// Stage 3: multi-agent orchestration. The same investigation, split between a
// telemetry and a deployment specialist that run concurrently, each with a
// fresh history, restricted tools, and step and time budgets. Each sees half of
// the evidence: telemetry knows when failures began, the deployment specialist
// knows when versions shipped. The orchestrator merges their findings and
// correlates them by time to name a suspected deployment. Nothing is verified yet.
//
//   npx tsx examples/03-orchestrate.ts
//   npx tsx examples/03-orchestrate.ts --scenario specialist-failure
//   npx tsx examples/03-orchestrate.ts --live

import { investigateIncident } from '../orchestrator/src/incident.ts';
import { connect } from '../orchestrator/src/runtime.ts';
import { printCorrelation, printEvent } from './shared.ts';

const { infer, db } = await connect();
const investigation = await investigateIncident({ infer, db, onEvent: printEvent });

const succeeded = investigation.findings.filter((finding) => finding.status === 'succeeded').length;
console.log(`\n[merge] ${investigation.status}: ${succeeded} of ${investigation.findings.length} specialists finished in ${(investigation.elapsedMs / 1000).toFixed(1)}s`);
for (const line of investigation.merged) console.log(`  ${line}`);
printCorrelation(investigation.correlation);
