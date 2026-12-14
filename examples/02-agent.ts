// Stage 2: an agent with tools. One agent, every read-only evidence tool,
// investigating the Quote API incident in a loop: infer -> tool call -> observation.
//
//   npx tsx examples/02-agent.ts           scripted model, seeded evidence
//   npx tsx examples/02-agent.ts --live    Workers AI, D1

import { runAgent } from '../orchestrator/src/agent.ts';
import { INVESTIGATION, SYSTEM_PROMPT } from '../orchestrator/src/incident.ts';
import { connect } from '../orchestrator/src/runtime.ts';
import { buildEvidenceTools } from '../orchestrator/src/tools.ts';
import { indent, printToolResult } from './shared.ts';

const { infer, db } = await connect();
const tools = buildEvidenceTools(db);
console.log(`[agent] tools: ${tools.map((tool) => tool.schema.name).join(', ')}`);

const report = await runAgent({
  system: SYSTEM_PROMPT,
  objective: INVESTIGATION,
  tools,
  infer,
  maxSteps: 8,
  onToolResult: (result) => printToolResult(result),
});

console.log(`\n[agent] ${report.status} in ${report.stepsUsed} steps`);
console.log(indent(report.finalAnswer ?? '(no answer)'));
