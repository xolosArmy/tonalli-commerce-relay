"use client";

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";

import {
  createTonalliWalletConnector,
  describeWalletConnectError,
  previewPairingUri,
  WalletConnectSigningError,
  type WalletConnectRpcDebug,
  type WalletConnectRpcError,
} from "./walletconnect-tonalli-connector";
import type { TonalliWalletStatus } from "./wallet-adapter";

interface TonalliAuthChallenge {
  domain: string;
  address: string;
  alias?: string;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
  purpose: "authentication";
  network: "eCash";
  version: "TonalliAuth-v1";
}

interface ChallengeResponse {
  challenge: TonalliAuthChallenge;
  message: string;
}

interface VerifyResponse {
  valid: boolean;
  authenticated?: boolean;
  address?: string;
  alias?: string;
  reason?: string;
}

type Step = "challenge" | "connect" | "sign" | "verify";
type AuthStatus = TonalliWalletStatus | "verifying" | "verified";

const defaultAddress = "ecash:qzdq0q65fwnt94rlcph5kllj0xcry6e0v58zrgp7a3";
const initialRpcDebug: WalletConnectRpcDebug = {
  lastRpcMethod: null,
  lastRpcParamsSummary: null,
  lastRpcError: null,
};

export function TonalliWalletConnectAuth() {
  const [rpcDebug, setRpcDebug] =
    useState<WalletConnectRpcDebug>(initialRpcDebug);
  const [pairingUri, setPairingUri] = useState<string | null>(null);
  const [pairingQrDataUrl, setPairingQrDataUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<AuthStatus>("disconnected");
  const [walletStatus, setWalletStatus] =
    useState<TonalliWalletStatus>("disconnected");
  const connector = useMemo(
    () =>
      createTonalliWalletConnector({
        onDebugUpdate: setRpcDebug,
        onPairingUri: setPairingUri,
        onStatusChange: (nextStatus) => {
          setStatus(nextStatus);
          setWalletStatus(nextStatus);
        },
      }),
    [],
  );
  const [address, setAddress] = useState(defaultAddress);
  const [alias, setAlias] = useState("");
  const [challengeResponse, setChallengeResponse] =
    useState<ChallengeResponse | null>(null);
  const [signature, setSignature] = useState("");
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);
  const [error, setError] = useState("");
  const [signingError, setSigningError] =
    useState<WalletConnectRpcError | null>(null);
  const [loadingStep, setLoadingStep] = useState<Step | null>(null);

  const message = challengeResponse?.message ?? "";

  useEffect(() => {
    let cancelled = false;

    if (pairingUri === null) {
      setPairingQrDataUrl(null);
      return () => {
        cancelled = true;
      };
    }

    void QRCode.toDataURL(pairingUri, { margin: 2, width: 280 })
      .then((dataUrl) => {
        if (!cancelled) {
          setPairingQrDataUrl(dataUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPairingQrDataUrl(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pairingUri]);

  async function connectWallet() {
    setError("");
    setPairingUri(null);
    setPairingQrDataUrl(null);
    setLoadingStep("connect");
    setStatus("connecting");
    setWalletStatus("connecting");

    try {
      await connector.connect();
      setStatus("connected");
      setWalletStatus("connected");
    } catch (caught) {
      setStatus("error");
      setWalletStatus("error");
      setError(errorMessage(caught));
    } finally {
      setLoadingStep(null);
    }
  }

  async function copyPairingUri() {
    if (pairingUri === null) {
      return;
    }

    try {
      await navigator.clipboard.writeText(pairingUri);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function createChallenge() {
    setError("");
    setSignature("");
    setVerifyResult(null);
    setChallengeResponse(null);
    setLoadingStep("challenge");

    try {
      const response = await fetch("/api/auth/challenge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address,
          alias: alias.trim().length === 0 ? undefined : alias,
        }),
      });
      const body = (await response.json()) as unknown;

      if (!response.ok || !isChallengeResponse(body)) {
        throw new Error(readError(body, "Failed to create challenge"));
      }

      setChallengeResponse(body);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoadingStep(null);
    }
  }

  async function signChallenge() {
    setError("");
    setSigningError(null);
    setSignature("");
    setVerifyResult(null);

    if (challengeResponse === null) {
      setError("Create a challenge before signing");
      return;
    }

    setLoadingStep("sign");
    setStatus("signing");
    setWalletStatus("signing");

    try {
      const nextSignature = await connector.signMessage({
        address,
        message: challengeResponse.message,
      });
      setSignature(nextSignature);
      setStatus("connected");
      setWalletStatus("connected");
    } catch (caught) {
      setStatus("error");
      setWalletStatus("error");
      const details =
        caught instanceof WalletConnectSigningError
          ? {
              message: caught.message,
              ...(caught.code === undefined ? {} : { code: caught.code }),
              ...(caught.data === undefined ? {} : { data: caught.data }),
              serialized: caught.serialized,
            }
          : describeWalletConnectError(caught);
      setSigningError(details);
      setError(details.message);
    } finally {
      setLoadingStep(null);
    }
  }

  async function verifySignature() {
    setError("");
    setVerifyResult(null);

    if (challengeResponse === null) {
      setError("Create a challenge before verifying");
      return;
    }

    if (signature.trim().length === 0) {
      setError("Sign the challenge before verifying");
      return;
    }

    setLoadingStep("verify");
    setStatus("verifying");

    try {
      const response = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nonce: challengeResponse.challenge.nonce,
          signature,
        }),
      });
      const body = (await response.json()) as unknown;

      if (!isVerifyResponse(body)) {
        throw new Error(readError(body, "Unexpected verify response"));
      }

      setVerifyResult(body);

      if (!response.ok) {
        setStatus("error");
        setError(body.reason ?? "Signature verification failed");
      } else if (body.authenticated === true || body.valid) {
        setStatus("verified");
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoadingStep(null);
    }
  }

  return (
    <section style={styles.shell}>
      <div style={styles.controls}>
        <label style={styles.label}>
          Address
          <input
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            style={styles.input}
          />
        </label>
        <label style={styles.label}>
          Alias
          <input
            value={alias}
            onChange={(event) => setAlias(event.target.value)}
            placeholder="optional"
            style={styles.input}
          />
        </label>
        <p style={styles.status}>Status: {status}</p>
        <div style={styles.actions}>
          <button
            type="button"
            onClick={connectWallet}
            disabled={loadingStep !== null || status === "connected" || status === "verified"}
            style={styles.button}
          >
            {loadingStep === "connect" ? "Connecting..." : "Connect wallet"}
          </button>
          <button
            type="button"
            onClick={createChallenge}
            disabled={loadingStep !== null}
            style={styles.button}
          >
            {loadingStep === "challenge" ? "Creating..." : "Create challenge"}
          </button>
          <button
            type="button"
            onClick={signChallenge}
            disabled={loadingStep !== null || challengeResponse === null}
            style={styles.button}
          >
            {loadingStep === "sign" ? "Signing..." : "Sign message"}
          </button>
          <button
            type="button"
            onClick={verifySignature}
            disabled={
              loadingStep !== null ||
              challengeResponse === null ||
              signature.length === 0
            }
            style={styles.button}
          >
            {loadingStep === "verify" ? "Verifying..." : "Verify"}
          </button>
        </div>
      </div>

      {error.length > 0 ? <p style={styles.error}>{error}</p> : null}

      {pairingUri === null ? null : (
        <section style={styles.pairingSection}>
          <h2 style={styles.outputTitle}>WalletConnect pairing</h2>
          {pairingQrDataUrl === null ? null : (
            <img
              src={pairingQrDataUrl}
              alt="WalletConnect QR"
              width={280}
              height={280}
              style={styles.qrImage}
            />
          )}
          <textarea
            readOnly
            value={pairingUri}
            aria-label="WalletConnect pairing URI"
            rows={4}
            style={styles.pairingUri}
          />
          <button type="button" onClick={copyPairingUri} style={styles.button}>
            Copy URI
          </button>
        </section>
      )}

      {signingError === null ? null : (
        <section style={styles.errorDetails}>
          <h2 style={styles.outputTitle}>Signing error details</h2>
          <dl style={styles.definitionList}>
            <dt>message</dt>
            <dd>{signingError.message}</dd>
            <dt>code</dt>
            <dd>
              {signingError.code === undefined
                ? "Not provided"
                : String(signingError.code)}
            </dd>
            <dt>data</dt>
            <dd>
              <pre style={styles.inlinePre}>
                {signingError.data === undefined
                  ? "Not provided"
                  : JSON.stringify(signingError.data, null, 2)}
              </pre>
            </dd>
            <dt>serialized error</dt>
            <dd>
              <pre style={styles.inlinePre}>{signingError.serialized}</pre>
            </dd>
          </dl>
        </section>
      )}

      <OutputBlock
        title="WalletConnect debug"
        value={JSON.stringify(
          {
            connectorMode:
              process.env.NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR ?? "mock",
            projectIdPresent:
              (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.length ?? 0) > 0,
            pairingUriPresent: pairingUri !== null,
            pairingUriPreview: previewPairingUri(pairingUri),
            status: walletStatus,
            lastRpcMethod: rpcDebug.lastRpcMethod,
            lastRpcParamsSummary: rpcDebug.lastRpcParamsSummary,
            lastRpcError: rpcDebug.lastRpcError,
          },
          null,
          2,
        )}
      />

      <OutputBlock
        title="Challenge"
        value={
          challengeResponse === null
            ? "No challenge yet"
            : JSON.stringify(challengeResponse.challenge, null, 2)
        }
      />
      <OutputBlock title="Message" value={message || "No message yet"} />
      <OutputBlock title="Signature" value={signature || "No signature yet"} />
      <OutputBlock
        title="Verification"
        value={
          verifyResult === null
            ? "No verification yet"
            : JSON.stringify(verifyResult, null, 2)
        }
      />
    </section>
  );
}

function OutputBlock(props: { title: string; value: string }) {
  return (
    <section style={styles.outputSection}>
      <h2 style={styles.outputTitle}>{props.title}</h2>
      <pre style={styles.pre}>{props.value}</pre>
    </section>
  );
}

function isChallengeResponse(value: unknown): value is ChallengeResponse {
  if (!isRecord(value) || typeof value.message !== "string") {
    return false;
  }

  const challenge = value.challenge;

  return (
    isRecord(challenge) &&
    typeof challenge.domain === "string" &&
    typeof challenge.address === "string" &&
    (challenge.alias === undefined || typeof challenge.alias === "string") &&
    typeof challenge.nonce === "string" &&
    typeof challenge.issuedAt === "string" &&
    typeof challenge.expirationTime === "string" &&
    challenge.purpose === "authentication" &&
    challenge.network === "eCash" &&
    challenge.version === "TonalliAuth-v1"
  );
}

function isVerifyResponse(value: unknown): value is VerifyResponse {
  return (
    isRecord(value) &&
    typeof value.valid === "boolean" &&
    (value.authenticated === undefined || typeof value.authenticated === "boolean") &&
    (value.address === undefined || typeof value.address === "string") &&
    (value.alias === undefined || typeof value.alias === "string") &&
    (value.reason === undefined || typeof value.reason === "string")
  );
}

function readError(value: unknown, fallback: string): string {
  if (isRecord(value)) {
    if (typeof value.error === "string") {
      return value.error;
    }

    if (typeof value.reason === "string") {
      return value.reason;
    }
  }

  return fallback;
}

function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Unexpected auth error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const styles = {
  shell: {
    display: "grid",
    gap: "1rem",
  },
  controls: {
    display: "grid",
    gap: "0.75rem",
    maxWidth: "48rem",
  },
  label: {
    display: "grid",
    gap: "0.35rem",
    fontWeight: 600,
  },
  input: {
    border: "1px solid #b8c0cc",
    borderRadius: "6px",
    font: "inherit",
    padding: "0.65rem 0.75rem",
  },
  status: {
    fontWeight: 700,
    margin: 0,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "0.5rem",
  },
  button: {
    background: "#143d2c",
    border: "1px solid #143d2c",
    borderRadius: "6px",
    color: "#ffffff",
    cursor: "pointer",
    font: "inherit",
    fontWeight: 700,
    minHeight: "2.5rem",
    padding: "0.55rem 0.85rem",
  },
  error: {
    background: "#fff2f2",
    border: "1px solid #e49a9a",
    borderRadius: "6px",
    color: "#8a1f1f",
    margin: 0,
    padding: "0.75rem",
  },
  pairingSection: {
    alignItems: "start",
    border: "1px solid #b8c0cc",
    borderRadius: "6px",
    display: "grid",
    gap: "0.75rem",
    maxWidth: "48rem",
    padding: "0.85rem",
  },
  pairingUri: {
    boxSizing: "border-box",
    fontFamily: "monospace",
    overflowWrap: "anywhere",
    padding: "0.65rem",
    resize: "vertical",
    width: "100%",
  },
  qrImage: {
    background: "#ffffff",
    height: "auto",
    maxWidth: "100%",
  },
  errorDetails: {
    background: "#fff2f2",
    border: "1px solid #e49a9a",
    borderRadius: "6px",
    display: "grid",
    gap: "0.5rem",
    padding: "0.75rem",
  },
  definitionList: {
    display: "grid",
    gap: "0.35rem",
    margin: 0,
  },
  inlinePre: {
    margin: 0,
    overflowX: "auto",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  outputSection: {
    display: "grid",
    gap: "0.35rem",
  },
  outputTitle: {
    fontSize: "1rem",
    margin: 0,
  },
  pre: {
    background: "#101820",
    borderRadius: "6px",
    color: "#f6f8fa",
    margin: 0,
    overflowX: "auto",
    padding: "0.85rem",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
} satisfies Record<string, React.CSSProperties>;
