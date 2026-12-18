import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { ModelsModule } from '../config/models.module.js';
import { PermissionsGuard } from './permissions.guard.js';
import { TenantContextGuard } from './tenant-context.guard.js';

/**
 * The global guard chain. Registered together, in this order, because each
 * guard reads what the one before it put on the request:
 * JwtAuthGuard (user) -> TenantContextGuard (tenantId) -> PermissionsGuard.
 */
@Module({
  imports: [ModelsModule],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: TenantContextGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AccessModule {}
