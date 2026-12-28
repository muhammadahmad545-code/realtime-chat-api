import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message, MessageDocument, NOT_DELETED } from '../chat/chat.schemas';
import { MessageStore } from '../chat/message-store';
import { DirectService } from '../direct/direct.service';
import { LiveService } from '../live/live.service';
import { linkTo, tagOf } from '../notifications/notifications.service';
import { PushService } from '../push/push.service';
import { MembersService } from '../rooms/members.service';
import { UsersService } from '../users/users.service';
import {
  boardAfter,
  GAME_NAMES,
  isPossible,
  sideOfMove,
  winningLine,
} from './rules';

/** What happens to a game after it was sent to a chat like any other message. */
@Injectable()
export class GamesService implements OnModuleInit {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly store: MessageStore,
    private readonly members: MembersService,
    private readonly users: UsersService,
    private readonly live: LiveService,
    private readonly push: PushService,
    private readonly direct: DirectService,
  ) {}

  onModuleInit() {
    this.members.whenGone((room, username) => this.stopAll(room, username));
  }

  /** Nobody can go on playing with someone who is not in the group any more. */
  private async stopAll(room: string, username: string) {
    const open = { room, 'game.players': username, ...NOT_OVER };
    for (const { _id } of await this.messages.find(open, { _id: 1 })) {
      const now = await this.messages.findOneAndUpdate(
        { _id, ...NOT_OVER },
        { $set: { 'game.end': 'stopped' } },
        { returnDocument: 'after' },
      );
      if (now) await this.store.showChange(now, 'viewers');
    }
  }

  /** `turn` is how many moves they saw, so nobody plays on a board that has changed. */
  async move(username: string, id: string, place: number, turn: number) {
    const { message, game } = await this.find(username, id);
    await this.members.needVoice(message.room, username);
    const { kind, moves } = game;
    const [host, guest] = game.players;
    const side = sideOfMove(moves.length);
    if (game.end) throw new BadRequestException('This game is over');
    if (!guest && username === host) {
      throw new BadRequestException('The other player has to play first');
    }
    if (guest && username !== host && username !== guest) {
      throw new BadRequestException(
        'Two other people are already playing this game',
      );
    }
    if (guest && game.players[side] !== username) {
      throw new BadRequestException('It is not your turn');
    }
    if (turn !== moves.length) throw changed();
    if (!isPossible(kind, moves, place)) {
      throw new BadRequestException('This square is already taken');
    }
    const board = boardAfter(kind, [...moves, place]);
    const won = winningLine(kind, board).length > 0;
    const end = won ? 'won' : board.includes(null) ? undefined : 'draw';
    const now = await this.messages.findOneAndUpdate(
      {
        ...stillOpen(message),
        'game.moves': { $size: moves.length },
        'game.players.1': guest ?? { $exists: false },
      },
      {
        $push: { 'game.moves': place },
        $set: {
          ...(!guest && { 'game.players': [host, username] }),
          ...(end && { 'game.end': end }),
          ...(won && { 'game.winner': username }),
        },
      },
      { returnDocument: 'after' },
    );
    if (!now) throw changed();
    const view = await this.store.showChange(now, 'viewers');
    const text = won
      ? 'You lost. Play again?'
      : end
        ? 'Nobody won. Play again?'
        : 'It is your turn';
    await this.tell(now, username, text);
    return view;
  }

  /**
   * The other one wins. Before anyone played, it only takes the offer back. Also for
   * someone who may not write now: else the other one waits for nothing.
   */
  async giveUp(username: string, id: string) {
    const { message, game } = await this.find(username, id);
    if (!game.players.includes(username)) {
      throw new BadRequestException('You are not in this game');
    }
    if (game.end) throw new BadRequestException('This game is over');
    const winner = game.players.find((name) => name !== username);
    const now = await this.messages.findOneAndUpdate(
      { ...stillOpen(message), 'game.players': game.players },
      {
        $set: {
          'game.end': 'stopped',
          ...(winner && { 'game.winner': winner }),
        },
      },
      { returnDocument: 'after' },
    );
    if (!now) throw changed();
    const view = await this.store.showChange(now, 'viewers');
    if (winner)
      await this.tell(now, username, 'You won. The other player gave up');
    return view;
  }

  /** The other player hears about it, unless they turned the chat off. */
  private async tell(message: MessageDocument, from: string, text: string) {
    const { room, id } = message;
    const { kind, players } = message.game!;
    const to = players.find((name) => name !== from);
    if (!to || !(await this.members.isListening(room, to))) return;
    if ((await this.direct.whoBlocked(from, [to])).size) return;
    const person = (await this.users.publicOf([from])).get(from);
    const title = `${person?.name ?? from}, ${GAME_NAMES[kind]}`;
    this.live.toUser(to, 'game', {
      room,
      messageId: id,
      title,
      text,
    });
    this.push.tell([to], {
      title,
      body: text,
      tag: tagOf(room),
      url: linkTo(room, id),
    });
  }

  private async find(username: string, id: string) {
    const message = await this.store.find(username, id);
    if (!message.game) {
      throw new BadRequestException('This message is not a game');
    }
    return { message, game: message.game };
  }
}

const NOT_OVER = {
  ...NOT_DELETED,
  'game.end': { $exists: false },
};
const stillOpen = ({ _id }: MessageDocument) => ({
  _id,
  ...NOT_OVER,
});

const changed = () =>
  new ConflictException(
    'The other player was faster. Look at the board again.',
  );
