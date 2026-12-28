import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Board,
  boardAfter,
  GameKind,
  sideOfMove,
  winningLine,
} from '../games/rules';
import { GONE, NOBODY, PublicUser, UsersService } from '../users/users.service';
import {
  Answer,
  Bill,
  CallResult,
  ChatEvent,
  ChatList,
  Game,
  Message,
  MessageDocument,
  Poll,
} from './chat.schemas';

export const QUOTE_LENGTH = 140;

export interface Quote {
  _id: string;
  sender: string;
  name: string;
  content: string;
  hasImage: boolean;
  hasVoice: boolean;
  hasPoll: boolean;
  hasEvent: boolean;
  hasSticker: boolean;
  hasList: boolean;
  hasLocation: boolean;
  hasContact: boolean;
  hasCall: boolean;
  hasGame: boolean;
  hasBill: boolean;
  /** It is a one-time picture. */
  once: boolean;
  /** The name of the document. */
  file: string | null;
  deleted: boolean;
}

export interface PollView {
  options: { text: string; users: string[] }[];
  multiple: boolean;
  closed: boolean;
}

export interface EventView {
  startsAt: string;
  /** Not known for every event. */
  endsAt: string | null;
  place: string;
  /** Who gave which answer, in the order they answered. */
  answers: Record<Answer, string[]>;
  cancelled: boolean;
}

export interface ListView {
  items: {
    id: string;
    text: string;
    by: string;
    /** Who ticked it off, and what to call them. */
    done: { username: string; name: string } | null;
  }[];
}

export interface GameView {
  kind: GameKind;
  /** The one who asked for it, and the one who took it on. */
  players: PublicUser[];
  /** From the top left. Whose piece it is, by the place in `players`. */
  board: Board;
  /** How many moves there were. */
  moves: number;
  /** The place in `players` of whoever plays next. Null when it is over. */
  turn: number | null;
  end: 'won' | 'draw' | 'stopped' | null;
  winner: string | null;
  /** The fields that won. */
  line: number[];
}

export interface BillView {
  /** In hundredths. */
  amount: number;
  currency: string;
  /** Who paid all of it. Null when nobody has. */
  payer: PublicUser | null;
  shares: { user: PublicUser; amount: number; paid: boolean }[];
}

export interface MessageView {
  _id: string;
  room: string;
  sender: string;
  /** What to call the sender. */
  name: string;
  avatar: string | null;
  content: string;
  image: { id: string; width?: number; height?: number } | null;
  voice: { id: string; seconds: number } | null;
  file: { id: string; name: string; size: number } | null;
  /** A name from the pack, or the id of an image. */
  sticker: string | null;
  poll: PollView | null;
  event: EventView | null;
  list: ListView | null;
  location: { lat: number; lng: number } | null;
  contact: PublicUser | null;
  /** A call that is over. */
  call: { video: boolean; seconds: number; result: CallResult } | null;
  game: GameView | null;
  bill: BillView | null;
  /** A one-time picture. It is not in `image`, see POST /chat/messages/:id/open. */
  once: {
    opened: boolean;
    /** The connection may have failed: until then the other person can try again. */
    openUntil: string | null;
  } | null;
  /** The status that this answers. */
  about: { text: string; hasImage: boolean } | null;
  forwarded: boolean;
  replyTo: Quote | null;
  mentions: string[];
  /** Everyone in the group was called with @everyone. */
  everyone: boolean;
  /** In the order they were first used. */
  reactions: { emoji: string; users: string[] }[];
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  pinned: boolean;
  /** When it disappears by itself. */
  expiresAt: string | null;
}

