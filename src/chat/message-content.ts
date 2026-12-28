import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { inFuture } from '../common/time';
import { isDirect, Role, Room } from '../rooms/rooms.schemas';
import { ChatEvent, ListItem, Location, Message } from './chat.schemas';
import { SendMessageDto } from './dto/chat.dto';
import { HOUR_MS } from '../common/units';

export const MAX_MENTIONS = 20;
const REMIND_BEFORE_MS = 30 * 60_000;
const EVERYONE = /(?<![\w@.-])@everyone(?![\w-])/i;

/**
 * A text and/or a picture or document. Everything else is sent on its own, some of it with
 * a text that says what it is.
 */
export function checkContent(content: string, dto: SendMessageDto) {
  const about = dto.eventPlace ?? dto.eventMinutes;
  if (about !== undefined && !dto.eventAt) {
    throw new BadRequestException('Choose a date and a time');
  }
  if ((dto.lat === undefined) !== (dto.lng === undefined)) {
    throw new BadRequestException('A location has a latitude and a longitude');
  }
  if (dto.once && !dto.imageId) {
    throw new BadRequestException('Choose a picture');
  }
  const { billAmount, billCurrency, billPeople, billPaidBy } = dto;
  const parts = [billAmount, billCurrency, billPeople];
  const bill = parts.find((part) => part !== undefined);
  const isBill = bill !== undefined || billPaidBy !== undefined;
  if (isBill && parts.includes(undefined)) {
    throw new BadRequestException(
      'A bill needs an amount, a currency and people',
    );
  }
  if (dto.voiceId && !dto.voiceSeconds) {
    throw new BadRequestException('Say how long the recording is');
  }
  const alone: { given: unknown; what: string; needs?: string }[] = [
    { given: dto.sticker, what: 'A sticker' },
    { given: dto.voiceId, what: 'A voice message' },
    { given: dto.lat, what: 'A location' },
    { given: dto.contact, what: 'A contact' },
    { given: dto.game, what: 'A game' },
    { given: bill, what: 'A bill', needs: 'to say what it was for' },
    { given: dto.eventAt, what: 'An event', needs: 'a name' },
    { given: dto.pollOptions, what: 'A poll', needs: 'a question' },
    { given: dto.listItems, what: 'A checklist', needs: 'a name' },
  ].filter(({ given }) => given !== undefined);
  if (alone.length) {
    const [{ what, needs }] = alone;
    if (needs && !content) {
      throw new BadRequestException(`${what} needs ${needs}`);
    }
    const more = alone.length > 1 || dto.imageId || dto.fileId;
    if (more || (content && !needs)) {
      throw new BadRequestException(`${what} is sent on its own`);
    }
  } else if (dto.imageId && dto.fileId) {
    throw new BadRequestException(
      'Send the picture and the document in separate messages',
    );
  } else if (!content && !dto.imageId && !dto.fileId) {
    throw new BadRequestException('Write a message or add a picture');
  }
}

export const filesOf = (
  dto: SendMessageDto,
): Pick<Message, 'image' | 'voice'> => ({
  image: dto.imageId
    ? { id: dto.imageId, width: dto.imageWidth, height: dto.imageHeight }
    : undefined,
  voice: dto.voiceId
    ? { id: dto.voiceId, seconds: dto.voiceSeconds! }
    : undefined,
});

/** The person who plans it comes. */
export function eventOf(
  { eventAt, eventMinutes, eventPlace }: SendMessageDto,
  sender: string,
): ChatEvent | undefined {
  if (!eventAt) return undefined;
  const startsAt = inFuture(eventAt);
  const before = new Date(startsAt.getTime() - REMIND_BEFORE_MS);
  return {
    startsAt,
    endsAt: eventMinutes
      ? new Date(startsAt.getTime() + eventMinutes * 60_000)
      : undefined,
    place: eventPlace ?? '',
    answers: [{ username: sender, answer: 'going' }],
    remindAt: before.getTime() > Date.now() ? before : startsAt,
  };
}

export const newItem = (text: string, by: string): ListItem => ({
  id: randomUUID(),
  text,
  by,
});

/** Five decimals are about one metre. More would only pretend to be exact. */
export const locationOf = ({
  lat,
  lng,
}: SendMessageDto): Location | undefined =>
  lat === undefined || lng === undefined
    ? undefined
    : { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };

/** Names after an @. A dot or dash at the end may belong to the sentence. */
export function namesIn(text: string): string[] {
  const names = new Set<string>();
  for (const [, name] of text.matchAll(
    /(?<![\w@.-])@([A-Za-z0-9_.-]{3,20})/g,
  )) {
    names.add(name);
    names.add(name.replace(/[.-]+$/, ''));
    if (names.size >= MAX_MENTIONS * 2) break;
  }
  return [...names].filter((name) => name.length >= 3);
}

/** Only the people who run a room may call everybody in it. */
export const callsEveryone = (content: string, room: string, role: Role) =>
  role !== 'member' && !isDirect(room) && EVERYONE.test(content);

/** In a chat where messages disappear: when one from now, or about that moment, does. */
export const goneAfter = ({ keepHours }: Room, moment = new Date()) =>
  keepHours ? new Date(moment.getTime() + keepHours * HOUR_MS) : undefined;
