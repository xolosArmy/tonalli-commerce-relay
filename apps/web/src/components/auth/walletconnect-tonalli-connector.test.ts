import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectParams, RequestArguments } from "@walletconnect/universal-provider";

import {
  createTonalliWalletConnector,
  WalletConnectTonalliConnector,
  type WalletConnectProviderLike,
  type WalletConnectRpcDebug,
} from "./walletconnect-tonalli-connector";
import { MockTonalliWalletConnector } from "./wallet-adapter";

describe("WalletConnectTonalliConnector", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR;
    delete process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
  });

  it("throws a clear error when project id is missing", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const connector = new WalletConnectTonalliConnector({});

    await expect(connector.connect()).rejects.toThrow(
      "NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is required",
    );
  });

  it("connects with the ecash namespace and signs with ecash_signMessage", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const connectCalls: ConnectParams[] = [];
    const requestCalls: Array<{ args: RequestArguments; chain?: string }> = [];
    const provider: WalletConnectProviderLike = {
      async connect(opts) {
        connectCalls.push(opts);
        return {};
      },
      async request<T = unknown>(args: RequestArguments, chain?: string) {
        requestCalls.push({ args, chain });
        return "wallet-returned-signature" as T;
      },
    };
    const connector = new WalletConnectTonalliConnector({
      projectId: "project-id",
      providerFactory: async () => provider,
    });

    const exactMessage = "  Sign in to Tonalli Commerce Relay\r\nLine two\n  ";

    await expect(
      connector.signMessage({
        address: "ecash:qbuyer",
        message: exactMessage,
      }),
    ).resolves.toBe("wallet-returned-signature");

    expect(connectCalls).toEqual([{
      namespaces: {
        ecash: {
          chains: ["ecash:1"],
          methods: ["ecash_signMessage"],
          events: [],
        },
      },
    }]);
    expect(requestCalls).toEqual([
      {
        args: {
          method: "ecash_signMessage",
          params: {
            address: "ecash:qbuyer",
            message: exactMessage,
          },
        },
        chain: "ecash:1",
      },
    ]);
  });

  it("preserves JSON-RPC provider error code, message, and data", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const providerError = Object.assign(new Error("Wallet declined signing"), {
      code: 4001,
      data: {
        reason: "User rejected request",
        requestId: "rpc-request-7",
      },
    });
    const debugUpdates: WalletConnectRpcDebug[] = [];
    const provider: WalletConnectProviderLike = {
      async connect() {
        return {};
      },
      async request() {
        throw providerError;
      },
    };
    const connector = new WalletConnectTonalliConnector({
      projectId: "project-id",
      providerFactory: async () => provider,
      onDebugUpdate: (debug) => debugUpdates.push(debug),
    });

    await expect(
      connector.signMessage({
        address: "ecash:qbuyer",
        message: "message\nwithout normalization",
      }),
    ).rejects.toMatchObject({
      name: "WalletConnectSigningError",
      message: "Wallet declined signing",
      code: 4001,
      data: {
        reason: "User rejected request",
        requestId: "rpc-request-7",
      },
    });

    expect(debugUpdates.at(-1)).toMatchObject({
      lastRpcMethod: "ecash_signMessage",
      lastRpcParamsSummary: {
        address: "ecash:qbuyer",
        messageLength: 29,
        messageLineCount: 2,
      },
      lastRpcError: {
        message: "Wallet declined signing",
        code: 4001,
        data: {
          reason: "User rejected request",
          requestId: "rpc-request-7",
        },
      },
    });
    expect(debugUpdates.at(-1)?.lastRpcError?.serialized).toContain(
      '"code": 4001',
    );
  });

  it("creates the mock connector by default", () => {
    expect(createTonalliWalletConnector()).toBeInstanceOf(
      MockTonalliWalletConnector,
    );
  });
});
