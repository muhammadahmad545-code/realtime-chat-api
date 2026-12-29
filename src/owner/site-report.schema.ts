import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

const KEPT_FOR_SECONDS = 90 * 24 * 60 * 60;

/** A person or a group that someone showed to the owner of the website. */
@Schema({ collection: 'site_reports', versionKey: false })
export class SiteReport {
  @Prop({ type: String, required: true })
  kind: 'person' | 'group';

  /** The username, or the address of the group. */
  @Prop({ required: true })
  about: string;

  @Prop({ required: true })
  from: string;

  @Prop({ default: '' })
  reason: string;

  @Prop({
    type: Date,
    default: () => new Date(),
    expires: KEPT_FOR_SECONDS,
  })
  createdAt: Date;
}

export const SiteReportSchema = SchemaFactory.createForClass(SiteReport);
SiteReportSchema.index({ about: 1, kind: 1, from: 1 }, { unique: true });
