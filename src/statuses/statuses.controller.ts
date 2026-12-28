import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AuthGuard, Me } from '../auth/auth.guard';
import { MessageIdDto } from '../chat/dto/chat.dto';
import { CanBeMissing } from '../common/missing';
import { Trim } from '../users/users.dto';
import { StatusesService } from './statuses.service';

export class NewStatusDto {
  @ApiProperty({ required: false, maxLength: 300 })
  @CanBeMissing()
  @Trim()
  @IsString()
  @MaxLength(300, { message: 'A status can be up to 300 characters' })
  text?: string;

  @ApiProperty({ required: false, example: 'violet' })
  @CanBeMissing()
  @Matches(/^[a-z]{1,20}$/, { message: 'There is no such colour' })
  colour?: string;

  @ApiProperty({
    required: false,
    description: 'Id of a picture sent to POST /chat/images just before',
  })
  @CanBeMissing()
  @IsUUID()
  imageId?: string;

  @ApiProperty({ required: false, description: 'Picture width in pixels' })
  @CanBeMissing()
  @IsInt()
  @Min(1)
  @Max(20_000)
  imageWidth?: number;

  @ApiProperty({ required: false, description: 'Picture height in pixels' })
  @CanBeMissing()
  @IsInt()
  @Min(1)
  @Max(20_000)
  imageHeight?: number;
}

@ApiTags('Status')
@ApiBearerAuth()
@Controller('statuses')
@UseGuards(ThrottlerGuard, AuthGuard)
export class StatusesController {
  constructor(private readonly statuses: StatusesService) {}

  @Get()
  @ApiOperation({
    summary: 'Your status, and those of people who have written to you',
    description: 'Only of your own you see who has looked at it.',
  })
  all(@Me() me: string) {
    return this.statuses.all(me);
  }

  @Post()
  @ApiOperation({
    summary: 'Show a text or picture for 24 hours',
    description: 'People you have written to in a direct conversation see it.',
  })
  add(@Me() me: string, @Body() dto: NewStatusDto) {
    return this.statuses.add(me, dto);
  }

  @Post(':id/seen')
  @HttpCode(204)
  @ApiOperation({ summary: 'You have looked at it' })
  seen(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.statuses.see(me, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Take your status away before its time' })
  remove(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.statuses.remove(me, id);
  }
}
