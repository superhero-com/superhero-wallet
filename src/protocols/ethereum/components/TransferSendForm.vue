<template>
  <TransferSendFormBase
    v-bind="$attrs"
    :transfer-data="transferData"
    :fee="numericFee"
    :max-fee="numericMaxFee"
    :fee-symbol="coinSymbol"
    :protocol="protocol"
    class="transfer-send-form"
  >
    <template #recipient>
      <TransferSendRecipient
        ref="recipientField"
        v-model="formModel.addresses"
        :max-recipients="10"
        :placeholder="recipientPlaceholderText"
        :errors="errors"
        :protocol="protocol"
        :validation-rules="{ account_address: [protocol] }"
        @open-qr-modal="scanTransferQrCode()"
      />
    </template>

    <template #amount>
      <TransferSendAmount
        v-model="formModel.amount"
        :errors="errors"
        :selected-asset="formModel.selectedAsset"
        :protocol="protocol"
        :blink-on-change="shouldUseMaxAmount"
        :validation-rules="{
          ...+balance.minus(maxFee) > 0
            ? { max_value: max }
            : {},
          enough_coin: [maxFee.toString(), coinSymbol],
        }"
        @update:model-value="shouldUseMaxAmount = false"
        @asset-selected="handleAssetChange"
      >
        <template #label-after>
          <BtnMaxAmount
            :is-max="shouldUseMaxAmount"
            @click="toggleMaxAmount"
          />
        </template>
      </TransferSendAmount>
      <details v-if="missingUsdc">
        <summary>{{ $t('modals.send.usdcShortfall', { amount: missingUsdc }) }}</summary>
        <p>{{ $t('modals.send.fundSeparately') }}</p>
        <p>
          <a
            href="https://www.bitpont.com/swap/ethereum/eth/usdc/#swap-workspace"
            target="_blank"
            rel="noopener noreferrer"
          >{{ $t('modals.send.swapEth') }}</a>
        </p>
        <p>
          <a
            href="https://www.bitpont.com/bridge/polygon/usdc/ethereum/usdc/#bridgeTicket"
            target="_blank"
            rel="noopener noreferrer"
          >{{ $t('modals.send.bridgeUsdc') }}</a>
        </p>
        <p>
          <a
            href="https://www.bitpont.com/bridge/evm-56/usdt/ethereum/usdc/#bridgeTicket"
            target="_blank"
            rel="noopener noreferrer"
          >{{ $t('modals.send.bridgeBnbUsdt') }}</a>
        </p>
      </details>
    </template>

    <template #extra>
      <DetailsItem
        v-show="activeNetwork.type !== NETWORK_TYPE_TESTNET"
        :label="$t('modals.send.transactionSpeed')"
      >
        <template #value>
          <TransactionSpeedPicker
            v-model="feeSelectedIndex"
            :fee-list="feeList"
          />
        </template>
      </DetailsItem>
    </template>
  </TransferSendFormBase>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  nextTick,
  onMounted,
  onUnmounted,
  PropType,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import BigNumber from 'bignumber.js';

import type {
  AssetContractId,
  IAsset,
  Protocol,
  TransferFormModel,
} from '@/types';
import {
  useAccountAssetsList,
  useBalances,
  useCurrencies,
  useNetworks,
  useAccounts,
  useUi,
} from '@/composables';
import { useEthFeeCalculation } from '@/protocols/ethereum/composables/ethFeeCalculation';
import { useEthTokenBalance } from '@/protocols/ethereum/composables/ethTokenBalance';
import { usdcShortfall } from '@/protocols/ethereum/helpers/usdcFunding';
import { useTransferSendForm } from '@/composables/transferSendForm';
import { useCoinMaxAmount } from '@/composables/coinMaxAmount';
import { NETWORK_TYPE_TESTNET, PROTOCOLS } from '@/constants';
import { executeAndSetInterval, isEvmContract } from '@/utils';
import { ProtocolAdapterFactory } from '@/lib/ProtocolAdapterFactory';
import {
  ETH_COIN_PRECISION,
  ETH_COIN_SYMBOL,
  ETH_PROTOCOL_NAME,
} from '@/protocols/ethereum/config';
import { getTokenTransferGasLimit } from '@/protocols/ethereum/helpers';

