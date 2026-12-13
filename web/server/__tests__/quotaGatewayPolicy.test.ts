import assert from 'node:assert/strict';
import { it } from 'node:test';
import { evaluateGatewayQuota } from '../engine/quotaGatewayPolicy.js';
import type { NormalizedLine } from '../../shared/types.js';

it('classifies fresh WE internet quota and leaves unknown readings undecided', () => {
  const now = Date.parse('2026-12-13T10:00:00Z');
  const base = { carrier: 'we', lineType: 'landline', archived: false, lastError: null, fetchedAt: '2026-12-13T09:59:00Z', mainQuota: { kind: 'data', unit: 'gb', remaining: 1, expiresAt: '2027-01-01T00:00:00Z' } } as NormalizedLine;
  assert.equal(evaluateGatewayQuota(base, now).state, 'low');
  assert.equal(evaluateGatewayQuota({ ...base, mainQuota: { ...base.mainQuota!, remaining: 1.01 } }, now).state, 'healthy');
  assert.equal(evaluateGatewayQuota({ ...base, mainQuota: { ...base.mainQuota!, unit: 'mb', remaining: 1024 } }, now).state, 'low');
  assert.equal(evaluateGatewayQuota({ ...base, lineType: 'voice' }, now).state, 'unknown');
  assert.equal(evaluateGatewayQuota({ ...base, fetchedAt: '2026-12-12T00:00:00Z' }, now).state, 'unknown');
  assert.equal(evaluateGatewayQuota({ ...base, mainQuota: { ...base.mainQuota!, expiresAt: '2026-12-01T00:00:00Z' } }, now).state, 'unknown');
  assert.equal(evaluateGatewayQuota({ ...base, lastError: { type: 'network', message: 'failed', detail: null } }, now).state, 'unknown');
});
