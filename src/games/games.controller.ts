import {
  Body,
  Controller,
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
import { IsInt, Max, Min } from 'class-validator';
import { AuthGuard, Me } from '../auth/auth.guard';
import { MessageIdDto } from '../chat/dto/chat.dto';
import { GamesService } from './games.service';
import { MOST_PLACES } from './rules';

class MoveDto {
  @ApiProperty({
    description:
      'Starting at 0: one of the nine fields in tic-tac-toe, a column in four in a row',
  })
  @IsInt()
  @Min(0)
  @Max(MOST_PLACES - 1)
  place: number;

  @ApiProperty({ description: 'How many moves you see on the board' })
  @IsInt()
  @Min(0)
  @Max(42)
  turn: number;
}

@ApiTags('Games')
@ApiBearerAuth()
@Controller('games/:id')
@UseGuards(ThrottlerGuard, AuthGuard)
export class GamesController {
  constructor(private readonly games: GamesService) {}

  @Post('moves')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Make a move. The first one takes the game on',
  })
  move(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { place, turn }: MoveDto,
  ) {
    return this.games.move(me, id, place, turn);
  }

  @Post('give-up')
  @HttpCode(200)
  @ApiOperation({ summary: 'Give up, or take the offer to play back' })
  giveUp(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.games.giveUp(me, id);
  }
}
