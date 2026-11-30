/**
 * [BLACK-BOX] Creating a multisig vault, judged by what ends up on the chain. The real SDK
 * builds and signs the transactions. The node double in ../helpers/multisigVaultChain.ts
 * checks them as a node would and keeps the vaults it accepted.
 *
 * Faked: the node, the wallet's accounts with their keys, the balances the wallet knows,
 * and the multisig backend, which lists no vaults.
 */
import { ref, watch } from 'vue';
import BigNumber from 'bignumber.js';
import {
  MemoryAccount,
  Tag,
  hash,
  unpackTx,
  type Encoded,
} from '@aeternity/aepp-sdk';
import { AciContractCallEncoder } from '@aeternity/aepp-calldata';

import SimpleGAMultiSigAci from '@/protocols/aeternity/aci/SimpleGAMultiSigACI.json';
import {
  MULTISIG_CREATION_PHASES,
  MULTISIG_SIMPLE_GA_BYTECODE,
} from '@/protocols/aeternity/config';
import {
  VAULT_CODE_HASH,
  createVaultChain,
  createVaultSdks,
  holdNodeCall,
} from '../helpers/multisigVaultChain';
import { restError } from '../helpers/restError';

const payer = MemoryAccount.generate();
const secondOwnAccount = MemoryAccount.generate();
const [ALICE, BOB, CAROL, DAVE] = Array.from({ length: 4 }, () => MemoryAccount.generate().address);
/** What both of the wallet's accounts hold, in aettos */
const FUNDS = 10n ** 19n;

const sorted = (addresses: readonly string[]) => [...addresses].sort();

/** The wallet as it is after a start: nothing prepared, no vaults. */
async function createContext({ knownBalances = { [payer.address]: 10 } } = {}) {
  vi.resetModules();
  localStorage.clear();

  const chain = createVaultChain();
  chain.fund(payer.address, 10);
  chain.fund(secondOwnAccount.address, 10);
  const { drySdk, walletSdk } = createVaultSdks(chain, [payer, secondOwnAccount]);
  const balances = ref({
    aeternity: Object.fromEntries(
      Object.entries(knownBalances).map(([address, ae]) => [address, new BigNumber(ae)]),
    ),
  });

  vi.doMock('@/composables/aeSdk', () => ({
    useAeSdk: () => ({ getDryAeSdk: async () => drySdk, getAeSdk: async () => walletSdk }),
  }));
  vi.doMock('@/composables/accounts', () => ({
    useAccounts: () => ({
      aeAccounts: ref([payer, secondOwnAccount].map(({ address }) => ({ address }))),
    }),
  }));
  vi.doMock('@/composables/balances', () => ({ useBalances: () => ({ balances }) }));

  await import('@/protocols/registerAdapters');
  const { useMultisigAccountCreate } = await import('@/composables/multisigAccountCreate');
  const { useMultisigAccounts } = await import('@/composables/multisigAccounts');
  const creation = useMultisigAccountCreate();
  const { multisigAccounts } = useMultisigAccounts({ pollingDisabled: true });

  /** Deploys, and lets the seconds pass after which the wallet looks for the vault in its list. */
  async function deploy(
    accountId: Encoded.AccountAddress,
    confirmationsRequired: number,
    signers: Encoded.AccountAddress[],
  ) {
    let isSettled = false;
    const deployed = creation.deployMultisigAccount(accountId, confirmationsRequired, signers)
      .finally(() => { isSettled = true; });
    deployed.catch(() => {});
    while (!isSettled) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => { setTimeout(resolve); });
      vi.advanceTimersByTime(1000);
    }
    return deployed;
  }

  /** The first two steps: the vault's own transaction, then the one the payer signs. */
  async function prepare(
    confirmationsRequired: number,
    signers: Encoded.AccountAddress[],
    payerId: Encoded.AccountAddress = payer.address,
  ) {
    const accountId = await creation.prepareVaultCreationAttachTx(confirmationsRequired, signers);
    await creation.prepareVaultCreationRawTx(payerId, accountId);
    return accountId;
  }

  /** The whole creation, as the modal runs it. */
  async function createVault(confirmationsRequired: number, signers: Encoded.AccountAddress[]) {
    const accountId = await prepare(confirmationsRequired, signers);
    await deploy(accountId, confirmationsRequired, signers);
    return accountId;
  }

  return {
    chain, creation, multisigAccounts, prepare, deploy, createVault,
  };
}

// The multisig backend, which a new vault is not known to yet
vi.stubGlobal('fetch', async () => Response.json([]));

beforeEach(() => {
  // The wallet looks for a new vault in its list once a second
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('@/composables/aeSdk');
  vi.doUnmock('@/composables/accounts');
  vi.doUnmock('@/composables/balances');
});

