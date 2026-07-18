import type {
  ConnectParams,
  RequestArguments,
  UniversalProviderOpts,
} from "@walletconnect/universal-provider";

import {
  MockTonalliWalletConnector,
  type TonalliWalletConnector,
  type TonalliWalletConnectorEvents,
  type TonalliWalletStatus,
} from "./wallet-adapter";

const TONALLI_CHAIN_ID = "ecash:1";
const TONALLI_NAMESPACE = "ecash";
const SIGN_MESSAGE_METHOD = "ecash_signMessage";
const DEFAULT_PAIRING_URI_TIMEOUT_MS = 15_000;
const PAIRING_URI_TIMEOUT_MESSAGE =
  "WalletConnect pairing URI was not emitted. Check connector configuration.";

export interface WalletConnectProviderLike {
  session?: unknown;
  connect(opts: ConnectParams): Promise<unknown>;
  on(event: "display_uri", listener: (uri: string) => void): void;
  off(event: "display_uri", listener: (uri: string) => void): void;
  request<T = unknown>(
    args: RequestArguments,
    chain?: string,
  ): Promise<T>;
}

export type WalletConnectProviderFactory = (
  opts: UniversalProviderOpts,
) => Promise<WalletConnectProviderLike>;

export interface WalletConnectTonalliConnectorOptions
  extends TonalliWalletConnectorEvents {
  projectId?: string;
  relayUrl?: string;
  providerFactory?: WalletConnectProviderFactory;
  onDebugUpdate?: (debug: WalletConnectRpcDebug) => void;
  pairingUriTimeoutMs?: number;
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
  private pairingUri: string | null = null;
  private debug: WalletConnectRpcDebug = {
    lastRpcMethod: null,
    lastRpcParamsSummary: null,
    lastRpcError: null,
  };

  constructor(private readonly options: WalletConnectTonalliConnectorOptions) {}

  async connect(): Promise<void> {
    this.updateStatus("connecting");

    try {
      const provider = await this.getProvider();

      if (provider.session !== undefined) {
        this.updateStatus("connected");
        return;
      }

      this.pairingUri = null;
      let resolvePairingUri: (() => void) | undefined;
      const pairingUriPromise = new Promise<void>((resolve) => {
        resolvePairingUri = resolve;
      });
      const onDisplayUri = (uri: string): void => {
        this.pairingUri = uri;
        this.options.onPairingUri?.(uri);
        this.updateStatus("waiting_for_pairing");
        resolvePairingUri?.();
      };
      provider.on("display_uri", onDisplayUri);

      const timeoutMs =
        this.options.pairingUriTimeoutMs ?? DEFAULT_PAIRING_URI_TIMEOUT_MS;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(PAIRING_URI_TIMEOUT_MESSAGE));
        }, timeoutMs);
      });

      try {
        const connectPromise = provider.connect({
          namespaces: {
            [TONALLI_NAMESPACE]: {
              chains: [TONALLI_CHAIN_ID],
              methods: [SIGN_MESSAGE_METHOD],
              events: [],
            },
          },
        });
        const connectFailurePromise = connectPromise.then(
          () => new Promise<never>(() => undefined),
          (caught: unknown) => Promise.reject(caught),
        );

        await Promise.race([
          pairingUriPromise,
          timeoutPromise,
          connectFailurePromise,
        ]);
        await connectPromise;
        this.updateStatus("connected");
      } finally {
        if (timeout !== undefined) {
          clearTimeout(timeout);
        }
        provider.off("display_uri", onDisplayUri);
      }
    } catch (caught) {
      const details = describeWalletConnectError(caught);
      this.updateDebug({ ...this.debug, lastRpcError: details });
      this.updateStatus("error");
      throw caught;
    }
  }

  getPairingUri(): string | null {
    return this.pairingUri;
  }

  async signMessage(input: {
    address: string;
    message: string;
  }): Promise<string> {
    if (input.message.length === 0) {
      throw new Error("WalletConnect requires a non-empty message");
    }

    await this.connect();
    this.updateStatus("signing");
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
      this.updateStatus("error");
      throw new WalletConnectSigningError(details, { cause: caught });
    }

    const signature = parseWalletConnectSignature(result);

    if (signature === null) {
      const details = describeWalletConnectError(
        new Error("WalletConnect returned an invalid signature response"),
      );
      this.updateDebug({ ...this.debug, lastRpcError: details });
      this.updateStatus("error");
      throw new WalletConnectSigningError(details);
    }

    this.updateStatus("connected");
    return signature;
  }

  private updateStatus(status: TonalliWalletStatus): void {
    this.options.onStatusChange?.(status);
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

export function createTonalliWalletConnector(
  options?: TonalliWalletConnectorEvents & {
    onDebugUpdate?: (debug: WalletConnectRpcDebug) => void;
  },
): TonalliWalletConnector {
  if (process.env.NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR === "walletconnect") {
    return new WalletConnectTonalliConnector({
      projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
      relayUrl: process.env.NEXT_PUBLIC_TONALLI_WC_RELAY_URL,
      onDebugUpdate: options?.onDebugUpdate,
      onPairingUri: options?.onPairingUri,
      onStatusChange: options?.onStatusChange,
    });
  }

  return new MockTonalliWalletConnector();
}

export function previewPairingUri(
  uri: string | null,
  length = 40,
): string | null {
  return uri !== null && uri.length > length
    ? `${uri.slice(0, length)}...`
    : uri;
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

function parseWalletConnectSignature(result: unknown): string | null {
  if (typeof result === "string") {
    return result.length > 0 ? result : null;
  }

  if (isRecord(result) && typeof result.signature === "string") {
    return result.signature.length > 0 ? result.signature : null;
  }

  return null;
}

async function defaultProviderFactory(
  opts: UniversalProviderOpts,
): Promise<WalletConnectProviderLike> {
  const { UniversalProvider } = await import("@walletconnect/universal-provider");

  return UniversalProvider.init(opts);
}
