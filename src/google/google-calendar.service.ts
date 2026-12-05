import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BookingStatus, Event } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const CAL_URL = 'https://www.googleapis.com/calendar/v3/calendars';
const SCOPES = ['https://www.googleapis.com/auth/calendar.events', 'openid', 'email'];

// 1 day before (popup + email) and 2 hours before (popup).
const REMINDERS = [
  { method: 'popup', minutes: 24 * 60 },
  { method: 'email', minutes: 24 * 60 },
  { method: 'popup', minutes: 2 * 60 },
];

class GoogleApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

@Injectable()
export class GoogleCalendarService {
  private readonly log = new Logger(GoogleCalendarService.name);
  private cached?: { token: string; expiresAt: number };

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private get clientId() {
    return this.config.get<string>('GOOGLE_CLIENT_ID') || '';
  }
  private get clientSecret() {
    return this.config.get<string>('GOOGLE_CLIENT_SECRET') || '';
  }
  private get timeZone() {
    return this.config.get<string>('EVENT_TIMEZONE') || 'Asia/Manila';
  }
  /** The event record has no end time, so the calendar entry runs this long from ingress. */
  private get durationHours() {
    return Number(this.config.get<string>('EVENT_DURATION_HOURS')) || 5;
  }

  isConfigured() {
    return !!(this.clientId && this.clientSecret);
  }

  connection() {
    return this.prisma.googleConnection.findUnique({ where: { id: 'default' } });
  }

  // ---------- OAuth ----------

