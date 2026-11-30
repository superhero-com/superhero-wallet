import {
  AeSdk,
  ConsensusProtocolVersion,
  MemoryAccount,
  Tag,
  buildContractId,
  buildTxHash,
  decode,
  hash,
  rebuildUnpackedTx,
  unpackTx,
  verify,
  type Encoded,
} from '@aeternity/aepp-sdk';
import {
  AciContractCallEncoder,
  ContractByteArrayEncoder,
  TypeResolver,
} from '@aeternity/aepp-calldata';

import SimpleGAMultiSigAci from '@/protocols/aeternity/aci/SimpleGAMultiSigACI.json';
import { restError } from './restError';

/**
 * A node that knows one contract, the multisig vault, for tests of the vault creation.
 *
 * It answers the real SDK as a node does, and treats a posted creation as a node would:
 * both signatures have to be valid for this network, the payer has to afford the fees, and
 * the contract's `init` has to accept the arguments. The `init` rules are the ones of
 * SimpleGAMultiSig.aes (aeternity/ga-multisig-contract), which the bytecode has as well.
 */

export const VAULT_NETWORK_ID = 'ae_uat';
const TOP_HEIGHT = 100;
const INIT_GAS_USED = 1000;
const AETTOS_PER_AE = 10n ** 18n;

/** blake2b of the contract code the wallet has attached to every vault since 2023 */
export const VAULT_CODE_HASH = 'd17eb70ab885a42f2fa2252d5494f64e4030e63a794212d94211f6e4a0ee6ceb';

export interface IDeployedVault {
  /** The generalized account that holds the funds */
  gaAccountId: Encoded.AccountAddress;
  contractId: Encoded.ContractAddress;
  signers: Encoded.AccountAddress[];
  confirmationsRequired: number;
  /** The account that paid for the creation */
  payerId: Encoded.AccountAddress;
  /** What the payer was charged, in aettos */
  feePaid: bigint;
}

const vaultCalls = new AciContractCallEncoder(SimpleGAMultiSigAci);

function revertMessage(message: string) {
  return new ContractByteArrayEncoder()
    .encodeWithType(message, new TypeResolver().resolveType('string'));
}

/** The arguments of `init` and the error the contract aborts with, if it does. */
function runInit(callData: Encoded.ContractBytearray, caller: Encoded.AccountAddress) {
  const { args } = vaultCalls.decodeCall('SimpleGAMultiSig', 'init', callData);
  const confirmationsRequired = Number(args[0]);
  const signers = [...args[1] as Iterable<Encoded.AccountAddress>];
  let error: string | undefined;
  if (signers.includes(caller)) {
    error = 'ERROR_ACCOUNT_OF_GA_MUST_NOT_BE_SIGNER';
  } else if (signers.length < 2) {
    error = 'ERROR_MIN_2_SIGNERS';
  } else if (signers.length < confirmationsRequired) {
    error = 'ERROR_CONFIRMATIONS_EXCEED_AMOUNT_OF_SIGNERS';
  }
  return { confirmationsRequired, signers, error };
}

/** One signature, by the key of `address`, over the transaction for this network. */
function isSignedBy(
  { encodedTx, signatures }: { encodedTx: any; signatures: Uint8Array[] },
  address: Encoded.AccountAddress,
  prefix: string,
) {
  if (signatures.length !== 1) {
    return false;
  }
  const txHash = hash(decode(rebuildUnpackedTx(encodedTx)));
  return verify(Buffer.concat([Buffer.from(prefix), txHash]), signatures[0], address);
}

const invalidTx = () => restError('v3/transactions error: Invalid tx', { statusCode: 400 });

