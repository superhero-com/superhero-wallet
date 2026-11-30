/**
 * [BLACK-BOX] The modal a multisig vault is created in: the form, the review and the progress,
 * used as a user does, and judged by what is shown and by the vault that ends up on the chain.
 * The real SDK builds and signs. The node double in ../../../helpers/multisigVaultChain.ts
 * checks the creation as a node would and keeps the vaults it accepted.
 *
 * Faked: the node, the wallet's accounts with their keys, the balances the wallet knows, the
 * multisig backend (lists no vaults) and the other modals: the account list, the address book,
 * the QR scanner and the dialogs. Addresses and amounts are rendered in full.
 */
import { computed, ref } from 'vue';
import {
  enableAutoUnmount, flushPromises, mount, type DOMWrapper, type VueWrapper,
} from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import BigNumber from 'bignumber.js';
import { MemoryAccount } from '@aeternity/aepp-sdk';

import {
  createVaultChain,
  createVaultSdks,
  holdNodeCall,
  type VaultChain,
} from '../../../helpers/multisigVaultChain';
import { restError } from '../../../helpers/restError';

const ownAccounts = [MemoryAccount.generate(), MemoryAccount.generate()];
const [OWN, OWN_SECOND] = ownAccounts.map(({ address }) => address);
const [ALICE, BOB, CAROL] = Array.from({ length: 3 }, () => MemoryAccount.generate().address);

/** Well formed, with a valid checksum, but not accounts */
const CONTRACT = ALICE.replace('ak_', 'ct_');
const ORACLE = ALICE.replace('ak_', 'ok_');
const NAME = 'vault-signer.chain';
/** An account address with its last character mistyped */
const MISTYPED = `${ALICE.slice(0, -1)}${ALICE.endsWith('1') ? '2' : '1'}`;

const sorted = (addresses: readonly string[]) => [...addresses].sort();

interface IContext {
  chain: VaultChain;
  /** The wallet's own SDK, which signs */
  wallet: ReturnType<typeof createVaultSdks>['walletSdk'];
  wrapper: VueWrapper;
  router: ReturnType<typeof createRouter>;
  /** Called by the modal when it is done */
  resolve: ReturnType<typeof vi.fn>;
  /** What the user picks or scans in the modals the form opens */
  answers: { account?: string; addressBook?: string; qrCode?: string };
  /** The dialogs shown to the user */
  dialogs: { title?: string; msg?: string }[];
  t: (key: string, params?: any) => string;
  activeVaultId: () => string;
  listedVaults: () => any[];
  /** Opens the modal again in the same wallet session. */
  reopen: () => Promise<IContext>;
}

