import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter } from 'mongoose';
import type { ListAuditQueryDto } from './dto/audit.dto.js';
import {
  AuditLog,
  type AuditAction,
  type AuditTargetType,
} from './schemas/audit-log.schema.js';

type Id = string | Types.ObjectId;

export interface AuditEntry {
  tenantId: Id;
  /** null for actions the system takes on its own. */
  actorId: Id | null;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: Id;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @InjectModel(AuditLog.name) private readonly logs: Model<AuditLog>,
  ) {}

  /**
   * Records an action that has already happened. Call it after the change is
   * written, and only when something actually changed.
   *
   * A standalone MongoDB has no transactions to bind this write to the
   * change, so a failure here is logged, not thrown: the change stands, and
   * reporting a successful request as failed would be worse than the gap.
   */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.logs.create({ ...entry, metadata: entry.metadata ?? {} });
    } catch (error) {
      this.logger.error(
        `Audit record not written: ${entry.action} ${entry.targetType} ${String(entry.targetId)}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** A tenant's audit trail, newest first. */
  async list(tenantId: string, query: ListAuditQueryDto) {
    const { page, limit, action, targetType, targetId, actorId, from, to } =
      query;
    const filter: QueryFilter<AuditLog> = { tenantId };
    if (action) filter.action = action;
    if (targetType) filter.targetType = targetType;
    if (targetId) filter.targetId = targetId;
    if (actorId) filter.actorId = actorId;
    if (from || to) {
      filter.createdAt = {
        ...(from && { $gte: from }),
        ...(to && { $lte: to }),
      };
    }

    const [items, total] = await Promise.all([
      this.logs
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate({ path: 'actorId', select: 'name email' })
        .lean(),
      this.logs.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
}