export function createVaultChain() {
  const balances = new Map<string, bigint>();
  const nonces = new Map<string, number>();
  const vaults: IDeployedVault[] = [];
  /** Every transaction the node was asked to take, accepted or not */
  const posted: Encoded.Transaction[] = [];
  /** The `init` calls the node was asked to try out */
  const dryRuns: { confirmationsRequired: number; signers: string[] }[] = [];
  const mined = new Map<string, number>();

  function deploy(tx: Encoded.Transaction): Encoded.TxHash {
    const outer = unpackTx(tx, Tag.SignedTx) as any;
    const payingFor = outer.encodedTx;
    if (
      payingFor.tag !== Tag.PayingForTx
      || !isSignedBy(outer, payingFor.payerId, VAULT_NETWORK_ID)
    ) {
      throw invalidTx();
    }
    const inner = payingFor.tx;
    const attach = inner.encodedTx;
    if (
      attach.tag !== Tag.GaAttachTx
      || !isSignedBy(inner, attach.ownerId, `${VAULT_NETWORK_ID}-inner_tx`)
      // A generalized account can only be made of an account that has not been used
      || balances.has(attach.ownerId)
      || vaults.some(({ gaAccountId }) => gaAccountId === attach.ownerId)
      || payingFor.nonce !== (nonces.get(payingFor.payerId) ?? 0) + 1
      || hash(attach.code).toString('hex') !== VAULT_CODE_HASH
      // The function a later transaction of the vault is authorized by
      || !attach.authFun.equals(hash('authorize'))
    ) {
      throw invalidTx();
    }
    // The gas is paid for up front and the unused part comes back
    const reserved = BigInt(payingFor.fee) + BigInt(attach.fee)
      + BigInt(attach.gasLimit) * BigInt(attach.gasPrice);
    if ((balances.get(payingFor.payerId) ?? 0n) < reserved) {
      throw invalidTx();
    }
    const outOfGas = attach.gasLimit < INIT_GAS_USED;
    const { confirmationsRequired, signers, error = outOfGas ? 'out_of_gas' : undefined } = (
      runInit(attach.callData, attach.ownerId)
    );
    const feePaid = BigInt(payingFor.fee) + BigInt(attach.fee)
      + BigInt(outOfGas ? attach.gasLimit : INIT_GAS_USED) * BigInt(attach.gasPrice);
    // A node takes and mines a failing `init` too: the payer is charged, nothing is attached
    const txHash = buildTxHash(tx);
    balances.set(payingFor.payerId, balances.get(payingFor.payerId)! - feePaid);
    nonces.set(payingFor.payerId, payingFor.nonce);
    mined.set(txHash, TOP_HEIGHT + 1);
    if (!error) {
      vaults.push({
        gaAccountId: attach.ownerId,
        contractId: buildContractId(attach.ownerId, attach.nonce),
        signers,
        confirmationsRequired,
        payerId: payingFor.payerId,
        feePaid,
      });
    }
    return txHash;
  }

  const node = {
    getNodeInfo: async () => ({
      nodeNetworkId: VAULT_NETWORK_ID,
      consensusProtocolVersion: ConsensusProtocolVersion.Arcus,
    }),
    getNetworkId: async () => VAULT_NETWORK_ID,
    getRecentGasPrices: async () => [1, 5, 15, 30, 60]
      .map((minutes) => ({ minGasPrice: 1000000000n, minutes, utilization: 0 })),
    getTopHeader: async () => ({ height: TOP_HEIGHT }),
    getCurrentKeyBlockHeight: async () => ({ height: TOP_HEIGHT }),
    getAccountByPubkey: async (address: Encoded.AccountAddress) => {
      const vault = vaults.find(({ gaAccountId }) => gaAccountId === address);
      if (vault) {
        return {
          id: address,
          balance: 0n,
          nonce: 0,
          kind: 'generalized',
          contractId: vault.contractId,
          authFun: 'authorize',
          payable: true,
        };
      }
      if (!balances.has(address)) {
        throw restError(`v3/accounts/${address} error: Account not found`, { statusCode: 404 });
      }
      return {
        id: address,
        balance: balances.get(address)!,
        nonce: nonces.get(address) ?? 0,
        kind: 'basic',
        payable: true,
      };
    },
    getAccountNextNonce: async (address: Encoded.AccountAddress) => {
      if (!balances.has(address)) {
        throw restError(`v3/accounts/${address}/next-nonce error: Account not found`, {
          statusCode: 404,
        });
      }
      return { nextNonce: (nonces.get(address) ?? 0) + 1 };
    },
    /** Only ever asked to try out the `init` of a vault */
    protectedDryRunTxs: async ({ txs }: { txs: { tx: Encoded.Transaction }[] }) => ({
      results: txs.map(({ tx }) => {
        const { ownerId, callData, nonce } = unpackTx(tx, Tag.ContractCreateTx) as any;
        const { confirmationsRequired, signers, error } = runInit(callData, ownerId);
        dryRuns.push({ confirmationsRequired, signers });
        return {
          result: 'ok',
          type: 'contract_create',
          callObj: {
            callerId: ownerId,
            callerNonce: nonce,
            contractId: buildContractId(ownerId, nonce),
            gasPrice: 1000000000n,
            gasUsed: INIT_GAS_USED,
            height: TOP_HEIGHT,
            log: [],
            returnType: error ? 'revert' : 'ok',
            returnValue: error ? revertMessage(error) : 'cb_Xfbg4g==',
          },
        };
      }),
    }),
    postTransaction: async ({ tx }: { tx: Encoded.Transaction }) => {
      posted.push(tx);
      return { txHash: deploy(tx) };
    },
    getTransactionByHash: async (txHash: Encoded.TxHash) => {
      if (!mined.has(txHash)) {
        throw restError(`v3/transactions/${txHash} error: Transaction not found`, {
          statusCode: 404,
        });
      }
      return { hash: txHash, blockHeight: mined.get(txHash)!, tx: {} };
    },
  };

  return {
    node,
    vaults,
    posted,
    dryRuns,
    /**
     * Gives an account a balance, which also makes it known to the node, and the nonce of the
     * transactions it has sent, if any.
     */
    fund(address: Encoded.AccountAddress, ae: number, nonce?: number) {
      balances.set(address, BigInt(Math.round(ae * 1e6)) * (AETTOS_PER_AE / 10n ** 6n));
      if (nonce !== undefined) {
        nonces.set(address, nonce);
      }
    },
    balanceOf: (address: Encoded.AccountAddress) => balances.get(address),
  };
}

