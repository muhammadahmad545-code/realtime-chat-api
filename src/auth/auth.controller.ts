import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { loadAuthAttempts } from '../config';
import { FileUpload } from '../images/upload';
import { UserDocument } from '../users/user.schema';
import { toProfile, UsersService } from '../users/users.service';
import {
  ChangePasswordDto,
  CodeDto,
  ConfirmDto,
  LoginDto,
  NewNameDto,
  RecoverDto,
  RegisterDto,
} from './auth.dto';
import { AuthGuard, CurrentSession, CurrentUser } from './auth.guard';
import { AuthService, Session } from './auth.service';

/** Slows down password guessing and mass sign-ups. */
export const LimitAttempts = () =>
  Throttle({ default: { ttl: 15 * 60_000, limit: () => loadAuthAttempts() } });

@ApiTags('Account')
@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly users: UsersService,
  ) {}

  @Post('register')
  @LimitAttempts()
  @ApiOperation({
    summary: 'Create an account, with an optional picture',
    description: 'The recovery code in the answer is shown only this once.',
  })
  @ApiConsumes('multipart/form-data', 'application/json')
  @FileUpload('avatar')
  register(
    @Body() dto: RegisterDto,
    @Req() request: Request,
    @UploadedFile() avatar?: Express.Multer.File,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.auth.register(dto, request, avatar?.buffer, userAgent);
  }

  @Get('free/:username')
  // Someone who is choosing a name asks after every pause in typing.
  @Throttle({ default: { ttl: 60_000, limit: 40 } })
  @ApiOperation({
    summary: 'Is this username free?',
    description: 'If not, the answer has some similar ones that are.',
  })
  isFree(@Param() { username }: NewNameDto) {
    return this.users.isFree(username);
  }

  @Post('login')
  @HttpCode(200)
  @LimitAttempts()
  @ApiOperation({ summary: 'Sign in and get a token' })
  login(@Body() dto: LoginDto, @Headers('user-agent') userAgent?: string) {
    return this.auth.login(dto, userAgent);
  }

  @Post('recover')
  @HttpCode(200)
  @LimitAttempts()
  @ApiOperation({
    summary: 'Set a new password with the recovery code',
    description: 'Ends every other sign-in and gives back a new code.',
  })
  recover(@Body() dto: RecoverDto, @Headers('user-agent') userAgent?: string) {
    return this.auth.recover(dto, userAgent);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'The signed-in user' })
  me(@CurrentUser() user: UserDocument) {
    return toProfile(user);
  }

  @Post('logout')
  @HttpCode(204)
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Sign out: the token stops working' })
  logout(@CurrentSession() { id, user }: Session) {
    return this.auth.endSession(user.id, id);
  }

  @Post('password')
  @HttpCode(204)
  @LimitAttempts()
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Change your password; other devices sign out' })
  password(@CurrentSession() session: Session, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(session, dto);
  }

  @Post('recovery-code')
  @HttpCode(200)
  @LimitAttempts()
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({
    summary: 'Get a new recovery code; the old one stops working',
  })
  recoveryCode(@CurrentUser() user: UserDocument, @Body() dto: ConfirmDto) {
    return this.auth.replaceRecoveryCode(user, dto.password);
  }

  @Get('two-step')
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Is a code from an authenticator app needed?' })
  async twoStep(@CurrentUser() user: UserDocument) {
    return { on: await this.users.usesTwoSteps(user.id) };
  }

  @Post('two-step')
  @HttpCode(200)
  @LimitAttempts()
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Get a secret for your authenticator app' })
  startTwoStep(@CurrentUser() user: UserDocument, @Body() dto: ConfirmDto) {
    return this.auth.startTwoStep(user, dto.password);
  }

  @Post('two-step/confirm')
  @HttpCode(204)
  @LimitAttempts()
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Turn it on with the first code' })
  confirmTwoStep(@CurrentUser() user: UserDocument, @Body() dto: CodeDto) {
    return this.auth.confirmTwoStep(user, dto.code);
  }

  @Post('two-step/off')
  @HttpCode(204)
  @LimitAttempts()
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Turn it off again' })
  stopTwoStep(@CurrentUser() user: UserDocument, @Body() dto: ConfirmDto) {
    return this.auth.stopTwoStep(user, dto.password);
  }

  @Get('sessions')
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Where you are signed in' })
  sessions(@CurrentSession() session: Session) {
    return this.auth.sessions(session);
  }

  @Delete('sessions')
  @HttpCode(204)
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Sign out everywhere else' })
  endOthers(@CurrentSession() { id, user }: Session) {
    return this.auth.endSessions(user.id, id);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Sign out one device' })
  endOne(
    @CurrentUser() user: UserDocument,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.auth.endSession(user.id, id);
  }
}
