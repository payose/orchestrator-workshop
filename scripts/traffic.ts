// Live mode only: send a batch of quotes to the deployed quote API so it
// writes evidence to D1.
//
//   npx tsx scripts/traffic.ts https://incident-quote-api.<your-subdomain>.workers.dev

const [url = process.env.QUOTE_API_URL] = process.argv.slice(2);
if (!url) {
  console.error('Usage: npx tsx scripts/traffic.ts <quote-api-url>');
  process.exit(1);
}
const base = url.replace(/\/$/, '');

const health = (await (await fetch(`${base}/health`)).json()) as { release: string; versionId: string };
console.log(`[traffic] quote-api release ${health.release} (version ${health.versionId})`);

const orders = ['standard', 'priority', 'standard', 'standard', 'priority', 'standard', 'priority', 'standard', 'standard', 'priority'];
const tally = new Map<string, number>();
for (const [index, orderType] of orders.entries()) {
  const response = await fetch(`${base}/quote`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderType, quantity: (index % 3) + 1 }),
  });
  await response.body?.cancel();
  const key = `${orderType} -> HTTP ${response.status}`;
  tally.set(key, (tally.get(key) ?? 0) + 1);
}
for (const [key, count] of [...tally].sort()) console.log(`[traffic] ${key} x${count}`);
