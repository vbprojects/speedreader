import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

function randomId() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

/** The PRF output is secret key material. Persist only the public credential ID. */
export async function passkeyKey(label: string, salt: Uint8Array<ArrayBuffer>, credentialId?: string) {
  if (!globalThis.PublicKeyCredential || !globalThis.isSecureContext) throw new Error("Saving credentials requires a secure browser with passkey support.");
  const extensions = { prf: { eval: { first: salt } } };
  let result: ArrayBuffer | ArrayBufferView<ArrayBufferLike> | undefined;
  if (!credentialId) {
    const created = await startRegistration({ optionsJSON: {
      rp: { name: "Speedreader" }, user: { id: randomId(), name: label, displayName: label },
      challenge: randomId(), pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none", extensions,
    } });
    credentialId = created.id;
    result = created.clientExtensionResults.prf?.results?.first;
    if (!result && !created.clientExtensionResults.prf?.enabled) throw new Error("Choose a passkey provider that supports the WebAuthn PRF extension.");
  }
  if (!result) {
    const assertion = await startAuthentication({ optionsJSON: { challenge: randomId(), userVerification: "required",
      allowCredentials: [{ type: "public-key", id: credentialId }], extensions } });
    if (assertion.id !== credentialId) throw new Error("Unexpected passkey.");
    result = assertion.clientExtensionResults.prf?.results?.first;
  }
  if (!result || result.byteLength !== 32) throw new Error("The selected passkey did not provide a vault key.");
  const raw = ArrayBuffer.isView(result) ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength) : new Uint8Array(result);
  const bytes = new Uint8Array(raw);
  try {
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    return { credentialId, key };
  } finally {
    bytes.fill(0);
    raw.fill(0);
  }
}
