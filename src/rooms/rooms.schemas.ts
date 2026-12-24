import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** The most people any room can have. */
export const MAX_MEMBERS = 500;

export const ROLES = ['member', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];
/** Higher numbers may act on lower ones. */
export const rank = (role: Role) => ROLES.indexOf(role);

/** Which messages of a room someone wants to be told about. */
export const NOTIFY = ['all', 'mentions', 'off'] as const;
export type Notify = (typeof NOTIFY)[number];

/** Hours after which messages may disappear: never, a day, a week or 30 days. */
export const KEEP_HOURS = [0, 24, 7 * 24, 30 * 24];

/** Names of conversations between two people. Rooms people make cannot have a dot. */
export const DIRECT_PREFIX = 'dm.';
export const isDirect = (room: string) => room.startsWith(DIRECT_PREFIX);

@Schema({ collection: 'rooms', versionKey: false })
export class Room {
  /** Never changes: messages and links point to the room by this name. */
  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ default: '' })
  description: string;

  /** One emoji. */
  @Prop({ default: '' })
  icon: string;

  @Prop({ default: 'public' })
  visibility: 'public' | 'private';

  @Prop({ default: MAX_MEMBERS })
  capacity: number;

  /** Kept here so that a room can never go over its limit, even when many join at once. */
  @Prop({ default: 0 })
  memberCount: number;

  /** New messages disappear after this many hours. 0 keeps them. */
  @Prop({ default: 0 })
  keepHours: number;

  /** The secret part of the invitation link. Left out of every query unless asked for. */
  @Prop({ select: false })
  inviteCode?: string;

  @Prop({ type: Types.ObjectId })
  lastMessageId?: Types.ObjectId;

  /** The two people of a direct conversation. */
  @Prop({ type: [String], default: undefined })
  people?: string[];

  /** Both names in a fixed order, so that two people have only one conversation. */
  @Prop()
  pair?: string;

  /** Being deleted: nobody can get in any more. */
  @Prop()
  closing?: boolean;

  @Prop({ type: Date, default: () => new Date() })
  createdAt: Date;
}
export type RoomDocument = HydratedDocument<Room>;
export const RoomSchema = SchemaFactory.createForClass(Room);
RoomSchema.index({ lastMessageId: -1 });
RoomSchema.index({ inviteCode: 1 }, { sparse: true });
RoomSchema.index({ pair: 1 }, { unique: true, sparse: true });

/** One person in one room. */
@Schema({ collection: 'members', versionKey: false })
export class Member {
  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  username: string;

  @Prop({ type: String, required: true, enum: ROLES })
  role: Role;

  @Prop({ type: String, default: 'all', enum: NOTIFY })
  notify: Notify;

  /** Stays above the other chats on this person's list. */
  @Prop()
  top?: boolean;

  /** They want to come back to it, although they have read everything. */
  @Prop()
  markedUnread?: boolean;

  /** May read but not write until then. */
  @Prop({ type: Date })
  mutedUntil?: Date;

  /** The last message this person has read. */
  @Prop({ type: Types.ObjectId })
  readUpTo?: Types.ObjectId;

  /** A direct conversation stays off the list until there is a message after this one. */
  @Prop({ type: Types.ObjectId })
  hiddenUpTo?: Types.ObjectId;

  @Prop({ type: Date, default: () => new Date() })
  joinedAt: Date;
}
export type MemberDocument = HydratedDocument<Member>;
export const MemberSchema = SchemaFactory.createForClass(Member);
MemberSchema.index({ room: 1, username: 1 }, { unique: true });
MemberSchema.index({ username: 1 });

/** Someone who may not come back to a room. */
@Schema({ collection: 'bans', versionKey: false })
export class Ban {
  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  username: string;

  @Prop({ required: true })
  by: string;

  @Prop({ type: Date, default: () => new Date() })
  createdAt: Date;
}
export const BanSchema = SchemaFactory.createForClass(Ban);
BanSchema.index({ room: 1, username: 1 }, { unique: true });

/** Of someone who left while muted, so that coming back does not end it. */
@Schema({ collection: 'mutes', versionKey: false })
export class Mute {
  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  username: string;

  @Prop({ type: Date, required: true, expires: 0 })
  until: Date;
}
export const MuteSchema = SchemaFactory.createForClass(Mute);
MuteSchema.index({ room: 1, username: 1 }, { unique: true });

const REPORTS_KEPT_FOR_SECONDS = 90 * 24 * 60 * 60;

/** A message that a member showed to the people who run the room. */
@Schema({ collection: 'reports', versionKey: false })
export class Report {
  @Prop({ required: true })
  room: string;

  @Prop({ type: Types.ObjectId, required: true })
  messageId: Types.ObjectId;

  @Prop({ required: true })
  from: string;

  @Prop({ required: true })
  author: string;

  /** What the message said, in case it is edited or deleted later. */
  @Prop({ default: '' })
  text: string;

  @Prop({ default: '' })
  reason: string;

  @Prop({
    type: Date,
    default: () => new Date(),
    expires: REPORTS_KEPT_FOR_SECONDS,
  })
  createdAt: Date;
}
export const ReportSchema = SchemaFactory.createForClass(Report);
ReportSchema.index({ messageId: 1, from: 1 }, { unique: true });
ReportSchema.index({ room: 1, createdAt: -1 });
