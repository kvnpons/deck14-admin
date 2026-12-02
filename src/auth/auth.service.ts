import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword, verifyPassword } from '../common/password';

// Used to keep response time similar when the username doesn't exist.
let dummyHash: Promise<string> | undefined;

@Injectable()
export class AuthService {
  constructor(private readonly jwt: JwtService, private readonly prisma: PrismaService) {}

  async signIn(username: string, password: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { username: username.trim().toLowerCase() } });
    if (!user) {
      dummyHash ??= hashPassword('dummy');
      await verifyPassword(password, await dummyHash);
      return null;
    }
    if (!(await verifyPassword(password, user.passwordHash))) return null;

    return this.jwt.sign({ sub: user.id, username: user.username });
  }
}
