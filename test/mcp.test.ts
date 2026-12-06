import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, createRailClient } from '../src/mcp.js';
import { call, listen, OPERATOR, simRuntime, wallet } from './helpers.js';

const rt = simRuntime();
let url = '';
let close: () => Promise<void>;

before(async () => {
  ({ url, close } = await listen(rt));
});
after(() => close());

async function connect(operatorToken?: string) {
  const server = createMcpServer(createRailClient({ baseUrl: url, operatorToken }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(clientSide);
  return client;
}

async function tool(client: Client, name: string, args: Record<string, unknown>) {
  const r = (await client.callTool({ name, arguments: args })) as { structuredContent: any; isError?: boolean };
  return r;
}

test('the adapter lists exactly the five rail tools, with honest annotations', async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['create_bet_quote', 'list_markets', 'resolve_and_settle_market', 'verify_bet_payment', 'verify_settlement_receipt']);
  const settle = tools.find((t) => t.name === 'resolve_and_settle_market')!;
  assert.equal(settle.annotations?.destructiveHint, true);
  assert.equal(tools.find((t) => t.name === 'list_markets')!.annotations?.readOnlyHint, true);
  await client.close();
});

test('an agent can quote, verify, resolve, settle and verify the receipt through MCP', async () => {
  const market = (await call(url, '/api/markets', { method: 'POST', operator: true, body: { question: 'Will BTC perp open interest rise 10% by Friday?', closesInMinutes: 30 } })).body.market;
  const agent = await connect(OPERATOR);

  const listed = await tool(agent, 'list_markets', { status: 'OPEN' });
  assert.ok(listed.structuredContent.markets.some((m: any) => m.market_id === market.id));

  const yes = wallet();
  const quote = await tool(agent, 'create_bet_quote', { market_id: market.id, wallet: yes, side: 'YES', amount: '2' });
  assert.equal(quote.isError, undefined);
  assert.ok(quote.structuredContent.pay_url.startsWith('solana:'));

  const pending = await tool(agent, 'verify_bet_payment', { market_id: market.id, bet_id: quote.structuredContent.bet_id });
  assert.equal(pending.structuredContent.state, 'pending');

  // The bettor pays in their own wallet (simulated here); the agent then checks.
  await call(url, '/api/sim/pay', { method: 'POST', body: { marketId: market.id, betId: quote.structuredContent.bet_id } });
  const confirmed = await tool(agent, 'verify_bet_payment', { market_id: market.id, bet_id: quote.structuredContent.bet_id });
  assert.equal(confirmed.structuredContent.state, 'confirmed');

  const no = await tool(agent, 'create_bet_quote', { market_id: market.id, wallet: wallet(), side: 'NO', amount: '1' });
  await call(url, '/api/sim/pay', { method: 'POST', body: { marketId: market.id, betId: no.structuredContent.bet_id, amount: '0.5' } });
  const refused = await tool(agent, 'verify_bet_payment', { market_id: market.id, bet_id: no.structuredContent.bet_id });
  assert.equal(refused.structuredContent.state, 'rejected');
  assert.equal(refused.structuredContent.code, 'amount_mismatch');

  const settled = await tool(agent, 'resolve_and_settle_market', { market_id: market.id, outcome: 'YES' });
  assert.equal(settled.structuredContent.state, 'settled');
  assert.match(settled.structuredContent.receipt_hash, /^[0-9a-f]{64}$/);

  const receipt = await tool(agent, 'verify_settlement_receipt', { receipt_id: settled.structuredContent.receipt_id });
  assert.equal(receipt.structuredContent.verified, true);
  await agent.close();
});

test('without the operator token the agent cannot resolve or settle', async () => {
  const market = (await call(url, '/api/markets', { method: 'POST', operator: true, body: { question: 'Will ETH funding flip positive tonight?', closesInMinutes: 30 } })).body.market;
  const agent = await connect();
  const r = await tool(agent, 'resolve_and_settle_market', { market_id: market.id, outcome: 'NO' });
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent.error.code, 'operator_token_required');
  assert.equal(rt.service.getMarket(market.id).status, 'OPEN');
  await agent.close();
});

test('the adapter only talks to https or a loopback http rail', () => {
  assert.throws(() => createRailClient({ baseUrl: 'http://example.com' }), /https/);
  assert.throws(() => createRailClient({ baseUrl: 'https://user:pass@example.com' }), /credentials/);
  assert.doesNotThrow(() => createRailClient({ baseUrl: 'https://rail.example.com' }));
});