/** Opens the modal in a wallet that was just started: two own accounts, no vaults. */
async function openModal({
  knownBalances = { [OWN]: 10, [OWN_SECOND]: 10 } as Record<string, number>,
} = {}): Promise<IContext> {
  vi.resetModules();
  localStorage.clear();

  const chain = createVaultChain();
  ownAccounts.forEach(({ address }) => chain.fund(address, 10));
  const { drySdk, walletSdk } = createVaultSdks(chain, ownAccounts);
  const answers: IContext['answers'] = {};
  const dialogs: IContext['dialogs'] = [];
  const accounts = ownAccounts.map(({ address }, idx) => ({
    address, idx, globalIdx: idx, protocol: 'aeternity', type: 'hd-wallet',
  }));
  // The real composables, loaded once the mocks are in place: a factory that loads them
  // itself would have the others bound to the real ones.
  const real = {} as {
    useAccounts: typeof import('@/composables/accounts')['useAccounts'];
    useAeSdk: typeof import('@/composables/aeSdk')['useAeSdk'];
    prepareAccountSelectOptions: typeof import('@/utils')['prepareAccountSelectOptions'];
  };
  const accountOptions = computed(() => real.prepareAccountSelectOptions(accounts as any));

  vi.doMock('@/composables/aeSdk', () => ({
    useAeSdk: () => ({
      ...real.useAeSdk(),
      getDryAeSdk: async () => drySdk,
      getAeSdk: async () => walletSdk,
    }),
  }));
  vi.doMock('@/composables/accounts', () => ({
    useAccounts: () => ({
      ...real.useAccounts(),
      accounts: ref(accounts),
      aeAccounts: ref(accounts),
      aeAccountsSelectOptions: accountOptions,
      accountsSelectOptions: accountOptions,
      isLocalAccountAddress: (address: string) => accounts.some((a) => a.address === address),
      getAccountByProtocolAndAddress: (_protocol: string, address: string) => (
        accounts.find((account) => account.address === address)
      ),
    }),
  }));
  vi.doMock('@/composables/balances', () => ({
    useBalances: () => ({
      balances: ref({
        aeternity: Object.fromEntries(
          Object.entries(knownBalances).map(([address, ae]) => [address, new BigNumber(ae)]),
        ),
      }),
    }),
  }));
  vi.doMock('@/composables/modals', () => ({
    useModals: () => ({
      openModal: async (name: string, props: any = {}) => {
        if (name === 'account-select-options') {
          const picked = props.options
            .find(({ value }: { value: string }) => value.endsWith(`:${answers.account}`));
          if (!picked) {
            throw new Error('The list was closed');
          }
          return picked.value;
        }
        return (name === 'address-book-account-selector' && answers.addressBook)
          ? [answers.addressBook]
          : undefined;
      },
      openScanQrModal: async () => answers.qrCode,
      openDefaultModal: (dialog: any) => { dialogs.push(dialog); },
      openErrorModal: async (dialog: any) => { dialogs.push(dialog); },
    }),
  }));

  await import('@/protocols/registerAdapters');
  real.prepareAccountSelectOptions = (await import('@/utils')).prepareAccountSelectOptions;
  real.useAccounts = (
    await vi.importActual<typeof import('@/composables/accounts')>('@/composables/accounts')
  ).useAccounts;
  real.useAeSdk = (
    await vi.importActual<typeof import('@/composables/aeSdk')>('@/composables/aeSdk')
  ).useAeSdk;
  await import('@/popup/plugins/veeValidate');
  const { i18n, tg } = await import('@/popup/plugins/i18n');
  const { ROUTE_MULTISIG_ACCOUNT } = await import('@/popup/router/routeNames');
  const { useMultisigAccounts } = await import('@/composables/multisigAccounts');
  const { default: MultisigVaultCreate } = await import(
    '@/popup/components/Modals/MultisigVaultCreate.vue'
  );
  const { activeMultisigAccountId, multisigAccounts } = useMultisigAccounts({
    pollingDisabled: true,
  });

  const page = { template: '<div />' };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: page },
      { path: '/multisig', name: ROUTE_MULTISIG_ACCOUNT, component: page },
    ],
  });
  await router.push('/');
  const full = (prop: string) => ({ props: [prop], template: `<span>{{ ${prop} }}</span>` });

  async function mountModal(): Promise<IContext> {
    const resolve = vi.fn();
    const wrapper = mount(MultisigVaultCreate, {
      props: { resolve, reject: vi.fn() },
      attachTo: document.body,
      global: {
        plugins: [i18n, router],
        stubs: {
          Modal: { template: '<div><slot /><slot name="footer" /></div>' },
          Avatar: true,
          AddressTruncated: full('address'),
          AccountItem: full('address'),
          Truncate: full('str'),
          TokenAmount: {
            props: ['amount', 'symbol'],
            template: '<span class="token-amount">{{ amount }} {{ symbol }}</span>',
          },
        },
      },
    });
    await flushPromises();
    return {
      chain,
      wallet: walletSdk,
      wrapper,
      router,
      resolve,
      answers,
      dialogs,
      t: tg as any,
      activeVaultId: () => activeMultisigAccountId.value,
      listedVaults: () => multisigAccounts.value,
      reopen: () => {
        wrapper.unmount();
        return mountModal();
      },
    };
  }

  return mountModal();
}

// The multisig backend lists no vaults, and the middleware no transactions
vi.stubGlobal('fetch', async (url: string) => (
  Response.json(String(url).includes('/mdw/') ? { data: [], next: null } : [])
));

enableAutoUnmount(afterEach);

beforeEach(() => {
  // The wallet looks for a new vault in its list once a second
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('@/composables/aeSdk');
  vi.doUnmock('@/composables/accounts');
  vi.doUnmock('@/composables/balances');
  vi.doUnmock('@/composables/modals');
});

const signerRow = ({ wrapper }: IContext, index: number) => (
  wrapper.get(`[data-signer-idx="signer-address-${index}"]`)
);

function button({ wrapper }: IContext, label: string) {
  const found = wrapper.findAll('button').filter((b) => b.text() === label);
  expect(found, `the "${label}" button`).toHaveLength(1);
  return found[0];
}

