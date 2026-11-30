<!-- eslint-disable vue/no-v-text-v-html-on-component -->
<template>
  <div class="multisig-vault-create-review">
    <h2 class="text-heading-3">
      {{ $t('modals.createMultisigAccount.title') }}
    </h2>

    <DetailsItem :label="$t('multisig.creatingAccount')">
      <template #value>
        <AccountSelector
          :model-value="creatorAddress"
          :options="aeAccountsSelectOptions"
          @update:model-value="pickCreator"
        />
        <i18n-t
          v-if="notEnoughBalanceToCreateMultisig"
          keypath="modals.createMultisigAccount.errorNotEnoughBalanceToCreateVault"
          tag="div"
          class="creator-error-message"
          scope="global"
        >
          <span>{{ fee }} {{ AE_SYMBOL }}</span>
        </i18n-t>
      </template>
    </DetailsItem>

    <DetailsItem :label="$t('multisig.consensus')">
      <template #label>
        <BtnHelp @help="openConsensusInfoModal" />
      </template>
      <ConsensusLabel
        :confirmations-required="confirmationsRequired"
        :signers="signers"
        :default-confirmed-by="confirmationsRequired"
      />
    </DetailsItem>

    <DetailsItem :label="$t('multisig.authorizedSigners')">
      <template #value>
        <div class="authorized-signers">
          <div
            v-for="signer in signers"
            :key="signer.address"
            class="authorized-signers-row"
          >
            <AccountItem
              :address="signer.address"
              :protocol="PROTOCOLS.aeternity"
            />
            <DialogBox
              v-if="isLocalAccountAddress(signer.address)"
              dense
              v-text="$t('common.you')"
            />
          </div>
        </div>
      </template>
    </DetailsItem>

    <LoadingIcon
      v-if="!fee || !callData || !creatorAccountFetched"
      class="loading-icon"
    />
    <template v-else>
      <DetailsItem :label="$t('transaction.fee')">
        <template #value>
          <TokenAmount
            :amount="fee"
            :symbol="AE_SYMBOL"
            :protocol="PROTOCOLS.aeternity"
            high-precision
          />
        </template>
      </DetailsItem>

      <DetailsItem
        expandable
        :label="$t('transaction.advancedDetails')"
      >
        <DetailsItem
          :label="$t('common.nonce')"
          :value="creatorAccountFetched.nonce"
        />
        <DetailsItem
          :label="$t('common.callData')"
          :value="callData"
          small
        />
      </DetailsItem>
    </template>
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  PropType,
  ref,
} from 'vue';
import { Encoded } from '@aeternity/aepp-sdk';

import type {
  AccountAddress,
  IAccountFetched,
  ICreateMultisigAccount,
  IMultisigCreationPhase,
} from '@/types';
import { MODAL_CONSENSUS_INFO, PROTOCOLS } from '@/constants';
import { AE_SYMBOL, MULTISIG_CREATION_PHASES } from '@/protocols/aeternity/config';
import { handleUnknownError } from '@/utils';
import {
  useAccounts,
  useModals,
  useMultisigAccountCreate,
  useAeSdk,
} from '@/composables';

import AccountSelector from './AccountSelector.vue';
import AccountItem from './AccountItem.vue';
import DetailsItem from './DetailsItem.vue';
import DialogBox from './DialogBox.vue';
import TokenAmount from './TokenAmount.vue';
import ConsensusLabel from './ConsensusLabel.vue';
import BtnHelp from './buttons/BtnHelp.vue';

import LoadingIcon from '../../icons/animated-spinner.svg?vue-component';

export default defineComponent({
  components: {
    BtnHelp,
    AccountSelector,
    ConsensusLabel,
    DetailsItem,
    AccountItem,
    DialogBox,
    TokenAmount,
    LoadingIcon,
  },
  props: {
    phase: { type: String as PropType<IMultisigCreationPhase>, default: null },
    signers: { type: Array as PropType<ICreateMultisigAccount[]>, required: true },
    confirmationsRequired: { type: Number, required: true },
    accountId: { type: String as PropType<Encoded.AccountAddress>, required: true },
  },
  emits: ['error'],
  setup(props, { emit }) {
    const { aeAccounts, aeAccountsSelectOptions, isLocalAccountAddress } = useAccounts();
    const {
      multisigAccountCreationFee,
      prepareVaultCreationRawTx,
      pendingMultisigCreationTxs,
      notEnoughBalanceToCreateMultisig,
    } = useMultisigAccountCreate();

    const { getAeSdk } = useAeSdk();

    const { openModal } = useModals();

    const creatorAddress = ref<AccountAddress>(
      props.signers[0].address || aeAccounts.value[0].address,
    );
    const creatorAccountFetched = ref<IAccountFetched>();
    const creatorAccount = computed(
      () => aeAccounts.value.find(({ address }) => address === creatorAddress.value),
    );
    const fee = computed(() => multisigAccountCreationFee.value);
    const callData = computed(
      () => pendingMultisigCreationTxs.value[props.accountId]
        .multisigAccountCreationEncodedCallData,
    );

    async function signBy(address: AccountAddress) {
      creatorAccountFetched.value = undefined;
      // Started first: the vault cannot be created until this account has signed
      prepareVaultCreationRawTx(address, props.accountId).catch((error) => emit('error', error));
      const aeSdk = await getAeSdk();
      let account: IAccountFetched;
      try {
        const rawAccount = await aeSdk.api.getAccountByPubkey(address);
        account = {
          ...rawAccount,
          balance: rawAccount.balance.toString(),
        };
      } catch (error) {
        handleUnknownError(error);
        account = {
          balance: '0',
          id: address,
          kind: 'basic',
          nonce: 0,
          payable: false,
        };
      }
      // Another account may have been picked meanwhile
      if (address === creatorAddress.value) {
        creatorAccountFetched.value = account;
      }
    }

    /** Picked again, an account that has not signed is asked again: its device may be at hand */
    function pickCreator(address: AccountAddress) {
      if (address !== creatorAddress.value || props.phase !== MULTISIG_CREATION_PHASES.signed) {
        creatorAddress.value = address;
        signBy(address);
      }
    }

    signBy(creatorAddress.value);

    function openConsensusInfoModal() {
      openModal(MODAL_CONSENSUS_INFO);
    }

    return {
      AE_SYMBOL,
      aeAccountsSelectOptions,
      creatorAddress,
      creatorAccount,
      creatorAccountFetched,
      isLocalAccountAddress,
      fee,
      callData,
      notEnoughBalanceToCreateMultisig,
      openConsensusInfoModal,
      pickCreator,
      PROTOCOLS,
    };
  },
});
</script>

<style lang="scss" scoped>
@use '@/styles/variables' as *;
@use '@/styles/typography';

.multisig-vault-create-review {
  display: flex;
  flex-direction: column;
  gap: var(--gap);

  .creator-error-message {
    @extend %face-sans-14-regular;

    letter-spacing: normal;
    color: $color-danger;
    line-height: 22px;

    span {
      font-weight: 500;
    }
  }

  .loading-icon {
    margin-inline: auto;
    width: 72px;
  }

  .authorized-signers {
    display: flex;
    flex-direction: column;
    gap: 4px;

    &-row {
      display: flex;
      gap: 4px;
      align-items: center;
    }
  }
}
</style>
