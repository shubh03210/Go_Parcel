import { Module } from '@nestjs/common';

/**
 * Root module of the HTTP process. Kernel providers (src/platform, architecture §6.4) and the nine
 * domain modules (src/modules, §6.1) are added by their own tasks. This process never imports pg-boss
 * (architecture §7.5, TRD §3.3); a lint rule enforces that from P1-02.
 */
@Module({})
export class AppModule {}
