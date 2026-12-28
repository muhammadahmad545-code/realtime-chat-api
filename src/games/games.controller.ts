import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Me, ForSignedIn } from '../auth/auth.guard';
import { GamesService } from './games.service';
import { IdDto } from '../common/rules';
import { MoveDto } from './games.dto';

@ApiTags('Games')
@Controller('games/:id')
@ForSignedIn()
export class GamesController {
  constructor(private readonly games: GamesService) {}

  @Post('moves')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Make a move. The first one takes the game on',
  })
  move(
    @Me() me: string,
    @Param() { id }: IdDto,
    @Body() { place, turn }: MoveDto,
  ) {
    return this.games.move(me, id, place, turn);
  }

  @Post('give-up')
  @HttpCode(200)
  @ApiOperation({ summary: 'Give up, or take the offer to play back' })
  giveUp(@Me() me: string, @Param() { id }: IdDto) {
    return this.games.giveUp(me, id);
  }
}