export type VaultChain = ReturnType<typeof createVaultChain>;

/**
 * Holds the first call of `method` that `matches` its arguments until the returned function is
 * called, and then fails it with the error given, if any. Other calls are answered right away.
 */
export function holdNodeCall(
  chain: VaultChain,
  method: keyof VaultChain['node'],
  matches: (...args: any[]) => boolean = () => true,
) {
  const answer = chain.node[method] as (...args: any[]) => Promise<unknown>;
  let release: (error?: Error) => void = () => {};
  const released = new Promise<Error | undefined>((resolve) => { release = resolve; });
  let isHeld = false;
  vi.spyOn(chain.node, method).mockImplementation(async (...args: any[]) => {
    if (!isHeld && matches(...args)) {
      isHeld = true;
      const error = await released;
      if (error) {
        throw error;
      }
    }
    return answer(...args);
  });
  return (error?: Error) => release(error);
}

/**
 * The two SDK instances the wallet works with, over the node of `chain`: one without accounts,
 * and the wallet's own, which signs with the key of the account named by `fromAccount`.
 */
export function createVaultSdks(chain: VaultChain, accounts: MemoryAccount[]) {
  const nodes = [{ name: 'test', instance: chain.node as any }];
  const drySdk = new AeSdk({ nodes });
  const signingSdk = new AeSdk({ nodes, accounts });
  const walletSdk = {
    api: chain.node,
    buildTx: (options: any) => signingSdk.buildTx(options),
    signTransaction: (tx: Encoded.Transaction, { fromAccount }: { fromAccount: string }) => {
      const onAccount = accounts.find(({ address }) => address === fromAccount);
      if (!onAccount) {
        throw new Error(`The wallet has no key of ${fromAccount}`);
      }
      return signingSdk.signTransaction(tx, { onAccount });
    },
    poll: (txHash: Encoded.TxHash, options: any) => signingSdk.poll(txHash, options),
    getAccount: (address: Encoded.AccountAddress) => signingSdk.getAccount(address),
  };
  return { drySdk, walletSdk };
}
