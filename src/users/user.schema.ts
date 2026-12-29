import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/** Makes "Ahmad" and "ahmad" the same name, so nobody can pose as someone else. */
export const IGNORE_CASE = { locale: 'en', strength: 2 } as const;

/** The same hours of every day, in minutes since midnight. */
@Schema({ _id: false })
export class QuietHours {
  @Prop({ required: true })
  from: number;

  @Prop({ required: true })
  to: number;

  /** Such as Asia/Karachi. The server may be in another part of the world. */
  @Prop({ required: true })
  zone: string;
}

@Schema({ collection: 'users', timestamps: true, versionKey: false })
export class User {
  /** Never changes: rooms and messages point to people by this name. */
  @Prop({ required: true })
  username: string;

  /** The bcrypt hash. Left out of every query unless asked for. */
  @Prop({ required: true, select: false })
  password: string;

  /** Hash of the code that can set a new password. */
  @Prop({ select: false })
  recovery?: string;

  /** Shown instead of the username when set. */
  @Prop()
  name?: string;

  /** A few words such as "In a meeting". */
  @Prop()
  status?: string;

  @Prop()
  bio?: string;

  /** Id of the profile picture. */
  @Prop()
  avatar?: string;

  /** No notifications on any device until then. */
  @Prop({ type: Date })
  pausedUntil?: Date;

  /** No notifications at these hours, every day. */
  @Prop({ type: SchemaFactory.createForClass(QuietHours) })
  quietHours?: QuietHours;

  /** When the last page of theirs was closed. */
  @Prop({ type: Date })
  lastSeenAt?: Date;

  /** Nobody sees when they are here, and they do not see it of others. */
  @Prop()
  hidesOnline?: boolean;

  /** The same for what they have read. */
  @Prop()
  hidesReading?: boolean;

  /** The secret they share with their authenticator app. */
  @Prop({ select: false })
  twoStep?: string;

  /** One that they have not confirmed with a code yet. */
  @Prop({ select: false })
  twoStepNew?: string;

  /** The half minute of the last code they used, so that none works twice. */
  @Prop({ select: false })
  twoStepUsed?: number;

  /** The network the account was made in, unreadable. See UsageService. */
  @Prop({ select: false })
  madeFrom?: string;

  /** The account is being deleted: nobody can sign in to it any more. */
  @Prop()
  leaving?: boolean;

  /** Since when the owner of the website keeps them out. */
  @Prop({ type: Date })
  lockedAt?: Date;

  createdAt: Date;
}

export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index(
  { username: 1 },
  { unique: true, collation: IGNORE_CASE, name: 'username_any_case' },
);
// Searches that know the exact name cannot use the one above.
UserSchema.index({ username: 1 });
