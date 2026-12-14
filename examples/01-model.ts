// Stage 1: model connection. Send one prompt, print the response.
//
//   npx tsx examples/01-model.ts                      scripted model, no network
//   npx tsx examples/01-model.ts --live               Workers AI
//   npx tsx examples/01-model.ts --live "Your prompt"
//
// Everything later talks to the model through this one function type:
//   infer(messages, tools) -> { kind: 'answer', text } | { kind: 'tool', name, args }

import { connectModel, parseOptions } from '../orchestrator/src/runtime.ts';
import './shared.ts';

const options = parseOptions();
const infer = connectModel(options);
const prompt = options.positionals.join(' ') || 'In one sentence, what does an incident orchestrator do?';

console.log(`\n> ${prompt}`);
const reply = await infer([{ role: 'user', content: prompt }], []); // no tools yet
console.log(`< ${reply.kind === 'answer' ? reply.text : `(the model asked for tool ${reply.name})`}`);
