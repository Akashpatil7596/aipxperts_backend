import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ _id: false })
export class TenantSettings {
  // When false (the default), a reviewer cannot approve a version they submitted.
  @Prop({ type: Boolean, default: false })
  allowSelfApproval: boolean;
}
export const TenantSettingsSchema =
  SchemaFactory.createForClass(TenantSettings);

@Schema({ timestamps: true })
export class Tenant {
  @Prop({ type: String, required: true, trim: true })
  name: string;

  @Prop({
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  })
  slug: string;

  @Prop({ type: TenantSettingsSchema, default: () => ({}) })
  settings: TenantSettings;
}

export type TenantDocument = HydratedDocument<Tenant>;
export const TenantSchema = SchemaFactory.createForClass(Tenant);
