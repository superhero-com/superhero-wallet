import { describe, expect, it } from 'vitest';
import BigNumber from 'bignumber.js';

import { NETWORK_TYPE_MAINNET, PROTOCOLS } from '@/constants';
import { usdcShortfall } from '@/protocols/ethereum/helpers/usdcFunding';

const context = {
  enabled: true,
  network: NETWORK_TYPE_MAINNET,
  chainId: '1',
  protocol: PROTOCOLS.ethereum,
  contract: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  decimals: 6,
  recipients: 1,
  amount: '2.000001',
  spendable: new BigNumber(2),
};

describe('USDC transfer funding', () => {
  it('shows only the missing amount, without rounding away micro-USDC', () => {
    expect(usdcShortfall(context)).toBe('0.000001');
    expect(usdcShortfall({ ...context, spendable: new BigNumber(0) })).toBe('2.000001');
  });

  it('accepts a fractional amount without a leading zero', () => {
    const send = { ...context, spendable: new BigNumber('0.499999') };
    expect(usdcShortfall({ ...send, amount: '.5' })).toBe('0.000001');
    expect(usdcShortfall({ ...send, amount: '.499999' })).toBeNull();
    expect(usdcShortfall({ ...send, amount: '.5000001' })).toBeNull();
    expect(usdcShortfall({ ...send, amount: '.' })).toBeNull();
  });

  it.each([
    { enabled: false },
    { network: 'testnet' },
    { network: 'custom' },
    { chainId: '137' },
    { protocol: 'bnb' },
    { contract: '0x0000000000000000000000000000000000000001' },
    { decimals: 18 },
    { recipients: 0 },
    { recipients: 2 },
    { amount: '0' },
    { amount: '2' },
    { amount: '3.0000001' },
    { amount: '' },
    { spendable: null },
    { spendable: new BigNumber(-1) },
    { spendable: new BigNumber(NaN) },
    { spendable: new BigNumber(3) },
  ])('hides the offer for %o', (change) => {
    expect(usdcShortfall({ ...context, ...change })).toBeNull();
  });
});
