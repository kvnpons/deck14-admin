import { randomBytes } from 'crypto';
import { Body, Controller, Get, Post, Query, Render, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { GoogleCalendarService } from './google-calendar.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Controller('integrations/google')
export class GoogleController {
  constructor(
    private readonly google: GoogleCalendarService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private redirectUri(req: Request) {
    const fixed = this.config.get<string>('GOOGLE_REDIRECT_URI');
    if (fixed) return fixed;
    const proto = (req.get('x-forwarded-proto') || req.protocol).split(',')[0];
    return `${proto}://${req.get('host')}/integrations/google/callback`;
  }

  @Get()
  @Render('integrations/google')
  async index(@Req() req: Request) {
    return {
      title: 'Google Calendar',
      configured: this.google.isConfigured(),
      connection: await this.google.connection(),
      redirectUri: this.redirectUri(req),
      users: await this.prisma.user.findMany({ select: { id: true, username: true, email: true }, orderBy: { username: 'asc' } }),
    };
  }

  @Get('connect')
  connect(@Req() req: Request, @Res() res: Response) {
    if (!this.google.isConfigured()) {
      (req as any).flash('error', 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first.');
      return res.redirect('/integrations/google');
    }
    const state = randomBytes(16).toString('hex');
    (req.session as any).googleState = state;
    return res.redirect(this.google.authUrl(this.redirectUri(req), state));
  }

  @Get('callback')
  async callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('error') error: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const expected = (req.session as any).googleState;
    delete (req.session as any).googleState;
    if (error || !code || !state || state !== expected) {
      (req as any).flash('error', `Google connection failed${error ? `: ${error}` : ''}.`);
      return res.redirect('/integrations/google');
    }
    try {
      await this.google.connect(code, this.redirectUri(req));
      const n = await this.google.resyncUpcoming();
      (req as any).flash('success', `Google Calendar connected. Synced ${n} upcoming confirmed event(s).`);
    } catch (e) {
      (req as any).flash('error', `Google connection failed: ${(e as Error).message}`);
    }
    return res.redirect('/integrations/google');
  }

  @Post('disconnect')
  async disconnect(@Req() req: Request, @Res() res: Response) {
    await this.google.disconnect();
    (req as any).flash('success', 'Google Calendar disconnected. Existing calendar entries were left in place.');
    return res.redirect('/integrations/google');
  }

  @Post('resync')
  async resync(@Req() req: Request, @Res() res: Response) {
    const n = await this.google.resyncUpcoming();
    (req as any).flash('success', `Resynced ${n} upcoming confirmed event(s).`);
    return res.redirect('/integrations/google');
  }

  /** Body is `email_<userId>=...` for each user row in the form. */
  @Post('emails')
  async saveEmails(@Body() body: Record<string, string>, @Req() req: Request, @Res() res: Response) {
    const users = await this.prisma.user.findMany({ select: { id: true } });
    for (const u of users) {
      const raw = body[`email_${u.id}`];
      if (raw === undefined) continue;
      const email = raw.trim().toLowerCase();
      if (email && !EMAIL_RE.test(email)) {
        (req as any).flash('error', `"${raw}" is not a valid email.`);
        return res.redirect('/integrations/google');
      }
    }
    for (const u of users) {
      const raw = body[`email_${u.id}`];
      if (raw === undefined) continue;
      await this.prisma.user.update({ where: { id: u.id }, data: { email: raw.trim().toLowerCase() || null } });
    }
    const n = await this.google.resyncUpcoming();
    (req as any).flash('success', `Emails saved. Resynced ${n} upcoming confirmed event(s).`);
    return res.redirect('/integrations/google');
  }
}
