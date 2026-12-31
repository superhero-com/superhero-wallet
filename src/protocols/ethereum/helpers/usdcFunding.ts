import BigNumber from 'bignumber.js';

import { NETWORK_TYPE_MAINNET, PROTOCOLS } from '@/constants';

interface FundingContext {
  enabled: boolean;
  network: string;
  chainId?: string;
  protocol: string;
  contract?: string;
  decimals?: number;
  recipients: number;
  amount: string;
  spendable: BigNumber | null;
}

export function usdcShortfall({
  enabled, network, chainId, protocol, contract, decimals, recipients, amount, spendable,
}: FundingContext): string | null {
  if (
    !enabled || protocol !== PROTOCOLS.ethereum
    || network !== NETWORK_TYPE_MAINNET || chainId !== '1'
    || contract?.toLowerCase() !== '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    || decimals !== 6 || recipients !== 1
    || !spendable?.isFinite() || spendable.isNegative()
    || !/^(?:\d{1,24}|\d{0,24}\.\d{1,6})$/.test(amount)
  ) return null;

  const shortfall = new BigNumber(amount).minus(spendable);
  return shortfall.gt(0) ? shortfall.toFixed() : null;
}
