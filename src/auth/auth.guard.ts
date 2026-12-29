import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthService, Session } from './auth.service';

type SignedInRequest = Request & { session: Session };

/** Lets a request through only with a valid `Authorization: Bearer <token>` header. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<SignedInRequest>();
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    request.session = await this.auth.verify(
      scheme.toLowerCase() === 'bearer' ? token : '',
    );
    return true;
  }
}

/** For everything that only works after signing in. */
export const NeedsSignIn = () =>
  applyDecorators(ApiBearerAuth(), UseGuards(AuthGuard));

/** The same for a whole controller, where the requests are counted first. */
export const ForSignedIn = () =>
  applyDecorators(ApiBearerAuth(), UseGuards(ThrottlerGuard, AuthGuard));

const sessionOf = (context: ExecutionContext) =>
  context.switchToHttp().getRequest<SignedInRequest>().session;

export const CurrentSession = createParamDecorator(
  (_: unknown, context: ExecutionContext) => sessionOf(context),
);
export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext) => sessionOf(context).user,
);
export const usernameOf = (context: ExecutionContext) =>
  sessionOf(context).user.username;
/** Only the username, which is all that most actions need. */
export const Me = createParamDecorator(
  (_: unknown, context: ExecutionContext) => usernameOf(context),
);
