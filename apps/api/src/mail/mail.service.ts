import { Global, Inject, Injectable, Logger, Module } from "@nestjs/common";
import nodemailer from "nodemailer";
import { APP_CONFIG, type AppConfig } from "../config.js";

export interface MailMessage {
  to: string[];
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Simple branded HTML body from paragraphs (escaped) and an optional button. */
export function mailHtml(paragraphs: string[], button?: { label: string; url: string }, footer = "This is an automatic security notice from Krama, the Idealake AI Engineering Framework."): string {
  return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1a2a29;max-width:560px">
<div style="font-weight:700;font-size:18px;color:#0e7c7b;margin-bottom:12px">Krama</div>
${paragraphs.map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join("\n")}
${button ? `<p style="margin:16px 0"><a href="${esc(button.url)}" style="background:#0e7c7b;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none">${esc(button.label)}</a></p>` : ""}
<p style="margin:20px 0 0;font-size:12px;color:#5f6e6d">${esc(footer)}</p></div>`;
}

/**
 * Sends email through Microsoft Graph, SMTP, or (default) the log. Sending never throws: a failure is
 * logged and reported back so the action that triggered it still completes.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger("Mail");
  private token: { value: string; until: number } | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get driver() {
    return this.config.MAIL_DRIVER;
  }

  async send(m: MailMessage): Promise<{ ok: boolean; driver: string; error?: string }> {
    // Mock and sample accounts (.test, .local) are not real mailboxes.
    const to = [...new Set(m.to.map((x) => x.trim().toLowerCase()).filter((x) => x && !/\.(test|local)$/.test(x)))];
    if (!to.length) return { ok: true, driver: this.driver };
    try {
      if (this.driver === "graph") await this.viaGraph({ ...m, to });
      else if (this.driver === "smtp") await this.viaSmtp({ ...m, to });
      else this.log.log(`[log driver] to=${to.join(", ")} subject="${m.subject}"\n${m.text}`);
      return { ok: true, driver: this.driver };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.log.error(`Could not send "${m.subject}" to ${to.join(", ")}: ${error}`);
      return { ok: false, driver: this.driver, error };
    }
  }

  private async graphToken(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    const c = this.config;
    const clientId = c.ENTRA_CLIENT_ID ?? c.AUTH_MICROSOFT_ENTRA_ID_ID;
    const secret = c.MAIL_GRAPH_CLIENT_SECRET ?? c.AUTH_MICROSOFT_ENTRA_ID_SECRET;
    if (!c.ENTRA_TENANT_ID || !clientId || !secret) throw new Error("Graph mail needs ENTRA_TENANT_ID, ENTRA_CLIENT_ID and a client secret");
    const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(c.ENTRA_TENANT_ID)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
    });
    const body = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !body.access_token) throw new Error(`Token request failed: ${body.error_description?.split("\n")[0] ?? res.status}`);
    this.token = { value: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  private async viaGraph(m: MailMessage) {
    const from = this.config.MAIL_FROM;
    if (!from) throw new Error("Set MAIL_FROM to the mailbox Krama sends from");
    const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(from)}/sendMail`, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.graphToken()}`, "content-type": "application/json" },
      body: JSON.stringify({
        message: { subject: m.subject, body: { contentType: "HTML", content: m.html }, toRecipients: m.to.map((address) => ({ emailAddress: { address } })) },
        saveToSentItems: true,
      }),
    });
    if (res.status !== 202) {
      const b = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw new Error(`Graph sendMail ${res.status}: ${b.error?.code ?? ""} ${b.error?.message ?? ""}`.trim());
    }
  }

  private async viaSmtp(m: MailMessage) {
    const c = this.config;
    if (!c.SMTP_HOST || !c.MAIL_FROM) throw new Error("SMTP mail needs SMTP_HOST and MAIL_FROM");
    const t = nodemailer.createTransport({ host: c.SMTP_HOST, port: c.SMTP_PORT, secure: c.SMTP_SECURE, auth: c.SMTP_USER ? { user: c.SMTP_USER, pass: c.SMTP_PASS } : undefined });
    await t.sendMail({ from: c.MAIL_FROM, to: m.to, subject: m.subject, text: m.text, html: m.html });
  }
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
