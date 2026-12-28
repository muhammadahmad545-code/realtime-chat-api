import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
} from 'class-validator';

/**
 * The makers of browsers that pass notifications on. The server sends requests to the
 * address it is given, so it must never be any other computer.
 */
const HOSTS =
  /^(fcm\.googleapis\.com|[\w.-]+\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com|[\w.-]+\.push\.apple\.com)$/;

export function isPushAddress(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const { href, protocol, hostname, port, username, password } = new URL(
      value,
    );
    return (
      // Written in the usual way: the push library reads odd ones by other rules.
      href === value &&
      protocol === 'https:' &&
      !port &&
      !username &&
      !password &&
      // Longer names do not exist, and Node would call this computer instead.
      hostname.length <= 253 &&
      HOSTS.test(hostname)
    );
  } catch {
    return false;
  }
}

const IsPushAddress = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isPushAddress',
    target: target.constructor,
    propertyName,
    validator: {
      validate: isPushAddress,
      defaultMessage: () => 'Notifications do not work in this browser',
    },
  });

export class SubscribeDto {
  @ApiProperty({ description: 'From the browser’s push subscription' })
  @IsString()
  @MaxLength(1000)
  @IsPushAddress()
  endpoint: string;

  @ApiProperty()
  @IsString()
  @Matches(/^[\w-]{87}=?$/)
  p256dh: string;

  @ApiProperty()
  @IsString()
  @Matches(/^[\w-]{22}(==)?$/)
  auth: string;
}

export class PauseDto {
  @ApiProperty({ description: 'Minutes without notifications; 0 ends it' })
  @IsInt()
  @Min(0)
  @Max(7 * 24 * 60)
  minutes: number;
}

const LAST_MINUTE = 24 * 60 - 1;
export class QuietHoursDto {
  @ApiProperty({ example: 1320, description: 'Minutes since midnight' })
  @IsInt()
  @Min(0)
  @Max(LAST_MINUTE)
  from: number;

  @ApiProperty({ example: 420, description: 'Can be on the next day' })
  @IsInt()
  @Min(0)
  @Max(LAST_MINUTE)
  to: number;

  @ApiProperty({ example: 'Asia/Karachi' })
  @IsString()
  @MaxLength(60)
  zone: string;
}
