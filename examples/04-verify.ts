// Stage 4: verification. Run the stage-3 investigation, then check every
// cited request ID, version ID, figure, and time against the evidence. Verified
// claims become known facts; everything else is labelled uncertain, and the
// investigation is graded on both completion and evidence.
//
//   npx tsx examples/04-verify.ts
//   npx tsx examples/04-verify.ts --scenario hallucination
//   npx tsx examples/04-verify.ts --live

import { investigateIncident } from '../orchestrator/src/incident.ts';
import { connect } from '../orchestrator/src/runtime.ts';
import { verifyInvestigation } from '../orchestrator/src/verify.ts';
import { printEvent, printVerification } from './shared.ts';

const { infer, db } = await connect();
const investigation = await investigateIncident({ infer, db, onEvent: printEvent });

const verified = await verifyInvestigation(db, investigation);
printVerification(verified);
