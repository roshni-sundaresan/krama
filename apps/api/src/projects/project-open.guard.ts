import { ConflictException, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import { PrismaService } from "../prisma/prisma.service.js";

/** Routes that change a closed project's state on purpose. */
const ALWAYS_ALLOWED = [/\/projects\/:projectId\/(reopen|delete|close)$/, /\/runs\/:runId\/events$/];

/**
 * Global guard: a closed or cancelled project is read-only. Any change (POST, PUT, PATCH, DELETE) to it or to
 * anything inside it is refused until a Super Admin reopens it. Reads and downloads still work.
 */
@Injectable()
export class ProjectOpenGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return true;
    const route: string = (req.route as { path?: string } | undefined)?.path ?? "";
    if (ALWAYS_ALLOWED.some((r) => r.test(route))) return true;
    const projectId = await this.projectIdOf(route, req.params as Record<string, string>, req.body as Record<string, unknown> | undefined);
    if (!projectId) return true;
    const p = await this.prisma.project.findUnique({ where: { id: projectId }, select: { status: true, deletedAt: true } });
    if (p && (p.status !== "ACTIVE" || p.deletedAt))
      throw new ConflictException(`This project is ${p.deletedAt ? "deleted" : p.status.toLowerCase()} and read-only. A Super Admin can reopen it.`);
    return true;
  }

  private async projectIdOf(route: string, params: Record<string, string>, body?: Record<string, unknown>): Promise<string | null> {
    if (params.projectId) return params.projectId;
    const r = route.replace(/^\/api/, "");
    const id = params.id;
    const pick = async (q: Promise<{ projectId: string } | null>) => (await q)?.projectId ?? null;
    if (id && /^\/(fsd|design|api-spec|test-cases|brand-brief|documents)\//.test(r)) return pick(this.prisma.document.findUnique({ where: { id }, select: { projectId: true } }));
    if (params.roundId) return pick(this.prisma.testRound.findUnique({ where: { id: params.roundId }, select: { projectId: true } }));
    if (id && r.startsWith("/testing/vapt/")) return pick(this.prisma.vaptFinding.findUnique({ where: { id }, select: { projectId: true } }));
    if (id && r.startsWith("/testing/qc/")) return pick(this.prisma.qcSignoff.findUnique({ where: { id }, select: { projectId: true } }));
    if (id && r.startsWith("/requirements/")) return pick(this.prisma.requirement.findUnique({ where: { id }, select: { projectId: true } }));
    if (id && r.startsWith("/findings/")) return pick(this.prisma.lensFinding.findUnique({ where: { id }, select: { projectId: true } }));
    if (id && r.startsWith("/exceptions/")) return pick(this.prisma.guardrailException.findUnique({ where: { id }, select: { projectId: true } }));
    if (params.packId) return pick(this.prisma.guardrailPack.findUnique({ where: { id: params.packId }, select: { projectId: true } }));
    if (r === "/exceptions" && typeof body?.projectId === "string") return body.projectId;
    return null;
  }
}
