import assert from 'node:assert/strict';
import net from 'node:net';
import { it } from 'node:test';
import { LocalQuotaProbe } from '../engine/localQuotaProbe.js';
import { evaluateGatewayQuota } from '../engine/quotaGatewayPolicy.js';
import type { NormalizedLine } from '../../shared/types.js';

async function reachable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

it('simulates independent WAN probes, quota exhaustion, renewal, stale data and shutdown', async () => {
  const now = Date.parse('2026-12-13T10:00:00Z');
  const line = { carrier: 'we', lineType: 'landline', archived: false, lastError: null, fetchedAt: '2026-12-13T09:59:00Z', mainQuota: { kind: 'data', unit: 'gb', remaining: 10, expiresAt: '2027-01-01T00:00:00Z' } } as NormalizedLine;
  const probes = [new LocalQuotaProbe(0), new LocalQuotaProbe(0), new LocalQuotaProbe(0)];
  try {
    for (const probe of probes) await probe.apply(evaluateGatewayQuota(line, now));
    const ports = probes.map(p => p.port!);
    assert.equal(new Set(ports).size, 3);
    assert.deepEqual(await Promise.all(ports.map(reachable)), [true, true, true]);
    const low = { ...line, mainQuota: { ...line.mainQuota!, remaining: 1 } };
    await probes[1].apply(evaluateGatewayQuota(low, now));
    assert.deepEqual(await Promise.all(ports.map(reachable)), [true, false, true]);
    await probes[1].apply(evaluateGatewayQuota(line, now));
    assert.deepEqual(await Promise.all(ports.map(reachable)), [true, true, true]);
    await probes[1].apply(evaluateGatewayQuota(low, now));
    await probes[1].apply(evaluateGatewayQuota({ ...low, fetchedAt: null }, now));
    assert.equal(await reachable(ports[1]), true);
    await probes[1].close();
    assert.equal(await reachable(ports[1]), false, 'A stopped process cannot keep its probe open');
    assert.equal(await reachable(ports[0]), true);
  } finally {
    await Promise.all(probes.map(p => p.close()));
  }
});
