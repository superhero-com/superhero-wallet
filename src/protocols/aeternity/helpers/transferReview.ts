import BigNumber from 'bignumber.js';

import type { AeNextNonceStrategy } from './index';

export type NonceWarningType = 'replacement' | 'low';

/**
 * Which `next-nonce` strategy a transfer should allocate with.
 *
 * A batch is signed with consecutive nonces, so it has to start after every
 * transaction already in the pool. Starting it at the first gap would make its
 * later transactions collide with the pool entries above that gap. A single
 * transfer can safely start at the first gap, and doing so also repairs the
 * account's nonce sequence.
 */
export function getSendNonceStrategy(recipientsCount: number): AeNextNonceStrategy {
  return recipientsCount > 1 ? 'max' : 'continuity';
}

/**
 * The nonce the first transaction of a transfer will be signed with. A nonce
 * the user entered is authoritative; otherwise it is fetched at submit time,
 * after the review screen has been open and other transactions may have been
 * sent, so a stale value cannot be reused.
 */
export async function resolveSendNonce({
  isManual,
  manualNonce,
  recipientsCount,
  fetchNextNonce,
}: {
  isManual: boolean;
  manualNonce?: number | null;
  recipientsCount: number;
  fetchNextNonce: (strategy: AeNextNonceStrategy) => Promise<number>;
}): Promise<number> {
  if (isManual) {
    if (manualNonce == null || !Number.isInteger(manualNonce) || manualNonce < 1) {
      throw new Error('A valid nonce is required when it is set manually');
    }
    return manualNonce;
  }
  const nextNonce = await fetchNextNonce(getSendNonceStrategy(recipientsCount));
  if (!Number.isInteger(nextNonce) || nextNonce < 1) {
    throw new Error('The node returned an invalid next nonce');
  }
  return nextNonce;
}

export function getAdjustedTransferTotal(
  baseTotal?: number,
  estimatedFee?: BigNumber | number | string,
  selectedFee?: BigNumber | number | string,
) {
  if (baseTotal == null) {
    return undefined;
  }

  return new BigNumber(baseTotal)
    .minus(new BigNumber(estimatedFee || 0))
    .plus(new BigNumber(selectedFee || 0))
    .toNumber();
}

export function getNonceWarningMessageKey(
  parsedNonce?: number | null,
  currentAccountNonce?: number | null,
  hasPendingTransactionWithSameNonce = false,
): NonceWarningType | undefined {
  if (parsedNonce == null || parsedNonce < 1) {
    return undefined;
  }

  if (hasPendingTransactionWithSameNonce) {
    return 'replacement';
  }

  if (currentAccountNonce != null && parsedNonce < currentAccountNonce) {
    return 'low';
  }

  return undefined;
}
