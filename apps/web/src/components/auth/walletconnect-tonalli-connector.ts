import type {
  ConnectParams,
  RequestArguments,
  UniversalProviderOpts,
} from "@walletconnect/universal-provider";

import {
  MockTonalliWalletConnector,
  type TonalliWalletConnector,
} from "./wallet-adapter";

const TONALLI_CHAIN_ID = "ecash:1";
const TONALLI_NAMESPACE = "ecash";
const SIGN_MESSAGE_METHOD = "ecash_signMessage";

export interface WalletConnectProviderLike {
  session?: unknown;
  connect(opts: ConnectParams): Promise<unknown>;
  request<T = unknown>(
    args: RequestArguments,
    chain?: string,
  ): Promise<T>;
}

export type WalletConnectProviderFactory = (
  opts: UniversalProviderOpts,
) => Promise<WalletConnectProviderLike>;

export interface WalletConnectTonalliConnectorOptions {
  projectId?: string;
  relayUrl?: string;
  providerFactory?: WalletConnectProviderFactory;
  onDebugUpdate?: (debug: WalletConnectRpcDebug) => void;
}

export interface WalletConnectRpcError {
  message: string;
  code?: string | number;
  data?: unknown;
  serialized: string;
}

export interface WalletConnectRpcDebug {
  lastRpcMethod: string | null;
  lastRpcParamsSummary: {
    address: string;
    messageLength: number;
    messageLineCount: number;
  } | null;
  lastRpcError: WalletConnectRpcError | null;
}

export class WalletConnectSigningError extends Error {
  readonly code?: string | number;
  readonly data?: unknown;
  readonly serialized: string;

  constructor(details: WalletConnectRpcError, options?: ErrorOptions) {
    super(details.message, options);
    this.name = "WalletConnectSigningError";
    this.code = details.code;
    this.data = details.data;
    this.serialized = details.serialized;
  }
}

export class WalletConnectTonalliConnector implements TonalliWalletConnector {
  private provider: WalletConnectProviderLike | null = null;
  private debug: WalletConnectRpcDebug = {
    lastRpcMethod: null,
    lastRpcParamsSummary: null,
    lastRpcError: null,
  };

  constructor(private readonly options: WalletConnectTonalliConnectorOptions) {}

  async connect(): Promise<void> {
    const provider = await this.getProvider();

    if (provider.session !== undefined) {
      return;
    }

    await provider.connect({
      namespaces: {
        [TONALLI_NAMESPACE]: {
          chains: [TONALLI_CHAIN_ID],
          methods: [SIGN_MESSAGE_METHOD],
          events: [],
        },
      },
    });
  }

  async signMessage(input: {
    address: string;
    message: string;
  }): Promise<string> {
    if (input.message.length === 0) {
      throw new Error("WalletConnect requires a non-empty message");
    }

    await this.connect();
    const provider = await this.getProvider();
    const request: RequestArguments = {
      method: SIGN_MESSAGE_METHOD,
      params: {
        address: input.address,
        message: input.message,
      },
    };

    this.updateDebug({
      lastRpcMethod: request.method,
      lastRpcParamsSummary: {
        address: input.address,
        messageLength: input.message.length,
        messageLineCount: input.message.split("\n").length,
      },
      lastRpcError: null,
    });

    let result: unknown;
    try {
      result = await provider.request(request, TONALLI_CHAIN_ID);
    } catch (caught) {
      const details = describeWalletConnectError(caught);
      this.updateDebug({ ...this.debug, lastRpcError: details });
      throw new WalletConnectSigningError(details, { cause: caught });
    }

    if (typeof result !== "string" || result.length === 0) {
      const details = describeWalletConnectError(
        new Error("WalletConnect returned an empty signature"),
      );
      this.updateDebug({ ...this.debug, lastRpcError: details });
      throw new WalletConnectSigningError(details);
    }

    return result;
  }

  private updateDebug(debug: WalletConnectRpcDebug): void {
    this.debug = debug;
    this.options.onDebugUpdate?.(debug);
  }

  private async getProvider(): Promise<WalletConnectProviderLike> {
    if (this.provider !== null) {
      return this.provider;
    }

    if (typeof window === "undefined") {
      throw new Error("WalletConnect is only available in the browser");
    }

    if (this.options.projectId === undefined || this.options.projectId === "") {
      throw new Error("NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is required");
    }

    const providerFactory =
      this.options.providerFactory ?? defaultProviderFactory;

    this.provider = await providerFactory({
      projectId: this.options.projectId,
      relayUrl: this.options.relayUrl,
      metadata: {
        name: "Tonalli Commerce Relay",
        description: "TonalliAuth session signing",
        url: window.location.origin,
        icons: [],
      },
    });

    return this.provider;
  }
}

export function createTonalliWalletConnector(options?: {
  onDebugUpdate?: (debug: WalletConnectRpcDebug) => void;
}): TonalliWalletConnector {
  if (process.env.NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR === "walletconnect") {
    return new WalletConnectTonalliConnector({
      projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
      relayUrl: process.env.NEXT_PUBLIC_TONALLI_WC_RELAY_URL,
      onDebugUpdate: options?.onDebugUpdate,
    });
  }

  return new MockTonalliWalletConnector();
}

export function describeWalletConnectError(
  caught: unknown,
): WalletConnectRpcError {
  const record = isRecord(caught) ? caught : null;
  const message =
    caught instanceof Error
      ? caught.message
      : typeof record?.message === "string"
        ? record.message
        : "Unexpected WalletConnect provider error";
  const code =
    typeof record?.code === "string" || typeof record?.code === "number"
      ? record.code
      : undefined;
  const data =
    record !== null && Object.hasOwn(record, "data")
      ? sanitizeForDiagnostics(record.data)
      : undefined;

  return {
    message,
    ...(code === undefined ? {} : { code }),
    ...(data === undefined ? {} : { data }),
    serialized: safeSerializeError(caught),
  };
}

function safeSerializeError(caught: unknown): string {
  const errorRecord =
    caught instanceof Error
      ? {
          name: caught.name,
          message: caught.message,
          stack: caught.stack,
          ...Object.fromEntries(
            Object.entries(caught).filter(([key]) => key !== "cause"),
          ),
        }
      : caught;

  try {
    return JSON.stringify(sanitizeForDiagnostics(errorRecord), null, 2);
  } catch {
    return JSON.stringify({ message: "Unable to serialize provider error" });
  }
}

function sanitizeForDiagnostics(
  value: unknown,
  seen: WeakSet<object> = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value === "undefined") {
    return "[undefined]";
  }

  if (typeof value === "function" || typeof value === "symbol") {
    return `[${typeof value}]`;
  }

  if (depth >= 6) {
    return "[max depth]";
  }

  if (seen.has(value)) {
    return "[circular]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) =>
      sanitizeForDiagnostics(item, seen, depth + 1),
    );
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    sanitized[key] = isSensitiveKey(key)
      ? "[redacted]"
      : sanitizeForDiagnostics(item, seen, depth + 1);
  }
  return sanitized;
}

function isSensitiveKey(key: string): boolean {
  return /authorization|cookie|mnemonic|password|private.?key|secret|seed|session|signature|token/i.test(
    key,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function defaultProviderFactory(
  opts: UniversalProviderOpts,
): Promise<WalletConnectProviderLike> {
  const { UniversalProvider } = await import("@walletconnect/universal-provider");

  return UniversalProvider.init(opts);
}
