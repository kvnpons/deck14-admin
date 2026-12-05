import { Controller, Get, NotFoundException, Param, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import * as QRCode from 'qrcode';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CARDS, MESSENGER_URL, RELATIONS_BCC, RELATIONS_EMAIL } from './cards.data';

function baseUrl(req: Request) {
  return (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

function find(slug: string) {
  const p = CARDS.find((c) => c.slug === slug);
  if (!p) throw new NotFoundException();
  return p;
}

@Controller('card')
export class CardsController {
  /** Shows only the logged-in user's own card (with QR code for display / download). */
  @Get()
  async index(@CurrentUser() user: AuthUser, @Req() req: Request, @Res() res: Response) {
    const mine = CARDS.filter((c) => c.username === user?.username);
    const cards = await Promise.all(
      mine.map(async (c) => {
        const url = `${baseUrl(req)}/card/${c.slug}`;
        return { ...c, url, qr: await QRCode.toString(url, { type: 'svg', margin: 1, width: 220 }) };
      }),
    );
    return res.render('cards/index', { title: 'My calling card', cards });
  }

  @Public()
  @Get(':slug')
  show(@Param('slug') slug: string, @Res() res: Response) {
    const p = find(slug);
    const mailto =
      `mailto:${RELATIONS_EMAIL}?subject=${encodeURIComponent('Concerns/Quotations')}` +
      `&bcc=${encodeURIComponent(RELATIONS_BCC)}`;
    return res.render('cards/show', {
      title: p.name,
      isPublic: true,
      person: p,
      messengerUrl: MESSENGER_URL,
      mailto,
    });
  }

  /** Downloadable contact card (.vcf). The Facebook page is saved as the contact's URL. */
  @Public()
  @Get(':slug/contact.vcf')
  vcard(@Param('slug') slug: string, @Res() res: Response) {
    const p = find(slug);
    const parts = p.name.trim().split(/\s+/);
    const family = parts.length > 1 ? parts.pop() : '';
    const given = parts.join(' ');
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => `\\${m}`).replace(/\n/g, '\\n');
    const lines = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `N:${esc(family)};${esc(given)};;;`,
      `FN:${esc(p.name)}`,
      'ORG:Deck14 Mobile Bar',
      `TITLE:${esc(p.position)}`,
      `TEL;TYPE=CELL,VOICE:${p.phone}`,
      `URL:${MESSENGER_URL}`,
      'END:VCARD',
    ];
    res
      .set({
        'Content-Type': 'text/vcard; charset=utf-8',
        'Content-Disposition': `attachment; filename="${p.slug}.vcf"`,
      })
      .send(lines.join('\r\n') + '\r\n');
  }

  @Public()
  @Get(':slug/qr.svg')
  async qr(@Param('slug') slug: string, @Req() req: Request, @Res() res: Response) {
    const p = find(slug);
    const svg = await QRCode.toString(`${baseUrl(req)}/card/${p.slug}`, { type: 'svg', margin: 2, width: 512 });
    res.type('image/svg+xml').send(svg);
  }
}
