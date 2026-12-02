/**
 * "Devnet Test Wallet": a throwaway keypair kept in this browser's localStorage.
 * For trying Ballastline without installing an extension. DEVNET AND MOCK USDC ONLY:
 * never send real funds to this address. The UI says so wherever it is offered.
 */
import {
  BaseSignerWalletAdapter,
  WalletConnectionError,
  WalletNotConnectedError,
  WalletReadyState,
  type SupportedTransactionVersions,
  type WalletName,
} from "@solana/wallet-adapter-base";
import {
  Keypair,
  type PublicKey,
  type Transaction,
  type VersionedTransaction,
} from "@solana/web3.js";

export const TestWalletName = "Devnet Test Wallet" as WalletName<"Devnet Test Wallet">;
const STORAGE_KEY = "ballastline.devnetTestWallet.v1";

const ICON =
  "data:image/svg+xml;base64," +
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#0b6e78"/><path d="M8 20c3-6 5 4 8-2s5 4 8-2" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round"/></svg>`,
  );

function loadOrCreate(): Keypair {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
    } catch {
      /* fall through and make a new one */
    }
  }
  const kp = Keypair.generate();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

export class TestWalletAdapter extends BaseSignerWalletAdapter {
  name = TestWalletName;
  url = "https://github.com/ace-coderr/ballastline";
  icon = ICON;
  supportedTransactionVersions: SupportedTransactionVersions = new Set(["legacy", 0]);

  private keypair: Keypair | null = null;
  private isConnecting = false;

  get publicKey(): PublicKey | null {
    return this.keypair?.publicKey ?? null;
  }
  get connecting(): boolean {
    return this.isConnecting;
  }
  get readyState(): WalletReadyState {
    return WalletReadyState.Loadable;
  }

  async connect(): Promise<void> {
    if (this.isConnecting) return;
    this.isConnecting = true;
    try {
      this.keypair ??= loadOrCreate();
      // Always announce: the wallet provider may attach its listener after our first call.
      this.emit("connect", this.keypair.publicKey);
    } catch (e) {
      throw new WalletConnectionError(e instanceof Error ? e.message : String(e), e);
    } finally {
      this.isConnecting = false;
    }
  }

  async disconnect(): Promise<void> {
    if (!this.keypair) return;
    this.keypair = null;
    this.emit("disconnect");
  }

  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    if (!this.keypair) throw new WalletNotConnectedError();
    if ("version" in tx) tx.sign([this.keypair]);
    else tx.partialSign(this.keypair);
    return tx;
  }

  override async signAllTransactions<T extends Transaction | VersionedTransaction>(
    txs: T[],
  ): Promise<T[]> {
    const out: T[] = [];
    for (const tx of txs) out.push(await this.signTransaction(tx));
    return out;
  }
}

/** Forget the stored test key (the next connect makes a fresh one). */
export function resetTestWallet(): void {
  localStorage.removeItem(STORAGE_KEY);
}
