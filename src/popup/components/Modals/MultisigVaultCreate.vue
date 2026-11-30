<template>
  <Modal
    full-screen
    from-bottom
    has-close-button
    class="multisig-vault-create"
    @close="reject()"
  >
    <!--
      Step 1: The form
    -->
    <Form
      v-if="currentStep === STEPS.form"
      class="multisig-vault-create-form"
      @submit.prevent="openReviewStep"
    >
      <h2 class="text-heading-3">
        {{ $t('modals.createMultisigAccount.title') }}
      </h2>
      <div
        v-for="(signer, index) in signers"
        :key="`signer${index}`"
        :data-signer-idx="`signer-address-${index}`"
      >
        <FormSelect
          v-if="index === 0"
          v-model.trim="signer.address"
          :default-text="$t('modals.createMultisigAccount.signerInputPlaceholder')"
          :label="getSignerLabel(index)"
          :options="aeAccountsSelectOptions"
          item-title="value"
          account-select
        />
        <Field
          v-else
          v-slot="{ field, errorMessage }"
          :name="`signer-address-${index}`"
          :rules="{
            required: true,
            account_address: [PROTOCOLS.aeternity],
          }"
        >
          <FormAccountInput
            v-bind="field"
            :model-value="signer.address ? [signer.address] : undefined"
            hide-clear-icon
            single-default-format
            :label="getSignerLabel(index)"
            :placeholder="$t('modals.createMultisigAccount.signerInputPlaceholder')"
            :name="`signer-address-${index}`"
            :message="errorMessage || getErrorMessage(signer)"
            :class="{
              error: checkIfSignerAddressDuplicated(signer),
            }"
            :protocol="PROTOCOLS.aeternity"
            @update:model-value="($event) => updateSigner(index, $event[0])"
          >
            <template #label-after>
              <div class="buttons">
                <BtnIcon
                  :aria-label="$t('a11y.selectSignerAddress', { number: index + 1 })"
                  :icon="AddressBookIcon"
                  @click="updateSignerFromAddressBook(index)"
                />
                <BtnIcon
                  :aria-label="$t('a11y.scanSignerAddress', { number: index + 1 })"
                  :icon="QrScanIcon"
                  @click.prevent="scanSignerAccountQrCode(index)"
                />
              </div>
            </template>
            <template #after>
              <BtnIcon
                v-if="(
                  signers.length > MULTISIG_VAULT_MIN_NUM_OF_SIGNERS
                  && (!signer.address || signer.address.length === 0)
                )"
                :aria-label="$t('a11y.removeSigner', { number: index + 1 })"
                :icon="TrashIcon"
                data-cy="clear-address-button"
                class="close-icon"
                size="sm"
                @click="removeSigner(index)"
              />
              <BtnIcon
                v-if="signer.address?.length! > 0"
                :aria-label="$t('a11y.clearSigner', { number: index + 1 })"
                :icon="CircleCloseIcon"
                data-cy="clear-address-button"
                class="close-icon"
                size="sm"
                @click="clearSigner(index)"
              />
            </template>
          </FormAccountInput>
        </Field>
      </div>

      <div class="signers-add-wrapper">
        <BtnText
          :icon="PlusCircleIcon"
          :text="$t('modals.createMultisigAccount.addSigner')"
          data-cy="add-signer-btn"
          @click="addNewSigner"
        />

        <BtnHelp
          :title="$t('multisig.authorizedSigners')"
          :msg="$t('modals.createMultisigAccount.addSignerHelpMsg')"
          data-cy="add-signer-btn-help"
        />
      </div>

      <div class="consensus">
        <div class="description">
          {{ $t('modals.createMultisigAccount.consensusRequiredDesc') }}
        </div>

        <div class="signers-count">
          <FormNumberSelect
            v-model="confirmationsRequired"
            :size="signers.length"
            data-cy="multisig-num-of-signers-selector"
          />

          <i18n-t
            keypath="modals.createMultisigAccount.consensusRequiredContent"
            tag="span"
            class="text"
            scope="global"
          >
            <span class="text-emphasis">{{ signers.length }} </span>
          </i18n-t>

          <BtnHelp
            :title="$t('modals.createMultisigAccount.consensusRequiredHelpTitle')"
            :msg="$t('modals.createMultisigAccount.consensusRequiredHelpMsg')"
            data-cy="multisig-num-of-signers-selector-help"
          />
        </div>
      </div>
    </Form>

    <!--
      Step 2: Review
    -->
    <MultisigVaultCreateReview
      v-else-if="currentStep === STEPS.review && preparedVault"
      :signers="reviewedSigners"
      :phase="multisigAccountCreationPhase"
      :confirmations-required="preparedVault.confirmationsRequired"
      :account-id="preparedVault.accountId"
      @error="onReviewError"
    />

    <!--
      Step 3: Creation progress summary
    -->
    <MultisigVaultCreateProgress
      v-else-if="currentStep === STEPS.processing"
      :phase="multisigAccountCreationPhase"
      :multisig-account="multisigAccount"
      :is-accessible="isMultisigAccountAccessible"
      :is-created="isMultisigAccountCreated"
    />

    <template #footer>
      <BtnMain
        v-if="currentStep === STEPS.form"
        :text="$t('modals.createMultisigAccount.btnText')"
        :disabled="!canCreateMultisig || isPreparing"
        @click="openReviewStep"
      />
      <template v-else-if="currentStep === STEPS.review">
        <BtnMain
          variant="muted"
          :text="$t('common.edit')"
          @click="openFormStep"
        />
        <BtnMain
          :text="$t('modals.createMultisigAccount.createMultisigVault')"
          wide
          :disabled="!canConfirmCreation"
          @click="createMultisigAccount"
        />
      </template>
      <BtnMain
        v-else-if="currentStep === STEPS.processing"
        :text="$t('modals.creatingMultisigAccount.btnText')"
        :disabled="!(isMultisigAccountCreated || isMultisigAccountAccessible)"
        @click="navigateToMultisigVault"
      />
    </template>
  </Modal>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  onMounted,
  PropType,
  ref,
  watch,
} from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Field, Form } from 'vee-validate';
import { Encoded } from '@aeternity/aepp-sdk';