describe('creating a multisig vault', () => {
  it.each([
    { confirmationsRequired: 2, signers: [ALICE, BOB] },
    { confirmationsRequired: 1, signers: [ALICE, BOB] },
    { confirmationsRequired: 3, signers: [ALICE, BOB, CAROL] },
    { confirmationsRequired: 2, signers: [ALICE, BOB, CAROL, DAVE] },
  ])(
    'puts a vault of $confirmationsRequired of $signers.length signers on the chain',
    async ({ confirmationsRequired, signers }) => {
      const { chain, createVault } = await createContext();

      const accountId = await createVault(confirmationsRequired, signers);

      expect(chain.vaults).toHaveLength(1);
      expect(chain.vaults[0].gaAccountId).toBe(accountId);
      expect(chain.vaults[0].confirmationsRequired).toBe(confirmationsRequired);
      expect(sorted(chain.vaults[0].signers)).toEqual(sorted(signers));
    },
  );

  // A vault cannot be changed once created. Another hash here is another contract.
  it('attaches the contract code that vaults have been created with', async () => {
    const { chain, createVault } = await createContext();

    await createVault(2, [ALICE, BOB]);

    const { encodedTx: payingFor } = unpackTx(chain.posted[0], Tag.SignedTx) as any;
    expect(payingFor.tx.encodedTx.code).toBe(MULTISIG_SIMPLE_GA_BYTECODE);
    expect(hash(MULTISIG_SIMPLE_GA_BYTECODE).toString('hex')).toBe(VAULT_CODE_HASH);
  });

  it('makes every vault an account of its own, which is none of the signers', async () => {
    const { creation } = await createContext();

    const first = await creation.prepareVaultCreationAttachTx(2, [ALICE, payer.address]);
    const second = await creation.prepareVaultCreationAttachTx(2, [ALICE, payer.address]);

    expect(first).not.toBe(second);
    expect([ALICE, payer.address, secondOwnAccount.address]).not.toContain(first);
    expect([ALICE, payer.address, secondOwnAccount.address]).not.toContain(second);
  });

  it('refuses more confirmations than there are signers', async () => {
    const { chain, creation } = await createContext();

    await expect(creation.prepareVaultCreationAttachTx(3, [ALICE, BOB])).rejects.toThrow();

    expect(creation.multisigAccountCreationPhase.value).toBeNull();
    expect(chain.dryRuns).toEqual([]);
  });

  it('does not prepare a vault that the contract refuses', async () => {
    const { chain, creation } = await createContext();

    // One signer named twice is one signer
    await expect(creation.prepareVaultCreationAttachTx(1, [ALICE, ALICE]))
      .rejects.toThrow('ERROR_MIN_2_SIGNERS');

    expect(creation.multisigAccountCreationPhase.value).toBeNull();
    expect(chain.posted).toEqual([]);
  });

  it('shows the call data the vault is created with', async () => {
    const { chain, creation, deploy } = await createContext();

    const accountId = await creation.prepareVaultCreationAttachTx(2, [ALICE, BOB, CAROL]);
    const shown = creation.pendingMultisigCreationTxs.value[accountId]
      .multisigAccountCreationEncodedCallData!;
    await creation.prepareVaultCreationRawTx(payer.address, accountId);
    await deploy(accountId, 2, [ALICE, BOB, CAROL]);

    const { args } = new AciContractCallEncoder(SimpleGAMultiSigAci)
      .decodeCall('SimpleGAMultiSig', 'init', shown);
    expect(Number(args[0])).toBe(2);
    expect(sorted([...args[1] as Iterable<string>])).toEqual(sorted([ALICE, BOB, CAROL]));
    const posted = unpackTx(chain.posted[0], Tag.SignedTx) as any;
    expect(posted.encodedTx.tx.encodedTx.callData).toBe(shown);
  });

  it('charges the account picked to pay, and shows the fees of its transactions', async () => {
    const {
      chain, creation, prepare, deploy,
    } = await createContext();

    const accountId = await prepare(2, [ALICE, BOB]);
    const shownFee = creation.multisigAccountCreationFee.value;
    await deploy(accountId, 2, [ALICE, BOB]);

    expect(chain.vaults[0].payerId).toBe(payer.address);
    const { encodedTx: payingFor } = unpackTx(chain.posted[0], Tag.SignedTx) as any;
    // The gas of the contract is charged as well, but not shown yet
    expect(new BigNumber(shownFee).shiftedBy(18).toFixed()).toBe(
      new BigNumber(payingFor.fee).plus(payingFor.tx.encodedTx.fee).toFixed(),
    );
    expect(chain.balanceOf(payer.address)).toBe(FUNDS - chain.vaults[0].feePaid);
    expect(chain.balanceOf(secondOwnAccount.address)).toBe(FUNDS);
  });

  it('charges the account picked last when another one was picked before', async () => {
    const {
      chain, creation, prepare, deploy,
    } = await createContext();

    const accountId = await prepare(2, [ALICE, BOB], payer.address);
    await creation.prepareVaultCreationRawTx(secondOwnAccount.address, accountId);
    await deploy(accountId, 2, [ALICE, BOB]);

    expect(chain.vaults[0].payerId).toBe(secondOwnAccount.address);
    expect(chain.balanceOf(payer.address)).toBe(FUNDS);
  });

  it('charges the account picked last, whichever signing ends last', async () => {
    const {
      chain, creation, prepare, deploy,
    } = await createContext({
      knownBalances: { [payer.address]: 10, [secondOwnAccount.address]: 0 },
    });
    const accountId = await prepare(2, [ALICE, BOB], payer.address);
    const release = holdNodeCall(
      chain,
      'getAccountNextNonce',
      (address) => address === secondOwnAccount.address,
    );

    // The payer, another account, and the payer again
    const superseded = creation.prepareVaultCreationRawTx(secondOwnAccount.address, accountId);
    expect(creation.multisigAccountCreationPhase.value).toBe(MULTISIG_CREATION_PHASES.prepared);
    await creation.prepareVaultCreationRawTx(payer.address, accountId);
    release();
    await superseded;
    await deploy(accountId, 2, [ALICE, BOB]);

    expect(chain.vaults[0].payerId).toBe(payer.address);
    expect(chain.balanceOf(secondOwnAccount.address)).toBe(FUNDS);
    expect(!!creation.notEnoughBalanceToCreateMultisig.value).toBe(false);
  });

  it('ignores a signing that failed after another account was picked', async () => {
    const { chain, creation, deploy } = await createContext();
    const accountId = await creation.prepareVaultCreationAttachTx(2, [ALICE, BOB]);
    const release = holdNodeCall(chain, 'getAccountNextNonce', (address) => address === payer.address);

    // The same account picked again does not make its first signing count
    const earlier = creation.prepareVaultCreationRawTx(payer.address, accountId);
    await creation.prepareVaultCreationRawTx(secondOwnAccount.address, accountId);
    await creation.prepareVaultCreationRawTx(payer.address, accountId);
    release(restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }));

    await expect(earlier).resolves.toBeUndefined();
    expect(creation.multisigAccountCreationPhase.value).toBe(MULTISIG_CREATION_PHASES.signed);
    await deploy(accountId, 2, [ALICE, BOB]);
    expect(chain.vaults[0].payerId).toBe(payer.address);
  });

  it.each([
    { known: 'less than the fee', ae: 0.00001, expected: true },
    { known: 'more than the fee', ae: 1, expected: false },
  ])('tells whether the paying account can afford it: $known', async ({ ae, expected }) => {
    const { creation, prepare } = await createContext({ knownBalances: { [payer.address]: ae } });

    await prepare(2, [ALICE, BOB]);

    expect(!!creation.notEnoughBalanceToCreateMultisig.value).toBe(expected);
  });

  it('updates whether it is affordable when another account is picked to pay', async () => {
    const { creation, prepare } = await createContext({
      knownBalances: { [payer.address]: 0, [secondOwnAccount.address]: 5 },
    });

    const accountId = await prepare(2, [ALICE, BOB], payer.address);
    expect(!!creation.notEnoughBalanceToCreateMultisig.value).toBe(true);
    await creation.prepareVaultCreationRawTx(secondOwnAccount.address, accountId);

    expect(!!creation.notEnoughBalanceToCreateMultisig.value).toBe(false);
  });

  it('does not say the account picked before cannot afford it, while another one signs', async () => {
    const { chain, creation, prepare } = await createContext({
      knownBalances: { [payer.address]: 0, [secondOwnAccount.address]: 5 },
    });
    const accountId = await prepare(2, [ALICE, BOB], payer.address);
    expect(!!creation.notEnoughBalanceToCreateMultisig.value).toBe(true);
    const release = holdNodeCall(
      chain,
      'getAccountNextNonce',
      (address) => address === secondOwnAccount.address,
    );

    const signing = creation.prepareVaultCreationRawTx(secondOwnAccount.address, accountId);
    expect(!!creation.notEnoughBalanceToCreateMultisig.value).toBe(false);
    release(restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }));

    await expect(signing).rejects.toThrow('Failed to fetch');
    expect(!!creation.notEnoughBalanceToCreateMultisig.value).toBe(false);
    expect(creation.multisigAccountCreationPhase.value).toBe(MULTISIG_CREATION_PHASES.prepared);
  });

  it('needs the steps in order, and sends nothing out of order', async () => {
    const { chain, creation, deploy } = await createContext();

    await expect(creation.prepareVaultCreationRawTx(payer.address, ALICE)).rejects.toThrow();
    const accountId = await creation.prepareVaultCreationAttachTx(2, [ALICE, BOB]);
    await expect(deploy(accountId, 2, [ALICE, BOB])).rejects.toThrow();

    expect(chain.posted).toEqual([]);
  });

  it('creates a prepared vault only once', async () => {
    const { chain, createVault, deploy } = await createContext();

    const accountId = await createVault(2, [ALICE, BOB]);
    await expect(deploy(accountId, 2, [ALICE, BOB])).rejects.toThrow();

    expect(chain.posted).toHaveLength(1);
  });

  it('lists the new vault in the wallet before the backend knows it', async () => {
    const {
      chain, creation, multisigAccounts, createVault,
    } = await createContext();
    expect(multisigAccounts.value).toEqual([]);

    const accountId = await createVault(2, [ALICE, payer.address, CAROL]);

    expect(multisigAccounts.value).toHaveLength(1);
    expect(multisigAccounts.value[0]).toMatchObject({
      gaAccountId: accountId,
      contractId: chain.vaults[0].contractId,
      confirmationsRequired: 2,
      signers: [ALICE, payer.address, CAROL],
      hasPendingTransaction: false,
    });
    expect(creation.multisigAccount.value?.gaAccountId).toBe(accountId);
    expect(creation.isMultisigAccountAccessible.value).toBeTruthy();
  });

  it('reports each phase the creation goes through', async () => {
    const { creation, createVault } = await createContext();
    const phases: unknown[] = [creation.multisigAccountCreationPhase.value];
    watch(
      creation.multisigAccountCreationPhase,
      (phase) => phases.push(phase),
      { flush: 'sync' },
    );

    await createVault(2, [ALICE, BOB]);

    expect(phases).toEqual([
      null,
      MULTISIG_CREATION_PHASES.prepared,
      MULTISIG_CREATION_PHASES.signed,
      MULTISIG_CREATION_PHASES.deployed,
      MULTISIG_CREATION_PHASES.created,
      MULTISIG_CREATION_PHASES.accessible,
    ]);
  });

  it.each([
    {
      failure: 'the node refuses the transaction',
      breakNode: (node: any) => vi.spyOn(node, 'postTransaction')
        .mockRejectedValue(restError('v3/transactions error: Invalid tx', { statusCode: 400 })),
    },
    {
      failure: 'the node cannot be reached',
      breakNode: (node: any) => vi.spyOn(node, 'postTransaction')
        .mockRejectedValue(restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' })),
    },
    {
      failure: 'the transaction is dropped before it is mined',
      breakNode: (node: any) => vi.spyOn(node, 'getTransactionByHash')
        .mockRejectedValue(restError('Transaction not found', { statusCode: 404 })),
    },
  ])('fails and lists no vault when $failure', async ({ breakNode }) => {
    const {
      chain, creation, multisigAccounts, prepare, deploy,
    } = await createContext();
    const accountId = await prepare(2, [ALICE, BOB]);
    breakNode(chain.node);

    await expect(deploy(accountId, 2, [ALICE, BOB])).rejects.toThrow();

    expect(multisigAccounts.value).toEqual([]);
    expect(creation.multisigAccount.value).toBeNull();
    expect(creation.isMultisigAccountAccessible.value).toBeFalsy();
  });

  // Given up, the vault would be created again, and paid for again
  it.each([
    { moment: 'while it is mined', method: 'getTransactionByHash' as const },
    { moment: 'once it is mined', method: 'getAccountByPubkey' as const },
  ])(
    'waits for a vault the node took when the node does not answer $moment',
    async ({ method }) => {
      const {
        chain, creation, multisigAccounts, prepare, deploy,
      } = await createContext();
      const accountId = await prepare(2, [ALICE, BOB]);
      holdNodeCall(chain, method)(restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }));

      await deploy(accountId, 2, [ALICE, BOB]);

      expect(chain.posted).toHaveLength(1);
      expect(chain.vaults).toHaveLength(1);
      expect(multisigAccounts.value.map(({ gaAccountId }) => gaAccountId)).toEqual([accountId]);
      expect(creation.isMultisigAccountAccessible.value).toBeTruthy();
    },
  );

  it('does not charge an account that cannot afford the vault', async () => {
    const {
      chain, multisigAccounts, prepare, deploy,
    } = await createContext();
    chain.fund(payer.address, 0.00001);
    const accountId = await prepare(2, [ALICE, BOB]);

    await expect(deploy(accountId, 2, [ALICE, BOB])).rejects.toThrow();

    expect(chain.vaults).toEqual([]);
    expect(chain.balanceOf(payer.address)).toBe(10n ** 13n);
    expect(multisigAccounts.value).toEqual([]);
  });
});