  authUrl(redirectUri: string, state: string) {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent', // forces a refresh token even on re-connect
      state,
    });
    return `${AUTH_URL}?${params}`;
  }

  async connect(code: string, redirectUri: string) {
    const tok = await this.tokenRequest({
      code,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove the app from your Google account permissions and try again.');
    const info = await this.fetchJson(USERINFO_URL, { headers: { Authorization: `Bearer ${tok.access_token}` } });
    await this.prisma.googleConnection.upsert({
      where: { id: 'default' },
      create: { id: 'default', accountEmail: info.email, refreshToken: tok.refresh_token },
      update: { accountEmail: info.email, refreshToken: tok.refresh_token },
    });
    this.cached = undefined;
  }

  async disconnect() {
    const conn = await this.connection();
    if (!conn) return;
    await this.prisma.googleConnection.delete({ where: { id: 'default' } });
    this.cached = undefined;
    // Best effort: revoke at Google; local state is already cleared.
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(conn.refreshToken)}`, { method: 'POST' }).catch(() => undefined);
  }

  private async tokenRequest(body: Record<string, string>) {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...body }),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleApiError(res.status, json.error_description || json.error || 'Token request failed');
    return json;
  }

  private async accessToken(refreshToken: string) {
    if (this.cached && this.cached.expiresAt > Date.now() + 60_000) return this.cached.token;
    const tok = await this.tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' });
    this.cached = { token: tok.access_token, expiresAt: Date.now() + tok.expires_in * 1000 };
    return tok.access_token as string;
  }

  private async fetchJson(url: string, init?: RequestInit) {
    const res = await fetch(url, init);
    if (res.status === 204) return null;
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleApiError(res.status, json?.error?.message || `Google API ${res.status}`);
    return json;
  }

  // ---------- Sync ----------

  /**
   * Brings the Google Calendar entry for an event in line with its status:
   * CONFIRMED -> created/updated (attendees are invited); anything else -> removed.
   * Never throws: a Google outage must not block saving an event.
   */
  async syncEvent(eventId: string) {
    try {
      const conn = await this.connection();
      if (!conn || !this.isConfigured()) return;
      const event = await this.prisma.event.findUnique({ where: { id: eventId } });
      if (!event) return;
      const token = await this.accessToken(conn.refreshToken);
      const base = `${CAL_URL}/${encodeURIComponent(conn.calendarId)}/events`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      if (event.status !== BookingStatus.CONFIRMED) {
        if (event.googleEventId) {
          await this.deleteRemote(base, headers, event.googleEventId);
          await this.prisma.event.update({ where: { id: event.id }, data: { googleEventId: null } });
        }
        return;
      }

      const body = JSON.stringify(await this.buildPayload(event, conn.accountEmail));
      if (event.googleEventId) {
        try {
          await this.fetchJson(`${base}/${event.googleEventId}?sendUpdates=all`, { method: 'PUT', headers, body });
          return;
        } catch (e) {
          // Deleted by hand in Google Calendar -> fall through and recreate.
          if (!(e instanceof GoogleApiError) || (e.status !== 404 && e.status !== 410)) throw e;
        }
      }
      const created = await this.fetchJson(`${base}?sendUpdates=all`, { method: 'POST', headers, body });
      await this.prisma.event.update({ where: { id: event.id }, data: { googleEventId: created.id } });
    } catch (e) {
      this.log.error(`Calendar sync failed for event ${eventId}: ${(e as Error).message}`);
    }
  }

  /** Removes a calendar entry for an event that is being deleted. Never throws. */
  async removeRemote(googleEventId: string | null) {
    if (!googleEventId) return;
    try {
      const conn = await this.connection();
      if (!conn || !this.isConfigured()) return;
      const token = await this.accessToken(conn.refreshToken);
      const base = `${CAL_URL}/${encodeURIComponent(conn.calendarId)}/events`;
      await this.deleteRemote(base, { Authorization: `Bearer ${token}` }, googleEventId);
    } catch (e) {
      this.log.error(`Calendar delete failed for ${googleEventId}: ${(e as Error).message}`);
    }
  }

  /** Re-syncs every upcoming confirmed event (e.g. after connecting or changing user emails). */
  async resyncUpcoming() {
    const events = await this.prisma.event.findMany({
      where: { status: BookingStatus.CONFIRMED, eventDate: { gte: new Date(Date.now() - 24 * 3600_000) } },
      select: { id: true },
    });
    for (const e of events) await this.syncEvent(e.id);
    return events.length;
  }

  private async deleteRemote(base: string, headers: Record<string, string>, id: string) {
    try {
      await this.fetchJson(`${base}/${id}?sendUpdates=all`, { method: 'DELETE', headers });
    } catch (e) {
      if (!(e instanceof GoogleApiError) || (e.status !== 404 && e.status !== 410)) throw e;
    }
  }

  private async buildPayload(event: Event, organizerEmail: string) {
    const users = await this.prisma.user.findMany({ where: { email: { not: null } }, select: { email: true } });
    const emails = new Set<string>();
    for (const u of users) if (u.email) emails.add(u.email.toLowerCase());
    emails.delete(organizerEmail.toLowerCase()); // organizer is implicitly on the event

    const date = event.eventDate.toISOString().slice(0, 10);
    const start = `${date}T${event.ingressTime}:00`;
    const end = this.addHours(date, event.ingressTime, this.durationHours);
    const appUrl = this.config.get<string>('APP_URL');

    const description = [
      `Client: ${event.clientName}`,
      event.eventType && `Type: ${event.eventType}`,
      `Pax: ${event.pax}`,
      `Ingress: ${event.ingressTime}`,
      `Bar open: ${event.barOpenTime}`,
      event.contactName && `Contact: ${event.contactName}${event.contactPhone ? ` (${event.contactPhone})` : ''}`,
      event.notes && `Notes: ${event.notes}`,
      appUrl && `${appUrl.replace(/\/$/, '')}/events/${event.id}`,
    ]
      .filter(Boolean)
      .join('\n');

    return {
      summary: `Deck14: ${event.clientName} (${event.pax} pax)`,
      location: event.venue || undefined,
      description,
      start: { dateTime: start, timeZone: this.timeZone },
      end: { dateTime: end, timeZone: this.timeZone },
      attendees: [...emails].map((email) => ({ email })),
      reminders: { useDefault: false, overrides: REMINDERS },
    };
  }

  /** Naive local datetime arithmetic (no DST concerns for a plain wall-clock offset). */
  private addHours(date: string, time: string, hours: number) {
    const d = new Date(`${date}T${time}:00Z`);
    d.setUTCHours(d.getUTCHours() + hours);
    return d.toISOString().slice(0, 19);
  }
}