import DetailsItem from '@/popup/components/DetailsItem.vue';
import TransferSendFormBase from '@/popup/components/TransferSendFormBase.vue';
import TransferSendRecipient from '@/popup/components/TransferSend/TransferSendRecipient.vue';
import TransferSendAmount from '@/popup/components/TransferSend/TransferSendAmount.vue';
import TransactionSpeedPicker from '@/popup/components/TransactionSpeedPicker.vue';
import BtnMaxAmount from '@/popup/components/buttons/BtnMaxAmount.vue';

export default defineComponent({
  name: 'EthTransferSendForm',
  components: {
    BtnMaxAmount,
    TransactionSpeedPicker,
    DetailsItem,
    TransferSendAmount,
    TransferSendRecipient,
    TransferSendFormBase,
  },
  props: {
    transferData: { type: Object as PropType<TransferFormModel>, required: true },
    protocol: { type: String as PropType<Protocol>, required: true },
  },
  emits: [
    'update:transferData',
    'success',
    'error',
  ],
  setup(props, { emit }) {
    const adapter = computed(() => ProtocolAdapterFactory.getAdapter(props.protocol));
    const coinSymbol = computed(() => adapter.value.coinSymbol);

    const { t } = useI18n();
    const { activeNetwork } = useNetworks();
    const { isAppActive } = useUi();
    const { marketData } = useCurrencies();
    const { balance } = useBalances();
    const { activeAccount } = useAccounts();
    const { accountAssets } = useAccountAssetsList();
    const { getSpendableTokenBalance } = useEthTokenBalance();

    function getSelectedAssetValue(assetContractId?: AssetContractId, selectedAsset?: IAsset) {
      if (assetContractId) {
        return accountAssets.value.find(({ contractId }) => contractId === assetContractId);
      } if (!selectedAsset) {
        return ProtocolAdapterFactory
          .getAdapter(props.protocol)
          .getDefaultCoin(marketData.value!, +balance.value);
      }
      return undefined;
    }
    const {
      formModel,
      errors,
      hasError,
      invoiceId,
      invoiceContract,
      scanTransferQrCode,
      handleAssetChange,
    } = useTransferSendForm({
      transferData: props.transferData,
      getSelectedAssetValue,
    });
    const recipientsCount = computed(() => formModel.value.addresses?.length || 1);
    const {
      fee,
      maxFee,
      feeList,
      feeSelectedIndex,
      maxFeePerGas,
      maxPriorityFeePerGas,
      updateFeeList,
    } = useEthFeeCalculation(props.protocol, recipientsCount);

    const shouldUseMaxAmount = ref(false);
    const tokenBalance = ref<BigNumber | null>(null);
    const recipientField = shallowRef<InstanceType<typeof TransferSendRecipient> | null>(null);
    const fundingBalance = shallowRef<BigNumber | null>(null);
    let readRevision = 0;
    const missingUsdc = computed(() => usdcShortfall({
      enabled: process.env.BITPONT_USDC_FUNDING === 'true' && isAppActive.value,
      network: activeNetwork.value.type,
      chainId: activeNetwork.value.protocols[props.protocol]?.chainId,
      protocol: props.protocol,
      contract: formModel.value.selectedAsset?.contractId,
      decimals: formModel.value.selectedAsset?.decimals,
      // The form model may already have changed while the field is validating.
      recipients: formModel.value.addresses?.[0]
        && formModel.value.addresses[0] === recipientField.value?.validatedRecipient
        ? formModel.value.addresses.length : 0,
      amount: String(formModel.value.amount || ''),
      spendable: fundingBalance.value,
    }));

    watch(
      () => [
        // A swap or bridge in another tab can change the balance mid-read.
        isAppActive.value,
        activeAccount.value?.address,
        activeNetwork.value.type,
        activeNetwork.value.protocols[props.protocol]?.nodeUrl,
        activeNetwork.value.protocols[props.protocol]?.chainId,
        props.protocol,
        formModel.value.selectedAsset?.contractId,
      ],
      () => {
        readRevision += 1;
        fundingBalance.value = null;
      },
      { flush: 'sync' },
    );

    const { max } = useCoinMaxAmount({ formModel, fee: maxFee, tokenBalance });

    const numericFee = computed(() => +fee.value.toFixed());
    const numericMaxFee = computed(() => +maxFee.value.toFixed());

    const recipientPlaceholderText = `${t('modals.send.recipientPlaceholderProtocol', { name: props.protocol })}`;

    function emitCurrentFormModelState() {
      const inputPayload: TransferFormModel = {
        ...formModel.value,
        fee: fee.value as BigNumber,
        maxFeePerGas: maxFeePerGas.value?.toFormat(ETH_COIN_PRECISION),
        maxPriorityFeePerGas: maxPriorityFeePerGas.value?.toFormat(ETH_COIN_PRECISION),
        total: numericFee.value + +(formModel.value?.amount || 0) * recipientsCount.value,
        invoiceId: invoiceId.value,
        invoiceContract: invoiceContract.value,
      };
      emit('update:transferData', inputPayload);
      return nextTick();
    }

    // Method called from a parent scope - avoid changing its name.
    async function submit() {
      if (!hasError.value) {
        await emitCurrentFormModelState();
        emit('success');
      }
    }

    function toggleMaxAmount() {
      shouldUseMaxAmount.value = !shouldUseMaxAmount.value;
      if (shouldUseMaxAmount.value) {
        formModel.value.amount = max.value;
      }
    }

    async function getTransferGasLimit() {
      const amount = new BigNumber(formModel.value.amount || 0);
      if (
        !isEvmContract(props.transferData.selectedAsset?.contractId)
        && amount.gt(0)
        && formModel.value.addresses?.length
      ) {
        // Use the active protocol's node URL
        const { nodeUrl } = activeNetwork.value.protocols[props.protocol];

        const results = await Promise.all(
          formModel.value.addresses.map((address) => getTokenTransferGasLimit(
            formModel.value.selectedAsset?.contractId!,
            address,
            activeAccount.value?.address,
            amount,
            nodeUrl,
          )),
        );

        // The fee is per transaction and gets multiplied by the recipients count.
        return Math.max(...results);
      }
      return undefined;
    }

    async function updateTokenBalance() {
      readRevision += 1;
      const revision = readRevision;
      const contractId = formModel.value.selectedAsset?.contractId;
      const owner = activeAccount.value?.address;
      if (!contractId || isEvmContract(contractId) || !owner) {
        return;
      }
      const { nodeUrl } = activeNetwork.value.protocols[props.protocol];
      try {
        const nodeTokenBalance = await getSpendableTokenBalance(contractId, owner, nodeUrl);
        if (revision === readRevision) fundingBalance.value = nodeTokenBalance;
        if (formModel.value.selectedAsset?.contractId === contractId) {
          tokenBalance.value = nodeTokenBalance;
        }
      } catch {
        if (revision === readRevision) fundingBalance.value = null;
        // Max keeps the balance it had
      }
    }

    let polling: NodeJS.Timeout | null = null;

    onMounted(() => {
      polling = executeAndSetInterval(async () => {
        updateTokenBalance();
        updateFeeList(await getTransferGasLimit());
      }, 5000);
    });

    onUnmounted(() => {
      if (polling) {
        clearInterval(polling);
      }
    });

    watch(
      () => formModel.value.selectedAsset,
      async () => {
        updateFeeList(await getTransferGasLimit());
      },
    );

    watch(
      () => formModel.value.selectedAsset?.contractId,
      () => {
        tokenBalance.value = null;
        updateTokenBalance();
      },
    );

    watch(
      max,
      (newMax) => {
        if (shouldUseMaxAmount.value) {
          formModel.value.amount = newMax;
        }
      },
    );

    watch(
      hasError,
      (val) => emit('error', val),
      { deep: true },
    );

    watch(
      formModel,
      () => {
        emitCurrentFormModelState();
      },
      { deep: true },
    );

    return {
      coinSymbol,
      recipientField,
      missingUsdc,
      ETH_PROTOCOL_NAME,
      ETH_COIN_SYMBOL,
      PROTOCOLS,
      NETWORK_TYPE_TESTNET,
      formModel,
      activeNetwork,
      maxFee,
      feeList,
      recipientPlaceholderText,
      feeSelectedIndex,
      numericFee,
      numericMaxFee,
      errors,
      balance,
      max,
      recipientsCount,
      shouldUseMaxAmount,
      scanTransferQrCode,
      handleAssetChange,
      submit,
      toggleMaxAmount,
    };
  },
});
</script>
