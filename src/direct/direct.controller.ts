import {
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, Me } from '../auth/auth.guard';
import { RoomDto, UsernameDto } from '../rooms/rooms.dto';
import { DirectService } from './direct.service';

@ApiTags('Direct messages')
@ApiBearerAuth()
@Controller('direct')
@UseGuards(ThrottlerGuard, AuthGuard)
export class DirectController {
  constructor(private readonly direct: DirectService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'The conversation with one person',
    description:
      'Answers with a name to use wherever the address of a group is expected, for reading, sending and live events.',
  })
  open(@Me() me: string, @Body() { username }: UsernameDto) {
    return this.direct.open(me, username);
  }

  @Post(':room/hide')
  @HttpCode(204)
  @ApiOperation({ summary: 'Take it off your list until the next message' })
  hide(@Me() me: string, @Param() { room }: RoomDto) {
    return this.direct.hide(me, room);
  }
}
