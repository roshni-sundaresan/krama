import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/** AES-256-GCM for tokens Krama must be able to use later (git access tokens, MCP tokens). Never returned to a browser. */
export class SecretBox {
  private readonly key: Buffer;
  constructor(secret: string, purpose: string) {
    this.key = createHash("sha256").update(`krama-${purpose}:${secret}`).digest();
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
  }

  decrypt(stored: string | null | undefined): string | null {
    if (!stored) return null;
    try {
      const [v, iv, tag, enc] = stored.split(".");
      if (v !== "v1" || !iv || !tag || !enc) return null;
      const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString("utf8");
    } catch {
      return null; // the secret changed: the architect re-enters the token
    }
  }
}
