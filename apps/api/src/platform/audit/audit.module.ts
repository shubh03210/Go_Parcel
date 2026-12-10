import { Global, Module } from '@nestjs/common';
import { AuditPartitions } from './audit-partitions.js';
import { Audit } from './audit.js';

@Global()
@Module({ providers: [Audit, AuditPartitions], exports: [Audit, AuditPartitions] })
export class AuditModule {}