/** A button of a signer field, found by its accessible name */
function signerButton(
  { wrapper, t }: IContext,
  action: 'scan' | 'select' | 'remove' | 'clear',
  index: number,
) {
  const number = index + 1;
  const name = {
    scan: t('a11y.scanSignerAddress', { number }),
    select: t('a11y.selectSignerAddress', { number }),
    remove: t('a11y.removeSigner', { number }),
    clear: t('a11y.clearSigner', { number }),
  }[action];
  return wrapper.get(`button[aria-label="${name}"]`);
}

const isDisabled = (element: DOMWrapper<Element>) => element.attributes('aria-disabled') === 'true';

const createButton = (context: IContext) => (
  button(context, context.t('modals.createMultisigAccount.btnText'))
);
const createVaultButton = (context: IContext) => (
  button(context, context.t('modals.createMultisigAccount.createMultisigVault'))
);
const openVaultButton = (context: IContext) => (
  button(context, context.t('modals.creatingMultisigAccount.btnText'))
);

const isOnForm = ({ wrapper }: IContext) => wrapper.find('.multisig-vault-create-form').exists();
const isOnReview = ({ wrapper }: IContext) => (
  wrapper.find('.multisig-vault-create-review').exists()
);
const isOnProgress = ({ wrapper }: IContext) => (
  wrapper.find('.multisig-vault-creation-progress').exists()
);

/** Picks one of the wallet's accounts as the first signer, in the list the field opens. */
async function pickFirstSigner(context: IContext, address: string) {
  context.answers.account = address; // eslint-disable-line no-param-reassign
  await signerRow(context, 0).get('button.input-field-text-wrapper').trigger('click');
  await flushPromises();
}

async function typeSigner(context: IContext, index: number, text: string) {
  await signerRow(context, index).get('textarea').setValue(text);
  await flushPromises();
}

async function scanSigner(context: IContext, index: number, qrCode: string) {
  context.answers.qrCode = qrCode; // eslint-disable-line no-param-reassign
  await signerButton(context, 'scan', index).trigger('click');
  await flushPromises();
}

async function addSigner({ wrapper }: IContext) {
  await wrapper.get('[data-cy=add-signer-btn]').trigger('click');
}

const confirmationsSelect = ({ wrapper }: IContext) => (
  wrapper.get('[data-cy=multisig-num-of-signers-selector] select')
);

/** Fills the form: the first signer is one of the wallet's accounts, the others are typed. */
async function fillForm(context: IContext, signers: string[], confirmations = 2) {
  await pickFirstSigner(context, signers[0]);
  for (let index = 1; index < signers.length; index += 1) {
    if (index >= 2) {
      await addSigner(context); // eslint-disable-line no-await-in-loop
    }
    await typeSigner(context, index, signers[index]); // eslint-disable-line no-await-in-loop
  }
  await confirmationsSelect(context).setValue(confirmations);
}

/** From the filled form to the review, with the creation signed and its fee shown. */
async function review(context: IContext) {
  await createButton(context).trigger('click');
  await vi.waitFor(() => {
    expect(isOnReview(context)).toBe(true);
    expect(context.wrapper.find('.token-amount').exists()).toBe(true);
  });
}

/** Confirms the review, and waits until the vault can be opened or the creation has failed. */
async function create(context: IContext) {
  await createVaultButton(context).trigger('click');
  await vi.waitFor(() => {
    // The wallet looks for the vault in its list once a second
    vi.advanceTimersByTime(1000);
    expect(
      isOnForm(context) || (isOnProgress(context) && !isDisabled(openVaultButton(context))),
    ).toBe(true);
  });
}

const reviewedSigners = ({ wrapper }: IContext) => wrapper
  .findAll('.authorized-signers-row')
  .map((row) => row.get('span').text());

/** The account that pays, as the review names it */
const reviewedCreator = ({ wrapper }: IContext) => wrapper.get('.account-selector').text();

async function pickCreator(context: IContext, address: string) {
  context.answers.account = address; // eslint-disable-line no-param-reassign
  await context.wrapper.get('.account-selector .form-select').trigger('click');
  await flushPromises();
}

