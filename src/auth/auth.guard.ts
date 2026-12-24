import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';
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

const sessionOf = (context: ExecutionContext) =>
  context.switchToHttp().getRequest<SignedInRequest>().session;

export const CurrentSession = createParamDecorator(
  (_: unknown, context: ExecutionContext) => sessionOf(context),
);
export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext) => sessionOf(context).user,
);
/** Only the username, which is all that most actions need. */
export const Me = createParamDecorator(
  (_: unknown, context: ExecutionContext) => sessionOf(context).user.username,
);
