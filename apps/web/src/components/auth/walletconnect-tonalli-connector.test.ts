import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectParams, RequestArguments } from "@walletconnect/universal-provider";

import {
  createTonalliWalletConnector,
  previewPairingUri,
  WalletConnectTonalliConnector,
  type WalletConnectProviderLike,
  type WalletConnectRpcDebug,
} from "./walletconnect-tonalli-connector";
import {
  MockTonalliWalletConnector,
  type TonalliWalletStatus,
} from "./wallet-adapter";

type DisplayUriListener = (uri: string) => void;

function createProvider(
  overrides: Partial<WalletConnectProviderLike> = {},
): WalletConnectProviderLike & { emitDisplayUri: (uri: string) => void } {
  const displayUriListeners = new Set<DisplayUriListener>();

  return {
    async connect() {
      return {};
    },
    on(_event, listener) {
      displayUriListeners.add(listener);
    },
    off(_event, listener) {
      displayUriListeners.delete(listener);
    },
    async request<T = unknown>() {
      return "wallet-returned-signature" as T;
    },
    ...overrides,
    emitDisplayUri(uri: string) {
      for (const listener of displayUriListeners) {
        listener(uri);
      }
    },
  };
}

describe("WalletConnectTonalliConnector", () => {
  afterEach(() => {
    vi.useRealTimers();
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
    const provider = createProvider({
      async connect(opts) {
        connectCalls.push(opts);
        provider.emitDisplayUri("wc:test-pairing-uri");
        return {};
      },
      async request<T = unknown>(args: RequestArguments, chain?: string) {
        requestCalls.push({ args, chain });
        return "wallet-returned-signature" as T;
      },
    });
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

  it("returns the signature field from WalletConnect object responses", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const provider = createProvider({
      async connect() {
        provider.emitDisplayUri("wc:object-signature-pairing-uri");
        return {};
      },
      async request<T = unknown>() {
        return {
          signature: "signed-message",
          publicKey: "public-key",
          address: "ecash:qbuyer",
        } as T;
      },
    });
    const connector = new WalletConnectTonalliConnector({
      projectId: "project-id",
      providerFactory: async () => provider,
    });

    await expect(
      connector.signMessage({
        address: "ecash:qbuyer",
        message: "message",
      }),
    ).resolves.toBe("signed-message");
  });

  it("rejects an empty WalletConnect signature response", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const provider = createProvider({
      async connect() {
        provider.emitDisplayUri("wc:empty-signature-pairing-uri");
        return {};
      },
      async request<T = unknown>() {
        return "" as T;
      },
    });
    const connector = new WalletConnectTonalliConnector({
      projectId: "project-id",
      providerFactory: async () => provider,
    });

    await expect(
      connector.signMessage({
        address: "ecash:qbuyer",
        message: "message",
      }),
    ).rejects.toThrow("WalletConnect returned an invalid signature response");
  });

  it("rejects WalletConnect object responses without a signature", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const provider = createProvider({
      async connect() {
        provider.emitDisplayUri("wc:missing-signature-pairing-uri");
        return {};
      },
      async request<T = unknown>() {
        return {
          publicKey: "public-key",
          address: "ecash:qbuyer",
        } as T;
      },
    });
    const connector = new WalletConnectTonalliConnector({
      projectId: "project-id",
      providerFactory: async () => provider,
    });

    await expect(
      connector.signMessage({
        address: "ecash:qbuyer",
        message: "message",
      }),
    ).rejects.toThrow("WalletConnect returned an invalid signature response");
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
    const provider = createProvider({
      async connect() {
        provider.emitDisplayUri("wc:error-test-pairing-uri");
        return {};
      },
      async request() {
        throw providerError;
      },
    });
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

  it("exposes display_uri and waiting_for_pairing before session approval", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const pairingUris: string[] = [];
    const statuses: TonalliWalletStatus[] = [];
    let approveSession: (() => void) | undefined;
    const provider = createProvider({
      connect() {
        provider.emitDisplayUri(
          "wc:1234567890@2?relay-protocol=irn&symKey=secret",
        );
        return new Promise((resolve) => {
          approveSession = () => resolve({});
        });
      },
    });
    const connector = new WalletConnectTonalliConnector({
      projectId: "project-id",
      providerFactory: async () => provider,
      onPairingUri: (uri) => pairingUris.push(uri),
      onStatusChange: (status) => statuses.push(status),
    });

    const connection = connector.connect();
    await vi.waitFor(() => {
      expect(pairingUris).toHaveLength(1);
    });

    expect(connector.getPairingUri()).toBe(pairingUris[0]);
    expect(statuses).toEqual(["connecting", "waiting_for_pairing"]);

    approveSession?.();
    await expect(connection).resolves.toBeUndefined();
    expect(statuses.at(-1)).toBe("connected");
  });

  it("rejects when display_uri is not emitted before the pairing timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { location: { origin: "http://localhost:3000" } });
    const statuses: TonalliWalletStatus[] = [];
    const provider = createProvider({
      connect() {
        return new Promise(() => undefined);
      },
    });
    const connector = new WalletConnectTonalliConnector({
      projectId: "project-id",
      providerFactory: async () => provider,
      pairingUriTimeoutMs: 15_000,
      onStatusChange: (status) => statuses.push(status),
    });

    const connection = connector.connect();
    const rejection = expect(connection).rejects.toThrow(
      "WalletConnect pairing URI was not emitted. Check connector configuration.",
    );
    await vi.advanceTimersByTimeAsync(15_000);

    await rejection;
    expect(statuses).toEqual(["connecting", "error"]);
    vi.useRealTimers();
  });

  it("previews pairing URIs without exposing the full value", () => {
    expect(previewPairingUri(null)).toBeNull();
    expect(previewPairingUri("wc:short")).toBe("wc:short");
    expect(previewPairingUri("wc:1234567890", 6)).toBe("wc:123...");
  });

  it("creates the mock connector by default", () => {
    expect(createTonalliWalletConnector()).toBeInstanceOf(
      MockTonalliWalletConnector,
    );
  });
});
