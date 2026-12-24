import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { MAX_IMAGE_BYTES } from '../images/images.service';
import { UserDocument } from '../users/user.schema';
import { toPublicUser } from '../users/users.service';
import { loadAuthAttempts } from '../config';
import { LoginDto, RegisterDto } from './auth.dto';
import { AuthGuard, CurrentUser } from './auth.guard';
import { AuthService } from './auth.service';

/** Slows down password guessing and mass sign-ups. */
const LimitAttempts = () =>
  Throttle({ default: { ttl: 15 * 60_000, limit: () => loadAuthAttempts() } });

@ApiTags('Auth')
@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @LimitAttempts()
  @ApiOperation({ summary: 'Create an account, with an optional picture' })
  @ApiConsumes('multipart/form-data', 'application/json')
  @UseInterceptors(
    FileInterceptor('avatar', {
      limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    }),
  )
  register(
    @Body() dto: RegisterDto,
    @UploadedFile() avatar?: Express.Multer.File,
  ) {
    return this.auth.register(dto, avatar?.buffer);
  }

  @Post('login')
  @HttpCode(200)
  @LimitAttempts()
  @ApiOperation({ summary: 'Sign in and get a token' })
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'The signed-in user' })
  me(@CurrentUser() user: UserDocument) {
    return toPublicUser(user);
  }
}
