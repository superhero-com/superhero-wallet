import BigNumber from 'bignumber.js';
import {
  getAdjustedTransferTotal,
  getNonceWarningMessageKey,
  getSendNonceStrategy,
  resolveSendNonce,
} from '../../../../../src/protocols/aeternity/helpers/transferReview';

describe('Aeternity transfer review helpers', () => {
  it('replaces the estimated fee with the custom fee when calculating total', () => {
    expect(getAdjustedTransferTotal(1.0000117, new BigNumber('0.0000117'), new BigNumber('0.00001')))
      .toBeCloseTo(1.00001, 8);
  });

  it('returns the same adjusted total on repeated recalculation with the original estimated total', () => {
    const estimatedTotal = 1.0000117;

    expect(getAdjustedTransferTotal(estimatedTotal, '0.0000117', '0.00001'))
      .toBeCloseTo(1.00001, 8);
    expect(getAdjustedTransferTotal(estimatedTotal, '0.0000117', '0.00001'))
      .toBeCloseTo(1.00001, 8);
  });

  it('returns undefined when total is not available', () => {
    expect(getAdjustedTransferTotal(undefined, '0.1', '0.2')).toBeUndefined();
  });

  it('returns replacement warning when there is a pending transaction with the same nonce', () => {
    expect(getNonceWarningMessageKey(5, 5, true))
      .toBe('replacement');
  });

  it('returns low nonce warning when nonce is below the current nonce without a pending match', () => {
    expect(getNonceWarningMessageKey(4, 5, false))
      .toBe('low');
  });

  it('does not return nonce warning for current nonce without a pending match', () => {
    expect(getNonceWarningMessageKey(5, 5, false)).toBeUndefined();
  });

  it('uses continuity for a single transfer so it fills the first nonce gap', () => {
    expect(getSendNonceStrategy(1)).toBe('continuity');
  });

  it('uses max for a batch so later recipients do not collide with pool entries', () => {
    expect(getSendNonceStrategy(2)).toBe('max');
    expect(getSendNonceStrategy(5)).toBe('max');
  });

  it('respects a manually entered nonce without asking the node', async () => {
    const fetchNextNonce = vi.fn(async () => 8);

    expect(await resolveSendNonce({
      isManual: true,
      manualNonce: 5,
      recipientsCount: 1,
      fetchNextNonce,
    })).toBe(5);
    expect(fetchNextNonce).not.toHaveBeenCalled();
  });

  it('fetches an automatic nonce at submit time with the strategy for the recipient count', async () => {
    const fetchNextNonce = vi.fn(async () => 8);

    expect(await resolveSendNonce({
      isManual: false,
      manualNonce: 3,
      recipientsCount: 1,
      fetchNextNonce,
    })).toBe(8);
    expect(fetchNextNonce).toHaveBeenLastCalledWith('continuity');

    await resolveSendNonce({
      isManual: false,
      recipientsCount: 3,
      fetchNextNonce,
    });
    expect(fetchNextNonce).toHaveBeenLastCalledWith('max');
  });

  it('rejects a missing or non-positive manual nonce', async () => {
    const fetchNextNonce = vi.fn(async () => 8);

    await expect(resolveSendNonce({
      isManual: true,
      manualNonce: null,
      recipientsCount: 1,
      fetchNextNonce,
    })).rejects.toThrow('valid nonce');

    await expect(resolveSendNonce({
      isManual: true,
      manualNonce: 0,
      recipientsCount: 1,
      fetchNextNonce,
    })).rejects.toThrow('valid nonce');

    await expect(resolveSendNonce({
      isManual: true,
      manualNonce: Number.NaN,
      recipientsCount: 1,
      fetchNextNonce,
    })).rejects.toThrow('valid nonce');
  });

  it('rejects a nonce the node could not resolve to a positive integer', async () => {
    await expect(resolveSendNonce({
      isManual: false,
      recipientsCount: 1,
      fetchNextNonce: async () => 0,
    })).rejects.toThrow('invalid next nonce');

    await expect(resolveSendNonce({
      isManual: false,
      recipientsCount: 1,
      fetchNextNonce: async () => Number.NaN,
    })).rejects.toThrow('invalid next nonce');
  });
});
