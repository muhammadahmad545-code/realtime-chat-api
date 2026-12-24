import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, Me } from '../auth/auth.guard';
import { MessageIdDto } from '../chat/dto/chat.dto';
import { SavedService } from './saved.service';

@ApiTags('Saved messages')
@ApiBearerAuth()
@Controller('saved')
@UseGuards(ThrottlerGuard, AuthGuard)
export class SavedController {
  constructor(private readonly saved: SavedService) {}

  @Get()
  @ApiOperation({ summary: 'Messages you saved, the last one first' })
  list(@Me() me: string) {
    return this.saved.list(me);
  }

  @Get('ids')
  @ApiOperation({ summary: 'Only their ids, to mark them in a chat' })
  ids(@Me() me: string) {
    return this.saved.ids(me);
  }

  @Put(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Save a message for yourself' })
  add(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.saved.add(me, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Take a message off your list' })
  remove(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.saved.remove(me, id);
  }
}
