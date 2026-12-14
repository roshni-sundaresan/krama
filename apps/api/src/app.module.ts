import { Controller, Get, Global, Module } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { APP_CONFIG, loadConfig } from "./config.js";
import { Public } from "./common/auth-user.js";
import { PrismaModule, PrismaService } from "./prisma/prisma.service.js";
import { AuditModule } from "./audit/audit.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { StorageModule } from "./storage/storage.service.js";
import { TemporalModule } from "./temporal/temporal.service.js";
import { AccessModule } from "./access/access.module.js";
import { ProjectsModule } from "./projects/projects.module.js";
import { SourcesModule } from "./sources/sources.module.js";
import { BrdModule } from "./brd/brd.module.js";
import { PacksModule } from "./packs/packs.module.js";
import { DevModule } from "./dev/dev.module.js";
import { GuardrailsModule } from "./guardrails/guardrails.module.js";
import { FsdModule } from "./fsd/fsd.module.js";
import { MailModule } from "./mail/mail.service.js";
import { BrandModule } from "./brand/brand.module.js";
import { DesignModule } from "./design/design.module.js";
import { ApiSpecModule } from "./apispec/apispec.module.js";
import { ArchitectureModule } from "./architecture/architecture.module.js";
import { GitModule } from "./git/git.module.js";
import { TestCasesModule } from "./testcases/testcases.module.js";
import { TestingModule } from "./testing/testing.module.js";
import { AiRunModule } from "./ai-run/ai-run.module.js";
import { NotifyModule } from "./notify/notify.module.js";
import { MemoryModule } from "./memory/memory.module.js";
import { ChatModule } from "./chat/chat.module.js";
import { ApprovalsModule } from "./approvals/approvals.module.js";

@Global()
@Module({ providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }], exports: [APP_CONFIG] })
class ConfigModule {}

@ApiTags("health")
@Controller("health")
class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  async health() {
    let db = "ok";
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      db = "down";
    }
    return { status: "ok", db };
  }
}

@Module({
  imports: [ConfigModule, PrismaModule, AuditModule, MailModule, AuthModule, StorageModule, TemporalModule, AccessModule, ProjectsModule, SourcesModule, BrdModule, FsdModule,
    BrandModule,
    DesignModule,
    ApiSpecModule,
    ArchitectureModule,
    GitModule,
    TestCasesModule,
    TestingModule, AiRunModule, NotifyModule, MemoryModule, ChatModule, ApprovalsModule, GuardrailsModule, PacksModule, DevModule],
  controllers: [HealthController],
})
export class AppModule {}