describe('MultisigVaultCreate', () => {
  describe('the form', () => {
    it('asks for two signers and two confirmations to begin with', async () => {
      const context = await openModal();
      const { wrapper, t } = context;

      expect(wrapper.findAll('[data-signer-idx] label.text-label').map((label) => label.text()))
        .toEqual([1, 2].map((number) => `${t('modals.createMultisigAccount.signer')} ${number}`));
      const select = confirmationsSelect(context);
      expect((select.element as HTMLSelectElement).value).toBe('2');
      expect(select.findAll('option').map((option) => option.text())).toEqual(['1', '2']);
      expect(isDisabled(createButton(context))).toBe(true);
    });

    it('lets the vault be created once every signer is a different account', async () => {
      const context = await openModal();

      await pickFirstSigner(context, OWN);
      expect(isDisabled(createButton(context))).toBe(true);
      await typeSigner(context, 1, ALICE);

      expect(signerRow(context, 1).text()).toContain(ALICE);
      expect(context.dialogs).toEqual([]);
      expect(isDisabled(createButton(context))).toBe(false);
    });

    it('takes a typed signer while the first one is still missing', async () => {
      const context = await openModal();

      await typeSigner(context, 1, ALICE);

      expect(signerRow(context, 1).text()).toContain(ALICE);
      expect(context.dialogs).toEqual([]);
      expect(isDisabled(createButton(context))).toBe(true);
    });

    it.each([
      { what: 'a contract address', text: CONTRACT },
      { what: 'an oracle address', text: ORACLE },
      { what: 'a name', text: NAME },
      { what: 'a mistyped address', text: MISTYPED },
      { what: 'some text', text: 'the second owner' },
    ])('does not take $what typed in as a signer', async ({ text }) => {
      const context = await openModal();

      await pickFirstSigner(context, OWN);
      await typeSigner(context, 1, text);

      expect(isDisabled(createButton(context))).toBe(true);
    });

    it.each([
      { what: 'a contract address', qrCode: CONTRACT },
      { what: 'an oracle address', qrCode: ORACLE },
      { what: 'a mistyped address', qrCode: MISTYPED },
      { what: 'a name', qrCode: NAME },
      { what: 'a link', qrCode: 'https://example.com/' },
    ])('does not take $what scanned as a signer', async ({ qrCode }) => {
      const context = await openModal();
      const { t } = context;

      await pickFirstSigner(context, OWN);
      await scanSigner(context, 1, qrCode);

      expect(context.dialogs).toEqual([
        expect.objectContaining({ title: t('modals.invalid-qr-code.msg') }),
      ]);
      expect(signerRow(context, 1).text()).not.toContain(qrCode);
      expect(isDisabled(createButton(context))).toBe(true);
    });

    it('takes a signer from a scanned code', async () => {
      const context = await openModal();

      await pickFirstSigner(context, OWN);
      await scanSigner(context, 1, ALICE);

      expect(signerRow(context, 1).text()).toContain(ALICE);
      expect(isDisabled(createButton(context))).toBe(false);
    });

    it('leaves the signer as it is when the scanner is closed', async () => {
      const context = await openModal();

      await pickFirstSigner(context, OWN);
      await typeSigner(context, 1, ALICE);
      await scanSigner(context, 1, undefined as any);

      expect(signerRow(context, 1).text()).toContain(ALICE);
      expect(context.dialogs).toEqual([]);
    });

    it('takes a signer from the address book', async () => {
      const context = await openModal();

      await pickFirstSigner(context, OWN);
      context.answers.addressBook = BOB;
      await signerButton(context, 'select', 1).trigger('click');
      await flushPromises();

      expect(signerRow(context, 1).text()).toContain(BOB);
      expect(isDisabled(createButton(context))).toBe(false);
    });

    it('does not let the first signer be named again', async () => {
      const context = await openModal();
      const { t } = context;

      await pickFirstSigner(context, OWN);
      await typeSigner(context, 1, OWN);

      expect(signerRow(context, 1).text())
        .toContain(t('modals.createMultisigAccount.errorDuplicatingInputMessage'));
      expect(isDisabled(createButton(context))).toBe(true);
    });

    it('refuses a signer that another field already has', async () => {
      const context = await openModal();
      const { t } = context;

      await fillForm(context, [OWN, ALICE]);
      await addSigner(context);
      await scanSigner(context, 2, ALICE);

      expect(context.dialogs).toEqual([
        expect.objectContaining({ title: t('modals.createMultisigAccount.errorDuplicatingSigner') }),
      ]);
      expect(signerRow(context, 2).text()).not.toContain(ALICE);
      expect(isDisabled(createButton(context))).toBe(true);
    });

    it('offers as many confirmations as there are signers', async () => {
      const context = await openModal();

      await addSigner(context);
      await addSigner(context);

      expect(context.wrapper.findAll('[data-signer-idx]')).toHaveLength(4);
      expect(confirmationsSelect(context).findAll('option').map((option) => option.text()))
        .toEqual(['1', '2', '3', '4']);
      expect((confirmationsSelect(context).element as HTMLSelectElement).value).toBe('2');
    });

    it('removes an empty signer field, but keeps two of them', async () => {
      const context = await openModal();
      const { wrapper, t } = context;
      /** One per signer field that can be removed */
      const removeButtons = () => wrapper.findAll('[data-signer-idx]').flatMap((row, index) => (
        row.findAll(`button[aria-label="${t('a11y.removeSigner', { number: index + 1 })}"]`)
      ));

      expect(removeButtons()).toHaveLength(0);
      await addSigner(context);
      // The first signer is one of the wallet's accounts, and stays
      expect(removeButtons()).toHaveLength(2);
      await signerButton(context, 'remove', 2).trigger('click');

      expect(wrapper.findAll('[data-signer-idx]')).toHaveLength(2);
      expect(removeButtons()).toHaveLength(0);
    });

    it('lowers the confirmations to the signers that are left', async () => {
      const context = await openModal();

      await fillForm(context, [OWN, ALICE], 2);
      await addSigner(context);
      await confirmationsSelect(context).setValue(3);
      await signerButton(context, 'remove', 2).trigger('click');

      expect((confirmationsSelect(context).element as HTMLSelectElement).value).toBe('2');
      expect(confirmationsSelect(context).findAll('option')).toHaveLength(2);
    });

    it('needs the signer again after it is cleared', async () => {
      const context = await openModal();

      await fillForm(context, [OWN, ALICE]);
      await signerButton(context, 'clear', 1).trigger('click');
      await flushPromises();

      expect(signerRow(context, 1).text()).not.toContain(ALICE);
      expect(isDisabled(createButton(context))).toBe(true);
    });

    // The button is disabled for the pointer only: it can be focused and pressed with a key
    it('does not go on when the disabled button is pressed', async () => {
      const context = await openModal();

      await pickFirstSigner(context, OWN);
      await createButton(context).trigger('click');
      await flushPromises();

      expect(isOnForm(context)).toBe(true);
      expect(context.chain.dryRuns).toEqual([]);
      expect(context.dialogs).toEqual([]);
    });

    it('prepares the vault once when the button is pressed twice', async () => {
      const context = await openModal();

      await fillForm(context, [OWN, ALICE]);
      createButton(context).trigger('click');
      await createButton(context).trigger('click');
      await vi.waitFor(() => expect(isOnReview(context)).toBe(true));

      expect(context.chain.dryRuns).toHaveLength(1);
    });
  });

  describe('the review', () => {
    it('shows the vault that is about to be created, and sends nothing yet', async () => {
      const context = await openModal();
      const { wrapper, chain, t } = context;

      await fillForm(context, [OWN, ALICE, BOB], 2);
      await review(context);

      expect(reviewedSigners(context)).toEqual([OWN, ALICE, BOB]);
      expect(wrapper.findAll('.authorized-signers-row').map((row) => row.text().includes(t('common.you'))))
        .toEqual([true, false, false]);
      expect(wrapper.get('.consensus-label').text().replace(/\s+/g, ' ')).toBe('2/2 of 3');
      expect(reviewedCreator(context)).toContain(OWN);
      const [fee, symbol] = wrapper.get('.token-amount').text().split(' ');
      expect(Number(fee)).toBeGreaterThan(0);
      expect(Number(fee)).toBeLessThan(0.01);
      expect(symbol).toBe('AE');
      expect(isDisabled(createVaultButton(context))).toBe(false);
      expect(chain.posted).toEqual([]);
    });

    it.each([
      { confirmations: 1, signers: [OWN, ALICE] },
      { confirmations: 2, signers: [OWN, ALICE] },
      { confirmations: 2, signers: [OWN_SECOND, ALICE, BOB] },
      { confirmations: 4, signers: [OWN, ALICE, BOB, CAROL] },
    ])(
      'creates the reviewed vault of $confirmations of $signers.length signers',
      async ({ confirmations, signers }) => {
        const context = await openModal();
        const { chain } = context;

        await fillForm(context, signers, confirmations);
        await review(context);
        const shown = {
          signers: reviewedSigners(context),
          consensus: context.wrapper.get('.consensus-label').text().replace(/\s+/g, ' '),
        };
        await create(context);

        expect(chain.vaults).toHaveLength(1);
        expect(sorted(chain.vaults[0].signers)).toEqual(sorted(signers));
        expect(chain.vaults[0].confirmationsRequired).toBe(confirmations);
        expect(shown).toEqual({
          signers,
          consensus: `${confirmations}/${confirmations} of ${signers.length}`,
        });
      },
    );

    it('has the first signer pay, unless another account is picked', async () => {
      const context = await openModal();
      const { chain } = context;
      const ownBalance = chain.balanceOf(OWN);

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      await pickCreator(context, OWN_SECOND);
      await vi.waitFor(() => expect(reviewedCreator(context)).toContain(OWN_SECOND));
      await create(context);

      expect(chain.vaults[0].payerId).toBe(OWN_SECOND);
      expect(chain.balanceOf(OWN)).toBe(ownBalance);
      expect(sorted(chain.vaults[0].signers)).toEqual(sorted([OWN, ALICE]));
    });

    it('does not let an account create the vault that cannot afford it', async () => {
      const context = await openModal({ knownBalances: { [OWN]: 0.00001, [OWN_SECOND]: 10 } });
      const { wrapper } = context;

      await fillForm(context, [OWN, ALICE]);
      await review(context);

      const fee = wrapper.get('.token-amount').text();
      expect(wrapper.get('.creator-error-message').text()).toContain(fee);
      expect(isDisabled(createVaultButton(context))).toBe(true);

      await pickCreator(context, OWN_SECOND);
      await vi.waitFor(() => expect(isDisabled(createVaultButton(context))).toBe(false));
      expect(wrapper.find('.creator-error-message').exists()).toBe(false);
    });

    it('does not create the vault until the account picked to pay has signed', async () => {
      const context = await openModal();
      const { chain } = context;

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      const isPicked = (address: string) => address === OWN_SECOND;
      const releaseAccount = holdNodeCall(chain, 'getAccountByPubkey', isPicked);
      const releaseNonce = holdNodeCall(chain, 'getAccountNextNonce', isPicked);
      await pickCreator(context, OWN_SECOND);

      expect(isDisabled(createVaultButton(context))).toBe(true);
      // The button is disabled for the pointer only: it can be focused and pressed with a key
      await createVaultButton(context).trigger('click');
      await flushPromises();
      expect(isOnReview(context)).toBe(true);
      expect(chain.posted).toEqual([]);

      releaseAccount();
      releaseNonce();
      await vi.waitFor(() => expect(isDisabled(createVaultButton(context))).toBe(false));
      await create(context);

      expect(chain.vaults[0].payerId).toBe(OWN_SECOND);
    });

    it('shows the account picked last, even if one picked before answers later', async () => {
      const context = await openModal();
      const { wrapper, chain, t } = context;
      // An account that has sent transactions before
      chain.fund(OWN_SECOND, 10, 7);
      const shownNonce = () => wrapper.findAll('.details-item')
        .find((item) => item.get('.label').text() === t('common.nonce'))
        ?.get('.value').text();

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      const release = holdNodeCall(chain, 'getAccountByPubkey', (address) => address === OWN_SECOND);
      await pickCreator(context, OWN_SECOND);
      await pickCreator(context, OWN);
      await vi.waitFor(() => expect(wrapper.find('.token-amount').exists()).toBe(true));
      release();
      await flushPromises();
      await button(context, t('transaction.advancedDetails')).trigger('click');

      expect(reviewedCreator(context)).toContain(OWN);
      expect(shownNonce()).toBe('0');
    });

    it('creates the vault as it was edited after a first review', async () => {
      const context = await openModal();
      const { chain, t } = context;

      await fillForm(context, [OWN, ALICE], 2);
      await review(context);
      await button(context, t('common.edit')).trigger('click');
      expect(signerRow(context, 1).text()).toContain(ALICE);
      await addSigner(context);
      await typeSigner(context, 2, BOB);
      await confirmationsSelect(context).setValue(3);
      await review(context);
      expect(reviewedSigners(context)).toEqual([OWN, ALICE, BOB]);
      await create(context);

      expect(chain.vaults).toHaveLength(1);
      expect(sorted(chain.vaults[0].signers)).toEqual(sorted([OWN, ALICE, BOB]));
      expect(chain.vaults[0].confirmationsRequired).toBe(3);
    });

    it('creates the vault that was reviewed when the form is edited while it is prepared', async () => {
      const context = await openModal();
      const { wrapper, chain } = context;
      const release = holdNodeCall(chain, 'protectedDryRunTxs');

      await fillForm(context, [OWN, ALICE], 2);
      await createButton(context).trigger('click');
      await flushPromises();
      await confirmationsSelect(context).setValue(1);
      await addSigner(context);
      await typeSigner(context, 2, BOB);
      release();
      await vi.waitFor(() => expect(wrapper.find('.token-amount').exists()).toBe(true));

      expect(reviewedSigners(context)).toEqual([OWN, ALICE]);
      expect(wrapper.get('.consensus-label').text().replace(/\s+/g, ' ')).toBe('2/2 of 2');
      await create(context);
      expect(chain.vaults[0].confirmationsRequired).toBe(2);
      expect(sorted(chain.vaults[0].signers)).toEqual(sorted([OWN, ALICE]));
      expect(context.listedVaults()[0]).toMatchObject({
        confirmationsRequired: 2,
        signers: [OWN, ALICE],
      });
    });
  });

  describe('the creation', () => {
    it('adds the vault to the wallet and opens it', async () => {
      const context = await openModal();
      const { wrapper, chain, t } = context;

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      await create(context);

      expect(isOnProgress(context)).toBe(true);
      expect(wrapper.get('.multisig-account-created .message').text())
        .toBe(t('modals.creatingMultisigAccount.vaultAccessibleMessage'));
      expect(context.listedVaults().map(({ gaAccountId }) => gaAccountId))
        .toEqual([chain.vaults[0].gaAccountId]);
      expect(context.resolve).not.toHaveBeenCalled();

      await openVaultButton(context).trigger('click');
      await flushPromises();

      expect(context.resolve).toHaveBeenCalledTimes(1);
      expect(context.activeVaultId()).toBe(chain.vaults[0].gaAccountId);
      expect(context.router.currentRoute.value.path).toBe('/multisig');
    });

    it('does not open the vault before it is on the chain', async () => {
      const context = await openModal();
      const { wrapper, chain, t } = context;
      let mine = () => {};
      const { postTransaction } = chain.node;
      vi.spyOn(chain.node, 'postTransaction').mockImplementation(async (body) => {
        await new Promise<void>((resolve) => { mine = resolve; });
        return postTransaction(body);
      });

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      await createVaultButton(context).trigger('click');
      await flushPromises();

      expect(isOnProgress(context)).toBe(true);
      expect(isDisabled(openVaultButton(context))).toBe(true);
      expect(wrapper.find('.multisig-account-created').exists()).toBe(false);
      await openVaultButton(context).trigger('click');
      expect(context.resolve).not.toHaveBeenCalled();
      expect(context.router.currentRoute.value.path).toBe('/');

      mine();
      await flushPromises();
      vi.advanceTimersByTime(1000);
      await flushPromises();

      expect(isDisabled(openVaultButton(context))).toBe(false);
      expect(wrapper.get('.multisig-account-created .message').text())
        .toBe(t('modals.creatingMultisigAccount.vaultAccessibleMessage'));
    });

    it.each([
      {
        failure: 'the node refuses the transaction',
        error: () => restError('v3/transactions error: Invalid tx', { statusCode: 400 }),
        message: 'Invalid tx',
      },
      {
        failure: 'the node cannot be reached',
        error: () => restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }),
        message: 'Failed to fetch',
      },
    ])('says that the creation failed when $failure, and returns to the form', async ({
      error, message,
    }) => {
      const context = await openModal();
      const { chain, t } = context;
      vi.spyOn(chain.node, 'postTransaction').mockRejectedValue(error());

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      await create(context);

      expect(context.dialogs).toHaveLength(1);
      expect(context.dialogs[0].title).toBe(t('multisig.multisigVaultCreationFailed'));
      expect(context.dialogs[0].msg).toContain(message);
      expect(isOnForm(context)).toBe(true);
      expect(signerRow(context, 1).text()).toContain(ALICE);
      expect(context.listedVaults()).toEqual([]);
    });

    it('creates the vault at a second attempt', async () => {
      const context = await openModal();
      const { chain } = context;
      vi.spyOn(chain.node, 'postTransaction').mockRejectedValueOnce(
        restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }),
      );

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      await create(context);
      await review(context);
      await create(context);

      expect(chain.vaults).toHaveLength(1);
      expect(sorted(chain.vaults[0].signers)).toEqual(sorted([OWN, ALICE]));
      expect(context.listedVaults()).toHaveLength(1);
    });

    it('says that the vault could not be prepared, and lets it be tried again', async () => {
      const context = await openModal();
      const { chain, t } = context;
      vi.spyOn(chain.node, 'protectedDryRunTxs').mockRejectedValueOnce(
        restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }),
      );

      await fillForm(context, [OWN, ALICE]);
      await createButton(context).trigger('click');
      await flushPromises();

      expect(isOnForm(context)).toBe(true);
      expect(context.dialogs).toEqual([expect.objectContaining({
        title: t('multisig.multisigVaultCreationFailed'),
        msg: expect.stringContaining('Failed to fetch'),
      })]);
      expect(isDisabled(createButton(context))).toBe(false);

      await review(context);
      await create(context);
      expect(chain.vaults).toHaveLength(1);
    });

    it('says that the paying account could not sign, and lets another one pay', async () => {
      const context = await openModal();
      const { chain, t } = context;
      const release = holdNodeCall(chain, 'getAccountNextNonce', (address) => address === OWN);

      await fillForm(context, [OWN, ALICE]);
      await createButton(context).trigger('click');
      await vi.waitFor(() => expect(isOnReview(context)).toBe(true));
      release(restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }));
      await flushPromises();

      expect(isOnReview(context)).toBe(true);
      expect(context.dialogs).toEqual([expect.objectContaining({
        title: t('multisig.multisigVaultCreationFailed'),
        msg: expect.stringContaining('Failed to fetch'),
      })]);
      expect(isDisabled(createVaultButton(context))).toBe(true);

      // E.g. when the first signer is a device that is not at hand
      await pickCreator(context, OWN_SECOND);
      await vi.waitFor(() => expect(isDisabled(createVaultButton(context))).toBe(false));
      await create(context);
      expect(chain.vaults).toHaveLength(1);
      expect(chain.vaults[0].payerId).toBe(OWN_SECOND);
    });

    it('asks the account that could not sign again when it is picked again', async () => {
      const context = await openModal();
      const { chain } = context;
      const release = holdNodeCall(chain, 'getAccountNextNonce', (address) => address === OWN);

      await fillForm(context, [OWN, ALICE]);
      await createButton(context).trigger('click');
      await vi.waitFor(() => expect(isOnReview(context)).toBe(true));
      release(restError('Failed to fetch', { code: 'REQUEST_SEND_ERROR' }));
      await flushPromises();
      expect(isDisabled(createVaultButton(context))).toBe(true);

      // E.g. once the device is at hand
      await pickCreator(context, OWN);
      await vi.waitFor(() => expect(isDisabled(createVaultButton(context))).toBe(false));
      await create(context);
      expect(chain.vaults).toHaveLength(1);
      expect(chain.vaults[0].payerId).toBe(OWN);
    });

    // A signing by a device is a prompt on it
    it('does not ask the account picked again to sign again once it has', async () => {
      const context = await openModal();
      const signing = vi.spyOn(context.wallet, 'signTransaction');

      await fillForm(context, [OWN, ALICE]);
      await review(context);
      expect(signing).toHaveBeenCalledTimes(1);
      await pickCreator(context, OWN);

      expect(signing).toHaveBeenCalledTimes(1);
      expect(isDisabled(createVaultButton(context))).toBe(false);
    });

    it('stays on the review, without a word, when the signing is cancelled', async () => {
      const context = await openModal();
      // As the AirGap dialog does when it is closed
      vi.spyOn(context.wallet, 'signTransaction').mockRejectedValueOnce(undefined);

      await fillForm(context, [OWN, ALICE]);
      await createButton(context).trigger('click');
      await vi.waitFor(() => expect(isOnReview(context)).toBe(true));
      await flushPromises();

      expect(context.dialogs).toEqual([]);
      expect(isOnReview(context)).toBe(true);
      expect(isDisabled(createVaultButton(context))).toBe(true);
    });

    it('creates a second vault in the same session', async () => {
      const first = await openModal();
      const { chain } = first;
      await fillForm(first, [OWN, ALICE], 2);
      await review(first);
      await create(first);

      const second = await first.reopen();
      expect(isOnForm(second)).toBe(true);
      expect(isDisabled(createButton(second))).toBe(true);
      await fillForm(second, [OWN_SECOND, BOB, CAROL], 3);
      await review(second);
      await create(second);

      expect(chain.vaults).toHaveLength(2);
      expect(chain.vaults[0].gaAccountId).not.toBe(chain.vaults[1].gaAccountId);
      expect(sorted(chain.vaults[1].signers)).toEqual(sorted([OWN_SECOND, BOB, CAROL]));
      expect(chain.vaults[1].confirmationsRequired).toBe(3);
      expect(second.listedVaults().map(({ gaAccountId }) => gaAccountId))
        .toEqual(chain.vaults.map(({ gaAccountId }) => gaAccountId));
    });
  });
});
