import type { Request } from 'express';

/** Claims signed into every access token. */
export interface JwtPayload {
  sub: string;
  tenantId: string | null;
  isSuperAdmin: boolean;
}

/** What the guards attach to the request as they run. */
export interface AppRequest extends Request {
  /** Set by JwtAuthGuard from the verified token. */
  user?: JwtPayload;
  /** Set by TenantContextGuard: the tenant this request acts on. */
  tenantId?: string;
}

export const TENANT_HEADER = 'x-tenant-id';
