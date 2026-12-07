import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addBet, auditSimulation, commitPlan, executePlan, newMarket } from '../src/judge-simulation.js';
import { canonicalHash } from '../src/canonical.js';

test('judge sessions use isolated positions and the same canonical digest and settlement economics as the rail', async () => {
  const independent = newMarket();
  let market = addBet(newMarket(), 'Ada', 'YES', '2');
  market = addBet(market, 'Bo', 'NO', '1.5');
  market = addBet(market, 'Cy', 'YES', '1');
  assert.equal(independent.positions.length, 0);
  assert.notEqual(independent.id, market.id);
  const committed = await commitPlan(market, 'YES');
  assert.equal(committed.hash, canonicalHash(committed.plan));
  const payout = await executePlan(committed);
  assert.deepEqual(payout.transfers, [
    { recipient: 'Ada', units: '2980000' }, { recipient: 'Cy', units: '1490000' }, { recipient: 'Rail fee', units: '30000' },
  ]);
  assert.equal((await auditSimulation(market, committed, payout)).verified, true);
  payout.transfers[0].units = '2980001';
  assert.equal((await auditSimulation(market, committed, payout)).checks.transfers, false);
  assert.equal(committed.plan.transfers[0].units, '2980000');
});

test('browser audit refuses a changed commitment, same-slot payout, or unrecognized stake', async () => {
  const market = addBet(newMarket(), 'Bo', 'NO', '0.000001');
  const committed = await commitPlan(market, 'YES');
  assert.equal(committed.plan.mode, 'REFUND');
  const payout = await executePlan(committed);
  assert.equal((await auditSimulation(market, committed, { ...payout, slot: committed.commitment.slot })).verified, false);
  assert.equal((await auditSimulation(addBet(market, 'Cy', 'YES', '1'), committed, payout)).verified, false);
  committed.plan.outcome = 'NO';
  await assert.rejects(executePlan(committed));
  assert.throws(() => addBet(market, 'Ada', 'YES', '-1'));
  assert.throws(() => addBet(market, 'Ada', 'YES', '0.0000001'));
  assert.throws(() => addBet(market, 'Ada', 'YES', '0'));
  await assert.rejects(commitPlan(newMarket(), 'YES'));
});