import type { ICreateMultisigAccount, ObjectValues } from '@/types';
import { MODAL_ADDRESS_BOOK_ACCOUNT_SELECTOR, PROTOCOLS } from '@/constants';
import { excludeFalsy } from '@/utils';
import { ProtocolAdapterFactory } from '@/lib/ProtocolAdapterFactory';
import { ROUTE_MULTISIG_ACCOUNT } from '@/popup/router/routeNames';
import {
  useAccounts,
  useModals,
  useMultisigAccountCreate,
  useMultisigAccounts,
} from '@/composables';
import {
  MULTISIG_CREATION_PHASES,
  MULTISIG_VAULT_MIN_NUM_OF_SIGNERS,
} from '@/protocols/aeternity/config';

import FormAccountInput from '@/popup/components/form/FormAccountInput.vue';
import Modal from '@/popup/components/Modal.vue';
import BtnMain from '@/popup/components/buttons/BtnMain.vue';
import BtnIcon from '@/popup/components/buttons/BtnIcon.vue';
import BtnText from '@/popup/components/buttons/BtnText.vue';
import BtnHelp from '@/popup/components/buttons/BtnHelp.vue';
import FormSelect from '@/popup/components/form/FormSelect.vue';
import FormNumberSelect from '@/popup/components/form/FormNumberSelect.vue';
import MultisigVaultCreateReview from '@/popup/components/MultisigVaultCreateReview.vue';
import MultisigVaultCreateProgress from '@/popup/components/MultisigVaultCreateProgress.vue';

import TrashIcon from '@/icons/trash.svg?vue-component';
import CircleCloseIcon from '@/icons/circle-close.svg?vue-component';
import QrScanIcon from '@/icons/qr-scan.svg?vue-component';
import AddressBookIcon from '@/icons/menu-card-fill.svg?vue-component';
import PlusCircleIcon from '@/icons/plus-circle.svg?vue-component';
import Logger from '@/lib/logger';

const STEPS = {
  form: 'form',
  review: 'review',
  processing: 'processing',
} as const;
type Step = ObjectValues<typeof STEPS>;

