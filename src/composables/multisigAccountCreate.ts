import { computed, ref } from 'vue';
import BigNumber from 'bignumber.js';
import {
  Encoded,
  MemoryAccount,
  Tag,
  hash,
  unpackTx,
  Contract,
} from '@aeternity/aepp-sdk';
import dayjs from 'dayjs';

import type {
  AccountAddress,
  IMultisigAccount,
  IMultisigCreationPhase,
  IRawMultisigAccount,
} from '@/types';
import { DEFAULT_WAITING_HEIGHT, PROTOCOLS } from '@/constants';
import { isTransientRequestError } from '@/utils';
import {
  MULTISIG_CREATION_PHASES,
  MULTISIG_SIMPLE_GA_BYTECODE,
  MULTISIG_SUPPORTED_CONTRACT_VERSION,
} from '@/protocols/aeternity/config';
import {
  aettosToAe,
} from '@/protocols/aeternity/helpers';
import SimpleGAMultiSigAci from '@/protocols/aeternity/aci/SimpleGAMultiSigACI.json';

import { useAeSdk } from './aeSdk';
import { useMultisigAccounts } from './multisigAccounts';
import { useBalances } from './balances';

const pendingMultisigCreationTxs = ref<Record<string, IRawMultisigAccount>>({});
const multisigAccountCreationPhase = ref<IMultisigCreationPhase>(null);
const notEnoughBalanceToCreateMultisig = ref<boolean>(false);
/** Counts the signings by the paying account: only the last one counts */
let lastCreationSigning = 0;

