// Stage 5: human approval. Investigate, correlate, and verify (stages 3-4),
// propose rolling back the suspected deployment only when the correlation rests
// on verified claims, then ask at the terminal.
// Only "y" or "yes" executes it, and execution is simulated: no Cloudflare
// deployment is ever changed.
//
//   npx tsx examples/05-approve.ts
//   echo n | npx tsx examples/05-approve.ts
//   npx tsx examples/05-approve.ts --live

import { investigateIncident } from '../orchestrator/src/incident.ts';
import { askApproval, executeRemediation, proposeRemediation } from '../orchestrator/src/remediation.ts';
import { connect } from '../orchestrator/src/runtime.ts';
import { verifyInvestigation } from '../orchestrator/src/verify.ts';
import { printCorrelation, printEvent, printProposal, printVerification } from './shared.ts';

const { infer, db } = await connect();
const investigation = await investigateIncident({ infer, db, onEvent: printEvent });
const verified = await verifyInvestigation(db, investigation);
printVerification(verified);
printCorrelation(investigation.correlation);

const proposal = await proposeRemediation(db, verified, investigation.correlation);
if ('skipped' in proposal) {
  console.log(`\n[proposal] none: ${proposal.skipped}`);
} else {
  printProposal(proposal);
  const decision = await askApproval('\nApprove? (y/N) ');
  if (decision === 'approved') console.log(`[human] approved\n[remediation] ${executeRemediation(proposal, decision)}`);
  else console.log('[human] rejected. Nothing was executed.');
}
