import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Where to reach one browser when the website is closed there. */
@Schema({ collection: 'subscriptions', versionKey: false })
export class Subscription {
  /** The sign-in it belongs to, so it ends with it. */
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  username: string;

  /** An address at the maker of the browser. */
  @Prop({ required: true })
  endpoint: string;

  /** With these two, only that browser can read what is sent. */
  @Prop({ required: true })
  p256dh: string;

  @Prop({ required: true })
  auth: string;

  @Prop({ type: Date, required: true, expires: 0 })
  expiresAt: Date;
}
export const SubscriptionSchema = SchemaFactory.createForClass(Subscription);
SubscriptionSchema.index({ username: 1 });
SubscriptionSchema.index({ endpoint: 1 });

/** Proves to the makers of browsers that a notification comes from this server. */
@Schema({ collection: 'settings', versionKey: false })
export class PushKeys {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  publicKey: string;

  @Prop({ required: true })
  privateKey: string;
}
export const PushKeysSchema = SchemaFactory.createForClass(PushKeys);