export default defineComponent({
  name: 'MultisigVaultCreate',
  components: {
    FormAccountInput,
    FormNumberSelect,
    Modal,
    BtnMain,
    BtnIcon,
    BtnText,
    BtnHelp,
    MultisigVaultCreateProgress,
    MultisigVaultCreateReview,
    FormSelect,
    Field,
    Form,
  },
  props: {
    resolve: { type: Function as PropType<() => void>, required: true },
    reject: { type: Function, required: true },
  },
  setup(props) {
    const router = useRouter();
    const { t } = useI18n();

    const { aeAccountsSelectOptions } = useAccounts();
    const { openDefaultModal, openScanQrModal, openModal } = useModals();

    const {
      setActiveMultisigAccountId,
    } = useMultisigAccounts({ pollOnce: true });

    const {
      multisigAccount,
      multisigAccountCreationPhase,
      multisigAccountCreationFee,
      isMultisigAccountAccessible,
      isMultisigAccountCreated,
      notEnoughBalanceToCreateMultisig,
      pendingMultisigCreationTxs,
      prepareVaultCreationAttachTx,
      deployMultisigAccount,
    } = useMultisigAccountCreate();

    const currentStep = ref<Step>(STEPS.form);
    const isPreparing = ref(false);

    const signers = ref<ICreateMultisigAccount[]>([]);
    const confirmationsRequired = ref<number>(MULTISIG_VAULT_MIN_NUM_OF_SIGNERS);
    /** What is reviewed and created: the form can still be edited while it is prepared */
    const preparedVault = ref<{
      accountId: Encoded.AccountAddress;
      confirmationsRequired: number;
      signers: Encoded.AccountAddress[];
    }>();
    const reviewedSigners = computed(
      () => preparedVault.value?.signers.map((address) => ({ address })) ?? [],
    );

    const toPlain = (addr?: string) => (
      (addr && addr.includes(':') ? addr.split(':')[1] : addr) as Encoded.AccountAddress);

    const signersReview = computed(() => (
      signers.value.map((s) => ({ ...s, address: toPlain(s.address) }))));

    const signersAddressList = computed(
      (): Encoded.AccountAddress[] => (signersReview.value)
        .map(({ address }) => address)
        .filter(excludeFalsy),
    );

    /** The contract takes accounts only: not a name, a contract or a mistyped address */
    function isSignerAddressValid(address?: string): boolean {
      return !!address
        && ProtocolAdapterFactory.getAdapter(PROTOCOLS.aeternity).isAccountAddressValid(address);
    }

    function checkIfSignerAddressDuplicated(signer: ICreateMultisigAccount): boolean {
      return (
        isSignerAddressValid(signer.address)
        && signersReview.value.filter(({ address }) => (
          signer.address === address)).length >= 2
      );
    }

    const isValidSigners = computed(
      () => !signersReview.value.filter(
        (signer) => (
          !isSignerAddressValid(signer.address)
          || checkIfSignerAddressDuplicated(signer)
        ),
      ).length,
    );

    const canCreateMultisig = computed(
      () => (
        signersReview.value.length >= MULTISIG_VAULT_MIN_NUM_OF_SIGNERS
        && isValidSigners.value
      ),
    );

    const canConfirmCreation = computed(
      () => (
        multisigAccountCreationPhase.value === MULTISIG_CREATION_PHASES.signed
        && !notEnoughBalanceToCreateMultisig.value
      ),
    );

    function addNewSigner() {
      signers.value.push({ address: undefined });
    }

    function removeSigner(index: number) {
      signers.value.splice(index, 1);
    }

    function clearSigner(index: number) {
      signers.value[index].address = undefined;
    }

    function updateSigner(index: number, address?: Encoded.AccountAddress) {
      // The field repeats its value when its text is emptied, as on taking an address.
      // Inside a `Field` that is still the value from before: none.
      if (!address) {
        return;
      }

      // Check if signer address already added
      if (
        signers.value.find((signer) => signer.address === address)
        && signers.value[index].address !== address
      ) {
        openDefaultModal({
          title: t('modals.createMultisigAccount.errorDuplicatingSigner'),
          icon: 'critical',
        });
        return;
      }

      // Update the signer address
      signers.value[index].address = address;
    }

    async function updateSignerFromAddressBook(index: number) {
      const addresses = await openModal<Encoded.AccountAddress[]>(
        MODAL_ADDRESS_BOOK_ACCOUNT_SELECTOR,
        { protocol: PROTOCOLS.aeternity, isSigner: true },
      );
      if (addresses) {
        updateSigner(index, addresses[0]);
      }
    }

    function getErrorMessage(signer: ICreateMultisigAccount) {
      return checkIfSignerAddressDuplicated(signer)
        ? t('modals.createMultisigAccount.errorDuplicatingInputMessage')
        : null;
    }

    /**
     * Scans a QR code and add a signer address
     * @param {number} signerIndex - The index of the signer to update the address of
     */
    async function scanSignerAccountQrCode(signerIndex: number) {
      const scanResult = await openScanQrModal({
        title: t('multisig.scanAddress'),
      });

      if (!scanResult) return;

      if (!isSignerAddressValid(scanResult)) {
        openDefaultModal({
          title: t('modals.invalid-qr-code.msg'),
          icon: 'critical',
        });
        return;
      }

      updateSigner(signerIndex, scanResult as Encoded.AccountAddress);
    }

    function getSignerLabel(index: number) {
      return `${t('modals.createMultisigAccount.signer')} ${index + 1}`;
    }

    function openFormStep() {
      currentStep.value = STEPS.form;
    }

    function showCreationError(error: any) {
      Logger.write({
        title: t('multisig.multisigVaultCreationFailed'),
        message: error?.message || t('modals.transaction-failed.msg'),
        type: 'api-response',
        modal: true,
      });
    }

    async function openReviewStep() {
      if (!canCreateMultisig.value || isPreparing.value) {
        return;
      }
      isPreparing.value = true;
      const vault = {
        confirmationsRequired: confirmationsRequired.value,
        signers: signersAddressList.value,
      };
      try {
        const accountId = await prepareVaultCreationAttachTx(
          vault.confirmationsRequired,
          vault.signers,
        );
        preparedVault.value = { ...vault, accountId };
        currentStep.value = STEPS.review;
      } catch (error) {
        showCreationError(error);
      } finally {
        isPreparing.value = false;
      }
    }

    /** The paying account did not sign: it can be picked again, or another one */
    function onReviewError(error: any) {
      // A cancelled signing, as of the AirGap dialog, has no reason
      if (error) {
        showCreationError(error);
      }
    }

    async function createMultisigAccount() {
      if (!canConfirmCreation.value) {
        return;
      }
      currentStep.value = STEPS.processing;
      try {
        const vault = preparedVault.value;
        if (!vault) {
          throw Error(String(t('multisig.multisigVaultCreationFailed')));
        }
        await deployMultisigAccount(vault.accountId, vault.confirmationsRequired, vault.signers);
      } catch (error) {
        showCreationError(error);
        currentStep.value = STEPS.form;
      }
    }

    async function navigateToMultisigVault() {
      if (multisigAccount.value) {
        props.resolve();
        setActiveMultisigAccountId(multisigAccount.value.gaAccountId);
        router.push({ name: ROUTE_MULTISIG_ACCOUNT });
      }
    }

    onMounted(() => {
      if (!signers.value.length) {
        for (let n = 0; n < MULTISIG_VAULT_MIN_NUM_OF_SIGNERS; n += 1) {
          addNewSigner();
        }
      }
    });

    watch(
      () => signers.value.length,
      (newSignersLength, oldSignersLength) => {
        if (newSignersLength < oldSignersLength && newSignersLength < confirmationsRequired.value) {
          confirmationsRequired.value = newSignersLength;
        }
      },
    );

    return {
      TrashIcon,
      CircleCloseIcon,
      QrScanIcon,
      AddressBookIcon,
      PlusCircleIcon,
      MULTISIG_VAULT_MIN_NUM_OF_SIGNERS,
      PROTOCOLS,
      STEPS,
      preparedVault,
      reviewedSigners,
      aeAccountsSelectOptions,
      multisigAccount,
      multisigAccountCreationPhase,
      pendingMultisigCreationTxs,
      multisigAccountCreationFee,
      isMultisigAccountAccessible,
      isMultisigAccountCreated,
      currentStep,
      isPreparing,
      confirmationsRequired,
      signers,
      signersReview,
      isValidSigners,
      canCreateMultisig,
      canConfirmCreation,
      openFormStep,
      onReviewError,
      getErrorMessage,
      openReviewStep,
      createMultisigAccount,
      scanSignerAccountQrCode,
      addNewSigner,
      removeSigner,
      updateSigner,
      clearSigner,
      getSignerLabel,
      navigateToMultisigVault,
      checkIfSignerAddressDuplicated,
      updateSignerFromAddressBook,
    };
  },
});
</script>

