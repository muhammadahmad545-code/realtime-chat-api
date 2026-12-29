import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * In the code every chat is a room: a group, public or private, or a conversation between
 * two people. On the website nobody sees that word.
 */

/** The most people any group can have. */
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

/** Names of conversations between two people. The names of groups have no dot. */
export const DIRECT_PREFIX = 'dm.';
/** The same, for looking them up. */
export const DIRECT_NAME = /^dm\./;
export const isDirect = (room: string) => room.startsWith(DIRECT_PREFIX);
/** Finds only what is not a conversation between two people. */
export const GROUPS = { name: { $not: new RegExp(`^${DIRECT_PREFIX}`) } };

@Schema({ collection: 'rooms', versionKey: false })
export class Room {
  /** Made by the server and never changed: messages and links point here by this name. */
  @Prop({ required: true, unique: true })
  name: string;

  /** What people call the group. Two groups may have the same. */
  @Prop()
  title?: string;

  @Prop({ default: '' })
  description: string;

  /** One emoji. */
  @Prop({ default: '' })
  icon: string;

  /** Id of the picture, shown instead of the emoji. */
  @Prop()
  picture?: string;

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

  /** For news: only the owner and admins write, everyone else reads. */
  @Prop({ default: false })
  adminsOnly: boolean;

  /** The secret part of the invitation link. Left out of every query unless asked for. */
  @Prop({ select: false })
  inviteCode?: string;

  @Prop({ type: Types.ObjectId })
  lastMessageId?: Types.ObjectId;

  /** The two people of a direct conversation. In your notes to yourself both are you. */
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

/** Groups from before they had titles go by their address. */
export const titleOf = ({ name, title }: Pick<Room, 'name' | 'title'>) =>
  isDirect(name) ? '' : title || name;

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

  /** Among the chats they look at most. */
  @Prop()
  favourite?: boolean;

  /** The names of their own lists that this chat is on, such as "Work". */
  @Prop({ type: [String], default: undefined })
  lists?: string[];

  /** How they want this chat to look, where it differs from their other chats. */
  @Prop()
  colour?: string;

  @Prop()
  backdrop?: string;

  /** And how it sounds when someone writes. */
  @Prop()
  sound?: string;

  /** In a direct conversation: they have written to the other person. */
  @Prop()
  wrote?: boolean;

  /** Muted until then; after that `notifyAfter` counts again. */
  @Prop({ type: Date })
  quietUntil?: Date;

  @Prop({ type: String, enum: NOTIFY })
  notifyAfter?: Notify;

  /** Put aside: apart from the other chats, and quiet unless someone calls them. */
  @Prop()
  archived?: boolean;

  /** They want to come back to it, although they have read everything. */
  @Prop()
  markedUnread?: boolean;

  /** May read but not write until then. */
  @Prop({ type: Date })
  mutedUntil?: Date;

  /** The last message this person has read. */
  @Prop({ type: Types.ObjectId })
  readUpTo?: Types.ObjectId;

  /** The chat stays off this person's list until there is a message after this one. */
  @Prop({ type: Types.ObjectId })
  hiddenUpTo?: Types.ObjectId;

  /** They deleted the chat for themselves: they never see this message or older ones. */
  @Prop({ type: Types.ObjectId })
  clearedUpTo?: Types.ObjectId;

  @Prop({ type: Date, default: () => new Date() })
  joinedAt: Date;
}
export type MemberDocument = HydratedDocument<Member>;
export const MemberSchema = SchemaFactory.createForClass(Member);

/** Whether someone deleted the chat for themselves after this message. */
export const isCleared = (
  { clearedUpTo }: Pick<Member, 'clearedUpTo'>,
  id: Types.ObjectId,
) => !!clearedUpTo && id.toString() <= clearedUpTo.toString();

/** Whether someone in the chat still has this message, or deleted it for themselves. */
export const stillHas = (
  member: Pick<Member, 'clearedUpTo' | 'username'>,
  message: { _id: Types.ObjectId; hiddenFor?: string[] },
) =>
  !isCleared(member, message._id) &&
  !message.hiddenFor?.includes(member.username);

/** Finds the messages someone still has in the chats they are in. */
export const readableBy = (members: Member[]) => ({
  ...notCleared(members),
  // Always the same person.
  hiddenFor: { $ne: members[0]?.username ?? '' },
});
function notCleared(members: Member[]) {
  const whole = members.filter((member) => !member.clearedUpTo);
  const all = { room: { $in: whole.map(({ room }) => room) } };
  if (whole.length === members.length) return all;
  const rest = members
    .filter((member) => member.clearedUpTo)
    .map(({ room, clearedUpTo }) => ({ room, _id: { $gt: clearedUpTo } }));
  return { $or: [all, ...rest] };
}

MemberSchema.index({ room: 1, username: 1 }, { unique: true });
MemberSchema.index({ username: 1 });
MemberSchema.index({ quietUntil: 1 }, { sparse: true });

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
