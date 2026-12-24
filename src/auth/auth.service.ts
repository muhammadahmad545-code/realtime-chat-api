import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { ImagesService } from '../images/images.service';
import { UserDocument } from '../users/user.schema';
import { PublicUser, toPublicUser, UsersService } from '../users/users.service';
import { LoginDto, RegisterDto } from './auth.dto';

const HASH_ROUNDS = 10;

export interface Session {
  user: UserDocument;
  /** When the sign-in ends, in milliseconds. */
  expiresAt: number;
}

@Injectable()
export class AuthService {
  /** Compared against when the username does not exist, so both cases take equally long. */
  private readonly unusedHash = bcrypt.hash('nobody has this', HASH_ROUNDS);

  constructor(
    private readonly users: UsersService,
    private readonly images: ImagesService,
    private readonly jwt: JwtService,
  ) {}

  async register(dto: RegisterDto, avatar?: Buffer) {
    if (avatar) this.images.checkType(avatar);

    const hash = await bcrypt.hash(dto.password, HASH_ROUNDS);
    const user = await this.users.create(dto.username, hash);
    if (avatar) user.avatar = await this.changeAvatar(user, avatar);
    return this.signIn(user);
  }

  async login(dto: LoginDto) {
    const user = await this.users.findWithPassword(dto.username);
    const matches = await bcrypt.compare(
      dto.password,
      user?.password ?? (await this.unusedHash),
    );
    if (!user || !matches) {
      throw new UnauthorizedException('Wrong username or password');
    }
    return this.signIn(user);
  }

  /** Checks a token and loads its user. Used by the REST API and by the live connection. */
  async verify(token: unknown): Promise<Session> {
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; exp: number }>(
        String(token),
      );
      const user = await this.users.findById(payload.sub);
      if (user) return { user, expiresAt: payload.exp * 1000 };
    } catch {
      // Fall through: a bad token and a missing user get the same answer.
    }
    throw new UnauthorizedException('Please sign in again');
  }

  async changeAvatar(user: UserDocument, data: Buffer): Promise<string> {
    const id = await this.images.upload(data, user.username);
    await this.images.claim(id, user.username);
    const old = await this.users.setAvatar(user.id, id);
    if (old) await this.images.remove(old);
    return id;
  }

  async removeAvatar(user: UserDocument) {
    const old = await this.users.setAvatar(user.id, null);
    if (old) await this.images.remove(old);
  }

  private signIn(user: UserDocument): {
    access_token: string;
    user: PublicUser;
  } {
    return {
      access_token: this.jwt.sign({ sub: user.id }),
      user: toPublicUser(user),
    };
  }
}
