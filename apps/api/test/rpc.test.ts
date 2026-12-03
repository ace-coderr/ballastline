import { describe, expect, it } from "vitest";
import { PM_AMM_PROGRAM_ID } from "@ballastline/engine";
import { rejection } from "../src/rpc";

describe("rpc proxy allow-list", () => {
  it("forwards ordinary reads and sends", () => {
    for (const method of [
      "getLatestBlockhash",
      "getMultipleAccounts",
      "sendTransaction",
      "simulateTransaction",
    ]) {
      expect(rejection({ jsonrpc: "2.0", id: 1, method, params: [] })).toBeNull();
    }
  });

  it("refuses methods outside the list", () => {
    for (const method of ["requestAirdrop", "getBlock", "getLargestAccounts", "getSupply"]) {
      expect(rejection({ method })).toMatch(/not allowed/);
    }
  });

  it("limits getProgramAccounts to our two programs", () => {
    expect(
      rejection({ method: "getProgramAccounts", params: [PM_AMM_PROGRAM_ID.toBase58()] }),
    ).toBeNull();
    expect(
      rejection({
        method: "getProgramAccounts",
        params: ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"],
      }),
    ).toMatch(/only allowed/);
    expect(rejection({ method: "getProgramAccounts" })).toMatch(/only allowed/);
  });

  it("refuses things that are not calls", () => {
    expect(rejection(null as never)).toMatch(/not a JSON-RPC call/);
    expect(rejection({} as never)).toMatch(/not a JSON-RPC call/);
  });
});