export function useMultisigAccountCreate() {
  const { getDryAeSdk, getAeSdk } = useAeSdk();
  const {
    getMultisigAccountByContractId,
    addPendingMultisigAccount,
  } = useMultisigAccounts({ pollOnce: true });
  const { balances } = useBalances();

  const multisigAccount = ref<IMultisigAccount | null>(null);
  const multisigAccountCreationFee = ref<number>(0);

  const isMultisigAccountAccessible = computed(() => (
    multisigAccount.value
    && multisigAccountCreationPhase.value === MULTISIG_CREATION_PHASES.accessible
  ));

  const isMultisigAccountCreated = computed(() => (
    multisigAccount.value
    && multisigAccountCreationPhase.value === MULTISIG_CREATION_PHASES.created
  ));

  async function createMultisigContractInstance() {
    const dryAeSdk = await getDryAeSdk();
    return Contract.initialize({
      ...dryAeSdk.getContext(),
      aci: SimpleGAMultiSigAci,
      bytecode: MULTISIG_SIMPLE_GA_BYTECODE,
    });
  }

  /**
   * Estimate the amount of AE tokens to be paid for the multisig account creation.
   */
  async function estimateMultisigAccountDeployGasFee(
    multisigContractInstance: any,
    noOfConfirmations: number,
    signersAddresses: Encoded.AccountAddress[],
    senderId: Encoded.AccountAddress,
  ): Promise<number> {
    return (multisigContractInstance || await createMultisigContractInstance())
      ._estimateGas('init', [noOfConfirmations, signersAddresses], { senderId });
  }

  /**
   * First step of creating the multisig account
   * Prepare multisig account creation transaction
   */
  async function prepareVaultCreationAttachTx(
    noOfConfirmations: number,
    signersAddresses: Encoded.AccountAddress[],
  ) {
    if (noOfConfirmations > signersAddresses.length) throw Error('Number of confirmations exceed amount of signers');

    const contractArgs = [noOfConfirmations, signersAddresses];
    const dryAeSdk = await getDryAeSdk();

    // Create a temporary account
    const gaAccount = MemoryAccount.generate();
    pendingMultisigCreationTxs.value[gaAccount.address] = {};
    const multisigContractInstance = await createMultisigContractInstance();
    pendingMultisigCreationTxs.value[gaAccount.address]
      .multisigAccountCreationEncodedCallData = multisigContractInstance._calldata.encode(
        multisigContractInstance._name,
        'init',
        contractArgs,
      );

    // Build Attach transaction
    const attachTX = await dryAeSdk.buildTx({
      ownerId: gaAccount.address,
      code: multisigContractInstance.$options.bytecode!,
      callData: pendingMultisigCreationTxs.value[gaAccount.address]
        .multisigAccountCreationEncodedCallData!,
      authFun: hash('authorize'),
      tag: Tag.GaAttachTx,
      gasLimit: await estimateMultisigAccountDeployGasFee(
        multisigContractInstance,
        noOfConfirmations,
        signersAddresses,
        gaAccount.address,
      ),
      nonce: 1,
    });
    pendingMultisigCreationTxs.value[gaAccount.address]
      .signedAttachTx = await dryAeSdk.signTransaction(attachTX, {
        innerTx: true,
        onAccount: gaAccount,
      });
    multisigAccountCreationPhase.value = MULTISIG_CREATION_PHASES.prepared;
    return gaAccount.address;
  }

  /**
   * Has the paying account sign the creation that `prepareVaultCreationAttachTx` prepared.
   * Only the last call counts: an earlier one still running ends without effect, even if it fails.
   */
  async function prepareVaultCreationRawTx(
    payerId: AccountAddress,
    accountId: AccountAddress,
  ) {
    const { signedAttachTx } = pendingMultisigCreationTxs.value[accountId];
    if (!signedAttachTx) {
      throw Error(`GA Attach Tx not found for account ${accountId}, Prepare attach transaction first`);
    }

    // Not to be created until the account picked last has signed
    lastCreationSigning += 1;
    const signing = lastCreationSigning;
    const isSuperseded = () => signing !== lastCreationSigning;
    multisigAccountCreationPhase.value = MULTISIG_CREATION_PHASES.prepared;
    // That was about the account picked before
    notEnoughBalanceToCreateMultisig.value = false;

    let paidTx: Encoded.Transaction;
    try {
      const aeSdk = await getAeSdk();
      paidTx = await aeSdk.signTransaction(
        await aeSdk.buildTx({
          tag: Tag.PayingForTx,
          payerId: payerId as Encoded.AccountAddress,
          tx: signedAttachTx,
        }),
        {
          fromAccount: payerId,
        } as any,
      );
    } catch (error) {
      if (isSuperseded()) {
        return;
      }
      throw error;
    }
    if (isSuperseded()) {
      return;
    }

    pendingMultisigCreationTxs.value[accountId].rawTx = paidTx;

    // Calculate fee
    const tx = unpackTx(paidTx, Tag.SignedTx);
    if (tx.encodedTx.tag !== Tag.PayingForTx || tx.encodedTx.tx.encodedTx.tag !== Tag.GaAttachTx) {
      throw Error('Transaction build failed');
    }
    const outerFee = tx.encodedTx.fee;
    const innerFee = tx.encodedTx.tx.encodedTx.fee;
    const creationFeeUnformatted = new BigNumber(outerFee).plus(innerFee).toFixed();
    multisigAccountCreationFee.value = +aettosToAe(creationFeeUnformatted);
    multisigAccountCreationPhase.value = MULTISIG_CREATION_PHASES.signed;
    notEnoughBalanceToCreateMultisig.value = (
      balances.value[PROTOCOLS.aeternity]?.[payerId]?.isLessThan(multisigAccountCreationFee.value)
    );
  }

  /** A node that does not answer says nothing about the vault: it is asked again a second later */
  async function askUntilAnswered<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (!isTransientRequestError(error)) {
        throw error;
      }
      await new Promise((resolve) => { setTimeout(resolve, 1000); });
      return askUntilAnswered(request);
    }
  }

  /**
   * Second step of account creation.
   * @throws Error
   */
  async function deployMultisigAccount(
    accountId: Encoded.AccountAddress,
    confirmationsRequired: number,
    signers: Encoded.AccountAddress[],
  ) {
    const { rawTx } = pendingMultisigCreationTxs.value[accountId];
    if (!rawTx) {
      throw Error(`Raw PayForTransaction not found for account ${accountId}, Prepare PayForTransaction first`);
    }

    const aeSdk = await getAeSdk();

    // Send transaction to the chain
    const { txHash } = await aeSdk.api.postTransaction({ tx: rawTx });
    // Taken by the node: given up, it would be created again, and paid for again
    const pollingResponse = await askUntilAnswered(
      () => aeSdk.poll(txHash, { blocks: DEFAULT_WAITING_HEIGHT }),
    );
    if (pollingResponse && pollingResponse.blockHeight !== -1) {
      multisigAccountCreationPhase.value = MULTISIG_CREATION_PHASES.deployed;
      const gaContract = await askUntilAnswered(() => aeSdk.getAccount(accountId));
      multisigAccountCreationPhase.value = MULTISIG_CREATION_PHASES.created;

      const currentDate = dayjs().toISOString();

      multisigAccount.value = {
        contractId: gaContract.contractId as Encoded.ContractAddress,
        balance: new BigNumber(gaContract.balance.toString()),
        gaAccountId: accountId,
        signers,
        confirmationsRequired,
        nonce: 1, // Default value for freshly created account
        createdAt: currentDate,
        updatedAt: currentDate,
        hasPendingTransaction: false,
        confirmedBy: [],
        expired: false,
        id: 0,
        proposedBy: '' as any,
        refusedBy: [],
        txHash: undefined, // set from propose
        version: MULTISIG_SUPPORTED_CONTRACT_VERSION,
        expirationHeight: 0,
        signerId: signers[0],
        height: -1,
        pending: true,
      };

      delete pendingMultisigCreationTxs.value[accountId];
    } else {
      throw Error('Vault creation transaction is not mined within the expected time');
    }

    addPendingMultisigAccount(multisigAccount.value);

    await new Promise((resolve) => {
      const interval = setInterval(() => {
        if (
          multisigAccount.value?.contractId
          && getMultisigAccountByContractId(multisigAccount.value.contractId)
        ) {
          multisigAccountCreationPhase.value = MULTISIG_CREATION_PHASES.accessible;
          resolve(true);
          clearInterval(interval);
        }
      }, 1000);
    });
  }

  return {
    multisigAccount,
    multisigAccountCreationPhase,
    pendingMultisigCreationTxs,
    multisigAccountCreationFee,
    isMultisigAccountAccessible,
    isMultisigAccountCreated,
    prepareVaultCreationAttachTx,
    prepareVaultCreationRawTx,
    deployMultisigAccount,
    notEnoughBalanceToCreateMultisig,
  };
}
