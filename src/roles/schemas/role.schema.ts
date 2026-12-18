import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { PERMISSIONS, type Permission } from '../../common/permissions.js';

@Schema({ timestamps: true })
export class Role {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
    index: true,
  })
  tenantId: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  name: string;

  @Prop({ type: [String], enum: PERMISSIONS, default: [] })
  permissions: Permission[];
}

export type RoleDocument = HydratedDocument<Role>;
export const RoleSchema = SchemaFactory.createForClass(Role);

// Role names are unique within a tenant, not across tenants.
RoleSchema.index({ tenantId: 1, name: 1 }, { unique: true });