/** Turns stored messages into what the app gets, with everyone's current name and picture. */
@Injectable()
export class MessageViews {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly users: UsersService,
  ) {}

  async present(messages: MessageDocument[]): Promise<MessageView[]> {
    const quotedIds = messages.flatMap(({ replyTo }) => replyTo ?? []);
    const quoted = quotedIds.length
      ? await this.messages.find({ _id: { $in: quotedIds } })
      : [];
    const quotes = new Map(quoted.map((message) => [message.id, message]));
    const people = await this.users.publicOf(
      [...messages, ...quoted].flatMap(
        ({ sender, contact, list, game, bill }) => [
          sender,
          ...(contact ? [contact] : []),
          ...(game?.players ?? []),
          ...(bill?.payer ? [bill.payer] : []),
          ...(bill?.shares.map(({ username }) => username) ?? []),
          ...(list?.items.flatMap(({ doneBy }) => doneBy ?? []) ?? []),
        ],
      ),
    );

    return messages.map((message) => {
      const quote = message.replyTo && quotes.get(message.replyTo.toString());
      return {
        _id: message.id,
        room: message.room,
        sender: message.sender,
        name: nameOf(message.sender, people),
        avatar: people.get(message.sender)?.avatar ?? null,
        content: message.content,
        image:
          message.image && !message.once
            ? {
                id: message.image.id,
                width: message.image.width,
                height: message.image.height,
              }
            : null,
        voice: message.voice
          ? { id: message.voice.id, seconds: message.voice.seconds }
          : null,
        file: message.file
          ? {
              id: message.file.id,
              name: message.file.name,
              size: message.file.size,
            }
          : null,
        sticker: message.sticker ?? null,
        poll: message.poll ? count(message.poll) : null,
        event: message.event ? answersTo(message.event) : null,
        list: message.list ? withNames(message.list, people) : null,
        location: message.location
          ? { lat: message.location.lat, lng: message.location.lng }
          : null,
        contact: message.contact ? (people.get(message.contact) ?? GONE) : null,
        call: message.call
          ? {
              video: message.call.video,
              seconds: message.call.seconds,
              result: message.call.result,
            }
          : null,
        game: message.game ? stateOf(message.game, people) : null,
        bill: message.bill ? billOf(message, message.bill, people) : null,
        once: message.once ? lookOf(message) : null,
        about: message.about
          ? { text: message.about.text, hasImage: message.about.hasImage }
          : null,
        forwarded: !!message.forwarded,
        replyTo: quote
          ? {
              _id: quote.id,
              sender: quote.sender,
              name: nameOf(quote.sender, people),
              content: quote.content.slice(0, QUOTE_LENGTH),
              hasImage: !!quote.image && !quote.once,
              hasVoice: !!quote.voice,
              hasPoll: !!quote.poll,
              hasEvent: !!quote.event,
              hasSticker: !!quote.sticker,
              hasList: !!quote.list,
              hasLocation: !!quote.location,
              hasContact: !!quote.contact,
              hasCall: !!quote.call,
              hasGame: !!quote.game,
              hasBill: !!quote.bill,
              once: !!quote.once,
              file: quote.file?.name ?? null,
              deleted: !!quote.deletedAt,
            }
          : null,
        mentions: message.mentions ?? [],
        everyone: !!message.everyone,
        reactions: group(message),
        clientId: message.clientId ?? null,
        createdAt: message.createdAt.toISOString(),
        editedAt: message.editedAt?.toISOString() ?? null,
        deleted: !!message.deletedAt,
        pinned: !!message.pinnedAt,
        expiresAt: message.expiresAt?.toISOString() ?? null,
      };
    });
  }
}

const nameOf = (username: string, people: Map<string, PublicUser>) =>
  username === NOBODY ? GONE.name : (people.get(username)?.name ?? username);

const withNames = (
  { items }: ChatList,
  people: Map<string, PublicUser>,
): ListView => ({
  items: items.map(({ id, text, by, doneBy }) => ({
    id,
    text,
    by,
    done: doneBy ? { username: doneBy, name: nameOf(doneBy, people) } : null,
  })),
});

const stateOf = (
  { kind, players, moves, end, winner }: Game,
  people: Map<string, PublicUser>,
): GameView => {
  const board = boardAfter(kind, moves);
  return {
    kind,
    players: players.map((name) => people.get(name) ?? GONE),
    board,
    moves: moves.length,
    turn: end ? null : sideOfMove(moves.length),
    end: end ?? null,
    winner: winner ?? null,
    line: end === 'won' ? winningLine(kind, board) : [],
  };
};

/** Who paid the whole bill, or empty when nobody has. */
export const payerOf = (sender: string, { payer = sender }: Bill) => payer;

const billOf = (
  { sender }: Message,
  bill: Bill,
  people: Map<string, PublicUser>,
): BillView => ({
  amount: bill.amount,
  currency: bill.currency,
  payer: payerOf(sender, bill)
    ? (people.get(payerOf(sender, bill)) ?? GONE)
    : null,
  shares: bill.shares.map((share) => ({
    user: people.get(share.username) ?? GONE,
    amount: share.amount,
    paid: !!share.paidAt,
  })),
});

/** Time to try again when a one-time picture did not arrive. */
export const LOOK_MS = 60_000;
function lookOf({ once, image }: Message) {
  const until = (once?.openedAt?.getTime() ?? 0) + LOOK_MS;
  return {
    opened: !!once?.opened,
    openUntil:
      image && until > Date.now() ? new Date(until).toISOString() : null,
  };
}

const count = ({ options, votes, multiple, closedAt }: Poll): PollView => ({
  options: options.map((text, option) => ({
    text,
    users: votes
      .filter((vote) => vote.option === option)
      .map((vote) => vote.username),
  })),
  multiple,
  closed: !!closedAt,
});

function answersTo(event: ChatEvent): EventView {
  const who = (wanted: Answer) =>
    event.answers
      .filter(({ answer }) => answer === wanted)
      .map(({ username }) => username);
  return {
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt?.toISOString() ?? null,
    place: event.place,
    answers: { going: who('going'), maybe: who('maybe'), no: who('no') },
    cancelled: !!event.cancelledAt,
  };
}

function group({ reactions }: Message) {
  const byEmoji = new Map<string, string[]>();
  for (const { emoji, username } of reactions ?? []) {
    byEmoji.set(emoji, [...(byEmoji.get(emoji) ?? []), username]);
  }
  return [...byEmoji].map(([emoji, users]) => ({ emoji, users }));
}