<style lang="scss" scoped>
@use '@/styles/variables' as *;
@use '@/styles/typography';
@use '@/styles/mixins';

.multisig-vault-create {
  padding-top: env(safe-area-inset-top);

  // Step 1

  &-form {
    .signers-add-wrapper {
      display: flex;
      align-items: center;
      margin: 20px 0;

      .btn-help {
        display: flex;
        margin-left: 4px;
      }
    }

    .close-icon {
      padding: 0;
      opacity: 0.5;
      z-index: 0;
    }

    .buttons {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 4px;
    }

    .description,
    .signers-count {
      color: rgba($color-white, 0.5);
    }

    .signers-count {
      display: flex;
      align-items: center;
      padding: 6px 0;

      .text-emphasis {
        color: rgba($color-white, 0.75);
      }

      .num-of-signers-selector {
        @extend %face-sans-15-regular;

        width: 45px;
        height: 40px;
        margin-right: 10px;
        border-radius: 10px;
        text-align: center;
        color: $color-white;
        border: 2px solid rgba($color-white, 0.08);
        background-color: rgba($color-white, 0.08);

        option {
          color: $color-white;
          background-color: $color-bg-6;
        }
      }

      .text {
        margin-left: 4px;
        margin-right: 8px;
      }
    }
  }
}
</style>
