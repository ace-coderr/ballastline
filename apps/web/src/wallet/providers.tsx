import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { useMemo, type ReactNode } from "react";
import { CONFIG, connectionConfig } from "../lib/config";
import { TestWalletAdapter, TestWalletName } from "./burner";

export function WalletProviders({ children }: { children: ReactNode }) {
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter(), new TestWalletAdapter()],
    [],
  );
  return (
    <ConnectionProvider endpoint={CONFIG.rpcEndpoints[0]!} config={connectionConfig()}>
      {/* Reconnect only the Devnet Test Wallet on page load: its key is in this browser, so no
          popup can appear. Extension wallets stay a click away. */}
      <WalletProvider
        wallets={wallets}
        autoConnect={(adapter) => Promise.resolve(adapter.name === TestWalletName)}
      >
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
