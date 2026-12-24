import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/** Makes "Ahmad" and "ahmad" the same name, so nobody can pose as someone else. */
export const IGNORE_CASE = { locale: 'en', strength: 2 } as const;

@Schema({ collection: 'users', timestamps: true, versionKey: false })
export class User {
  @Prop({ required: true })
  username: string;

  /** The bcrypt hash. Left out of every query unless asked for. */
  @Prop({ required: true, select: false })
  password: string;

  /** Id of the profile picture. */
  @Prop()
  avatar?: string;
}

export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index(
  { username: 1 },
  { unique: true, collation: IGNORE_CASE, name: 'username_any_case' },
);
