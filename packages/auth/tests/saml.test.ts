import { readFileSync } from "node:fs";
import { createPrivateKey, verify, X509Certificate } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { resolve } from "node:path";
import { DOMParser, type Element } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";
import { encrypt } from "xml-encryption";
import { describe, expect, it } from "vite-plus/test";
import {
  createSamlServiceProvider,
  SamlValidationError,
  type SamlStoredRequest,
  type SamlServiceProviderOptions,
} from "../src/saml";

const key = readFileSync(resolve(import.meta.dirname, "fixtures/idp-key.pem"), "utf8");
const certificate = readFileSync(resolve(import.meta.dirname, "fixtures/idp-cert.pem"), "utf8");
const now = Date.parse("2026-07-21T12:00:00.000Z");

class Store {
  requests = new Map<string, SamlStoredRequest>();
  consumed = new Set<string>();
  async save(request: SamlStoredRequest) {
    this.requests.set(request.id, request);
  }
  async get(id: string) {
    return this.requests.get(id) ?? null;
  }
  async consume(id: string) {
    if (!this.requests.has(id) || this.consumed.has(id)) return false;
    this.consumed.add(id);
    return true;
  }
}

function signedAssertion(
  requestId: string,
  overrides: { audience?: string; recipient?: string; issuer?: string } = {},
): string {
  const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_assertion" Version="2.0" IssueInstant="2026-07-21T12:00:00.000Z"><saml:Issuer>${overrides.issuer ?? "https://idp.example"}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">user@example.com</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${requestId}" Recipient="${overrides.recipient ?? "https://sp.example/acs"}" NotOnOrAfter="2026-07-21T12:05:00.000Z"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="2026-07-21T11:59:00.000Z" NotOnOrAfter="2026-07-21T12:05:00.000Z"><saml:AudienceRestriction><saml:Audience>${overrides.audience ?? "https://sp.example/metadata"}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement SessionIndex="session-1" AuthnInstant="2026-07-21T12:00:00.000Z"/><saml:AttributeStatement><saml:Attribute Name="groups"><saml:AttributeValue>admin</saml:AttributeValue><saml:AttributeValue>billing</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`;
  const signer = new SignedXml({ privateKey: key, publicCert: certificate });
  signer.signatureAlgorithm = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
  signer.canonicalizationAlgorithm = "http://www.w3.org/2001/10/xml-exc-c14n#";
  signer.addReference({
    xpath: "/*[local-name()='Assertion']",
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  signer.computeSignature(assertion, {
    location: {
      reference: "/*[local-name()='Assertion']/*[local-name()='Issuer']",
      action: "after",
    },
  });
  return signer.getSignedXml();
}

function response(assertion: string, _requestId: string): string {
  return Buffer.from(
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_response" Version="2.0" IssueInstant="2026-07-21T12:00:00.000Z" Destination="https://untrusted.example/ignored" InResponseTo="_untrusted"><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${assertion}</samlp:Response>`,
  ).toString("base64");
}

function signedResponse(assertion: string, requestId: string): string {
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_response" Version="2.0" IssueInstant="2026-07-21T12:00:00.000Z" Destination="https://sp.example/acs" InResponseTo="${requestId}"><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${assertion}</samlp:Response>`;
  const signer = new SignedXml({ privateKey: key, publicCert: certificate });
  signer.signatureAlgorithm = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
  signer.canonicalizationAlgorithm = "http://www.w3.org/2001/10/xml-exc-c14n#";
  signer.addReference({
    xpath: "/*[local-name()='Response']",
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  signer.computeSignature(xml, {
    location: {
      reference: "/*[local-name()='Response']/*[local-name()='Status']",
      action: "before",
    },
  });
  return Buffer.from(signer.getSignedXml()).toString("base64");
}

function setup(store = new Store(), options: Partial<SamlServiceProviderOptions> = {}) {
  return {
    store,
    service: createSamlServiceProvider({
      entityId: "https://sp.example/metadata",
      acsUrl: "https://sp.example/acs",
      idp: {
        entityId: "https://idp.example",
        ssoUrl: "https://idp.example/sso",
        certificates: [certificate],
      },
      requestStore: store,
      clock: () => now,
      ...options,
    }),
  };
}

async function encryptedAssertion(assertion: string): Promise<string> {
  const data = await new Promise<string>((resolvePromise, reject) =>
    encrypt(
      assertion,
      {
        rsa_pub: certificate,
        pem: certificate,
        encryptionAlgorithm: "http://www.w3.org/2009/xmlenc11#aes256-gcm",
        keyEncryptionAlgorithm: "http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p",
        keyEncryptionDigest: "sha256",
        disallowEncryptionWithInsecureAlgorithm: true,
      },
      (error, result) => (error || !result ? reject(error) : resolvePromise(result)),
    ),
  );
  return `<saml:EncryptedAssertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${data}</saml:EncryptedAssertion>`;
}

const protocolNs = "urn:oasis:names:tc:SAML:2.0:protocol";
const assertionNs = "urn:oasis:names:tc:SAML:2.0:assertion";
const metadataNs = "urn:oasis:names:tc:SAML:2.0:metadata";
const dsNs = "http://www.w3.org/2000/09/xmldsig#";

// Rejects anything the parser reports, including repeated attributes and unbound prefixes.
function parseStrict(xml: string): Element {
  const document = new DOMParser({
    onError: (level, message) => {
      throw new Error(`${level}: ${message}`);
    },
  }).parseFromString(xml, "application/xml");
  return document.documentElement!;
}

function declaredNamespaces(root: Element): string[] {
  return [root, ...Array.from(root.getElementsByTagName("*"))].flatMap((element) =>
    Array.from(element.attributes)
      .filter((attribute) => attribute.namespaceURI === "http://www.w3.org/2000/xmlns/")
      .map((attribute) => attribute.value),
  );
}

function childElements(parent: Element): Element[] {
  return Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1);
}

const names = (elements: Element[]) =>
  elements.map((element) => [element.namespaceURI, element.localName]);

describe("SAML service provider", () => {
  it.each([
    { clock: () => now, requestTtlSeconds: 1e-100 },
    { clock: () => 8.64e15, requestTtlSeconds: 600 },
  ])("rejects an unrepresentable request lifetime before persisting state", async (options) => {
    const { service, store } = setup(new Store(), options);
    await expect(service.createAuthnRequest()).rejects.toThrow(TypeError);
    expect(store.requests.size).toBe(0);
  });
  it.each([NaN, Infinity, -Infinity])(
    "rejects invalid clock %s before consuming the signed response",
    async (invalid) => {
      let current = now;
      const { service, store } = setup(new Store(), { clock: () => current });
      const { requestId } = await service.createAuthnRequest();
      const samlResponse = response(signedAssertion(requestId), requestId);
      current = invalid;
      await expect(service.validateResponse({ samlResponse })).rejects.toThrow(TypeError);
      expect(store.consumed.size).toBe(0);
      current = now;
      await expect(service.validateResponse({ samlResponse })).resolves.toHaveProperty(
        "id",
        "user@example.com",
      );
    },
  );

  it.each([
    ["NaN clock skew", { clockSkewSeconds: NaN }],
    ["infinite clock skew", { clockSkewSeconds: Infinity }],
    ["negative clock skew", { clockSkewSeconds: -1 }],
    ["NaN assertion age", { maxAssertionAgeSeconds: NaN }],
    ["negative assertion age", { maxAssertionAgeSeconds: -1 }],
    ["infinite request TTL", { requestTtlSeconds: Infinity }],
    ["zero request TTL", { requestTtlSeconds: 0 }],
  ] as const)("rejects invalid time policy: %s", (_label, options) => {
    expect(() => setup(new Store(), options)).toThrow(TypeError);
  });

  it.each(["\r\n", "\n"])("accepts a response line-wrapped with %j", async (newline) => {
    const { service } = setup();
    const { requestId } = await service.createAuthnRequest();
    const encoded = response(signedAssertion(requestId), requestId);
    const samlResponse = encoded.match(/.{1,76}/g)!.join(newline) + newline;
    await expect(service.validateResponse({ samlResponse })).resolves.toHaveProperty(
      "id",
      "user@example.com",
    );
  });

  it.each([" ", "\t", "\r", "%0A"])("rejects %j inside base64", async (separator) => {
    const { service, store } = setup();
    const { requestId } = await service.createAuthnRequest();
    const encoded = response(signedAssertion(requestId), requestId);
    const samlResponse = `${encoded.slice(0, 76)}${separator}${encoded.slice(76)}`;
    await expect(service.validateResponse({ samlResponse })).rejects.toThrow("Malformed base64");
    expect(store.consumed.size).toBe(0);
  });

  it("expires signed assertions at NotOnOrAfter plus clock skew without consuming a request", async () => {
    let current = now;
    const { service, store } = setup(new Store(), { clock: () => current });
    const { requestId } = await service.createAuthnRequest();
    const samlResponse = response(signedAssertion(requestId), requestId);
    current += 360_000;
    await expect(service.validateResponse({ samlResponse })).rejects.toMatchObject({
      code: "invalid-claim",
    });
    expect(store.consumed.size).toBe(0);
  });
  it("should give signed-assertion metadata when metadata is requested", () => {
    const { service } = setup();
    expect(service.metadata()).toContain('WantAssertionsSigned="true"');
  });

  it.each([false, true])(
    "should give a well-formed AuthnRequest when request signing is %s",
    async (signed) => {
      const privateKey = createPrivateKey(key).export({ format: "jwk" });
      const entityId = `https://sp.example/metadata?a=1&b=<"2">`;
      const ssoUrl = "https://idp.example/sso?tenant=a&app=b";
      const { service } = setup(new Store(), {
        entityId,
        idp: { entityId: "https://idp.example", ssoUrl, certificates: [certificate] },
        ...(signed ? { signRequests: { privateKey, certificate } } : {}),
      });
      const created = await service.createAuthnRequest();
      const root = parseStrict(
        inflateRawSync(
          Buffer.from(new URL(created.url).searchParams.get("SAMLRequest")!, "base64"),
        ).toString(),
      );
      expect(names([root])).toEqual([[protocolNs, "AuthnRequest"]]);
      const namespaces = declaredNamespaces(root);
      expect(namespaces.sort()).toEqual([assertionNs, protocolNs]);
      expect(root.getAttribute("ID")).toBe(created.requestId);
      expect(root.getAttribute("Version")).toBe("2.0");
      expect(root.getAttribute("IssueInstant")).toBe("2026-07-21T12:00:00.000Z");
      expect(root.getAttribute("Destination")).toBe(ssoUrl);
      expect(root.getAttribute("AssertionConsumerServiceURL")).toBe("https://sp.example/acs");
      expect(root.getAttribute("ProtocolBinding")).toBe(
        "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST",
      );
      expect(names(childElements(root))).toEqual([[assertionNs, "Issuer"]]);
      expect(childElements(root)[0].textContent).toBe(entityId);
    },
  );

  it.each([
    ["no keys", false, false],
    ["a signing key", true, false],
    ["an encryption key", false, true],
    ["signing and encryption keys", true, true],
  ])("should give well-formed metadata with %s", (_label, signing, encryption) => {
    const privateKey = createPrivateKey(key).export({ format: "jwk" });
    const entityId = `https://sp.example/metadata?a=1&b=<"2">`;
    const { service } = setup(new Store(), {
      entityId,
      ...(signing ? { signRequests: { privateKey, certificate } } : {}),
      ...(encryption ? { decryptAssertions: { privateKey, certificate } } : {}),
    });
    const root = parseStrict(service.metadata());
    expect(names([root])).toEqual([[metadataNs, "EntityDescriptor"]]);
    expect(root.getAttribute("entityID")).toBe(entityId);
    const namespaces = declaredNamespaces(root);
    expect(namespaces.sort()).toEqual([dsNs, metadataNs].sort());

    expect(names(childElements(root))).toEqual([[metadataNs, "SPSSODescriptor"]]);
    const [descriptor] = childElements(root);
    expect(descriptor.getAttribute("protocolSupportEnumeration")).toBe(protocolNs);
    expect(descriptor.getAttribute("AuthnRequestsSigned")).toBe(String(signing));
    expect(descriptor.getAttribute("WantAssertionsSigned")).toBe("true");

    // The metadata schema requires every KeyDescriptor before the endpoints.
    const uses = [...(signing ? ["signing"] : []), ...(encryption ? ["encryption"] : [])];
    const parts = childElements(descriptor);
    expect(names(parts)).toEqual([
      ...uses.map(() => [metadataNs, "KeyDescriptor"]),
      [metadataNs, "AssertionConsumerService"],
    ]);
    expect(parts.slice(0, -1).map((part) => part.getAttribute("use"))).toEqual(uses);
    for (const descriptorKey of parts.slice(0, -1)) {
      const [info] = childElements(descriptorKey);
      const [data] = childElements(info);
      const [encoded] = childElements(data);
      expect(names([info, data, encoded])).toEqual([
        [dsNs, "KeyInfo"],
        [dsNs, "X509Data"],
        [dsNs, "X509Certificate"],
      ]);
      expect(Buffer.from(encoded.textContent!, "base64")).toEqual(
        new X509Certificate(certificate).raw,
      );
    }
    const acs = parts.at(-1)!;
    expect(acs.getAttribute("Binding")).toBe("urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST");
    expect(acs.getAttribute("Location")).toBe("https://sp.example/acs");
    expect(acs.getAttribute("index")).toBe("0");
    expect(acs.getAttribute("isDefault")).toBe("true");
  });

  it("should give a persisted RelayState when an AuthnRequest is created", async () => {
    const { service, store } = setup();
    const created = await service.createAuthnRequest({ relayState: "return / here" });
    expect(store.requests.get(created.requestId)?.relayState).toBe("return / here");
  });

  it("should give a matching request ID when a Redirect-binding request is decoded", async () => {
    const { service } = setup();
    const created = await service.createAuthnRequest({ relayState: "return / here" });
    const url = new URL(created.url);
    const xml = inflateRawSync(
      Buffer.from(url.searchParams.get("SAMLRequest")!, "base64"),
    ).toString();
    expect(xml).toContain(`ID="${created.requestId}"`);
  });

  it("should give a valid RSA-SHA256 signature when request signing is configured", async () => {
    const store = new Store();
    const privateKey = createPrivateKey(key).export({ format: "jwk" });
    const service = createSamlServiceProvider({
      entityId: "https://sp.example/metadata",
      acsUrl: "https://sp.example/acs",
      idp: {
        entityId: "https://idp.example",
        ssoUrl: "https://idp.example/sso",
        certificates: [certificate],
      },
      requestStore: store,
      clock: () => now,
      signRequests: { privateKey, certificate },
    });
    const { url } = await service.createAuthnRequest({ relayState: "state" });
    const query = new URL(url).search.slice(1);
    const marker = "&Signature=";
    const canonical = query.slice(0, query.indexOf(marker));
    const signature = decodeURIComponent(query.slice(query.indexOf(marker) + marker.length));
    expect(
      verify("RSA-SHA256", Buffer.from(canonical), certificate, Buffer.from(signature, "base64")),
    ).toBe(true);
  });

  it("should give structured claims when a signed assertion is valid", async () => {
    const { service } = setup();
    const { requestId } = await service.createAuthnRequest({ relayState: "state" });
    await expect(
      service.validateResponse({
        samlResponse: response(signedAssertion(requestId), requestId),
        relayState: "state",
      }),
    ).resolves.toMatchObject({
      id: "user@example.com",
      saml: {
        issuer: "https://idp.example",
        sessionIndex: "session-1",
        attributes: { groups: ["admin", "billing"] },
      },
    });
  });

  it("should give a replay error when a response is validated twice", async () => {
    const { service } = setup();
    const { requestId } = await service.createAuthnRequest({ relayState: "state" });
    const encoded = response(signedAssertion(requestId), requestId);
    await service.validateResponse({ samlResponse: encoded, relayState: "state" });
    await expect(
      service.validateResponse({ samlResponse: encoded, relayState: "state" }),
    ).rejects.toMatchObject({ code: "replayed-response" });
  });

  it("should give one success when responses consume a request concurrently", async () => {
    const { service } = setup();
    const { requestId } = await service.createAuthnRequest();
    const encoded = response(signedAssertion(requestId), requestId);
    const settled = await Promise.allSettled([
      service.validateResponse({ samlResponse: encoded }),
      service.validateResponse({ samlResponse: encoded }),
    ]);
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });

  it("should give a principal when an RSA-OAEP and AES-GCM assertion is valid", async () => {
    const store = new Store();
    const privateKey = createPrivateKey(key).export({ format: "jwk" });
    const service = createSamlServiceProvider({
      entityId: "https://sp.example/metadata",
      acsUrl: "https://sp.example/acs",
      idp: {
        entityId: "https://idp.example",
        ssoUrl: "https://idp.example/sso",
        certificates: [certificate],
      },
      requestStore: store,
      clock: () => now,
      decryptAssertions: { privateKey, certificate },
    });
    const { requestId } = await service.createAuthnRequest();
    const encrypted = await encryptedAssertion(signedAssertion(requestId));
    await expect(
      service.validateResponse({ samlResponse: response(encrypted, requestId) }),
    ).resolves.toMatchObject({ id: "user@example.com" });
  });

  it("should give a principal when a required outer response signature is valid", async () => {
    const store = new Store();
    const service = createSamlServiceProvider({
      entityId: "https://sp.example/metadata",
      acsUrl: "https://sp.example/acs",
      idp: {
        entityId: "https://idp.example",
        ssoUrl: "https://idp.example/sso",
        certificates: [certificate],
      },
      requestStore: store,
      clock: () => now,
      requireSignedResponse: true,
    });
    const { requestId } = await service.createAuthnRequest();
    await expect(
      service.validateResponse({
        samlResponse: signedResponse(signedAssertion(requestId), requestId),
      }),
    ).resolves.toMatchObject({ id: "user@example.com" });
  });

  it.each([
    ["issuer", { issuer: "https://evil.example" }],
    ["audience", { audience: "https://evil.example" }],
    ["recipient", { recipient: "https://evil.example" }],
  ])(
    "should give an invalid-claim error when the verified %s is invalid",
    async (_label, overrides) => {
      const { service } = setup();
      const { requestId } = await service.createAuthnRequest();
      await expect(
        service.validateResponse({
          samlResponse: response(signedAssertion(requestId, overrides), requestId),
        }),
      ).rejects.toMatchObject({ code: "invalid-claim" });
    },
  );

  it("should give a malformed-response error when multiple assertions are present", async () => {
    const { service } = setup();
    const { requestId } = await service.createAuthnRequest();
    const signed = signedAssertion(requestId);
    const wrapped = response(`${signed}${signed.replaceAll("_assertion", "_other")}`, requestId);
    await expect(service.validateResponse({ samlResponse: wrapped })).rejects.toMatchObject({
      code: "malformed-response",
    });
  });

  it("should give a validation error when base64 is malformed", async () => {
    const { service } = setup();
    await expect(service.validateResponse({ samlResponse: "%%%" })).rejects.toBeInstanceOf(
      SamlValidationError,
    );
    await expect(
      service.validateResponse({ samlResponse: `${"=".repeat(50_000)}A` }),
    ).rejects.toBeInstanceOf(SamlValidationError);
  });

  it("should give an invalid-signature error when an assertion is unsigned", async () => {
    const { service } = setup();
    const { requestId } = await service.createAuthnRequest();
    const signed = signedAssertion(requestId);
    await expect(
      service.validateResponse({
        samlResponse: response(signed.replace(/<Signature[\s\S]*<\/Signature>/u, ""), requestId),
      }),
    ).rejects.toMatchObject({ code: "invalid-signature" });
  });
});
