import { expect, it } from 'vitest';
import { qwen4Profile } from '../src/qwen4';

it.each([
  [6, '8GB-2.9bpw', true],
  [8, '8GB-2.9bpw', false],
  [10, '10GB-3.1bpw', false],
  [12, '12GB-3.5bpw', false],
] as const)('selects a Qwen4 ATX build for %i GB', (gb, build, experimental) => {
  expect(qwen4Profile(gb)).toMatchObject({ build, experimental });
});

it('does not assume a compatible card for unknown memory or unsupported GPUs', () => {
  expect(qwen4Profile(undefined)).toBeUndefined();
  expect(qwen4Profile(4)).toBeUndefined();
  expect(qwen4Profile(8, 'AMD Radeon RX 6600')).toBeUndefined();
  expect(qwen4Profile(48)).toBeUndefined();
});
