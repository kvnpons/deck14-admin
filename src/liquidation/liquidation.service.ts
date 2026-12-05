import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TransactionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTransactionDto } from './dto/transaction.dto';

export interface BorrowerLedger {
  name: string;
  legacy: boolean; // true for old loans recorded against a free-text name (no user)
  loaned: number;
  paid: number;
  outstanding: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

@Injectable()
export class LiquidationService {
  constructor(private readonly prisma: PrismaService) {}

  listTransactions(filter: { type?: TransactionType; eventId?: string } = {}) {
    return this.prisma.transaction.findMany({
      where: {
        ...(filter.type && { type: filter.type }),
        ...(filter.eventId && { eventId: filter.eventId }),
      },
      orderBy: { occurredAt: 'desc' },
      include: { event: true, user: { select: { username: true } } },
    });
  }

  listEventsForSelect() {
    return this.prisma.event.findMany({
      orderBy: { eventDate: 'desc' },
      select: { id: true, clientName: true, eventDate: true, status: true },
    });
  }

  listUsersForSelect() {
    return this.prisma.user.findMany({
      orderBy: { username: 'asc' },
      select: { id: true, username: true },
    });
  }

  /** Validates references and maps the DTO to row data (shared by create and update). */
  private async toData(dto: CreateTransactionDto, excludeId?: string) {
    const eventOnly =
      dto.type === TransactionType.INCOME || dto.type === TransactionType.EXPENSE;
    const userBound =
      dto.type === TransactionType.LOAN ||
      dto.type === TransactionType.LOAN_PAYMENT ||
      dto.type === TransactionType.PETTY_CASH_ASSIGN ||
      dto.type === TransactionType.PETTY_CASH_EXPENSE ||
      dto.type === TransactionType.PETTY_CASH_RETURN ||
      dto.type === TransactionType.WITHDRAWAL;

    // Petty cash spends may optionally be charged to an event.
    const pettyEventId = dto.type === TransactionType.PETTY_CASH_EXPENSE ? dto.eventId || null : null;

    if (eventOnly || pettyEventId) {
      const event = await this.prisma.event.findUnique({ where: { id: dto.eventId } });
      if (!event) throw new BadRequestException('Selected event does not exist');
    }

    if (userBound) {
      const user = await this.prisma.user.findUnique({ where: { id: dto.userId } });
      if (!user) throw new BadRequestException('Selected user does not exist');
    }

    // Repayments and returns can't exceed what the user actually owes / holds.
    if (dto.type === TransactionType.LOAN_PAYMENT || dto.type === TransactionType.PETTY_CASH_RETURN) {
      const pos = await this.userPosition(dto.userId!, excludeId);
      const isLoan = dto.type === TransactionType.LOAN_PAYMENT;
      const limit = isLoan ? pos.loanOutstanding : pos.pettyBalance;
      if (dto.amount > limit + 0.005) {
        throw new BadRequestException(
          `${isLoan ? 'Payment' : 'Return'} of ${dto.amount.toFixed(2)} exceeds the user's ${
            isLoan ? 'outstanding loan' : 'petty cash balance'
          } of ${Math.max(0, limit).toFixed(2)}.`,
        );
      }
    }

    return {
      type: dto.type,
      amount: dto.amount,
      description: dto.description,
      eventId: eventOnly ? dto.eventId! : pettyEventId,
      employeeName: null,
      userId: userBound ? dto.userId! : null,
    };
  }

  async create(dto: CreateTransactionDto) {
    const data = await this.toData(dto);
    return this.prisma.transaction.create({
      data: { ...data, occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : new Date() },
    });
  }

  findOrThrow(id: string) {
    return this.prisma.transaction.findUnique({ where: { id } }).then((t) => {
      if (!t) throw new NotFoundException('Transaction not found');
      return t;
    });
  }

  async update(id: string, dto: CreateTransactionDto) {
    const existing = await this.findOrThrow(id);
    const data = await this.toData(dto, id);
    return this.prisma.transaction.update({
      where: { id },
      // Leaving the date blank keeps the original one.
      data: { ...data, occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : existing.occurredAt },
    });
  }

  remove(id: string) {
    return this.prisma.transaction.delete({ where: { id } });
  }

  /** A user's current loan and petty cash position, optionally ignoring one transaction (when editing it). */
  private async userPosition(userId: string, excludeId?: string) {
    const rows = await this.prisma.transaction.groupBy({
      by: ['type'],
      where: {
        userId,
        ...(excludeId && { id: { not: excludeId } }),
        type: {
          in: [
            TransactionType.LOAN,
            TransactionType.LOAN_PAYMENT,
            TransactionType.PETTY_CASH_ASSIGN,
            TransactionType.PETTY_CASH_EXPENSE,
            TransactionType.PETTY_CASH_RETURN,
          ],
        },
      },
      _sum: { amount: true },
    });
    const t = (type: TransactionType) => Number(rows.find((r) => r.type === type)?._sum.amount ?? 0);
    return {
      loanOutstanding: round(t(TransactionType.LOAN) - t(TransactionType.LOAN_PAYMENT)),
      pettyBalance: round(
        t(TransactionType.PETTY_CASH_ASSIGN) - t(TransactionType.PETTY_CASH_EXPENSE) - t(TransactionType.PETTY_CASH_RETURN),
      ),
    };
  }

  /** Loans, repayments and outstanding balance per borrower. Petty cash funds are on the dashboard. */
  async borrowerLedger(): Promise<BorrowerLedger[]> {
    const [byUser, legacy, users] = await Promise.all([
      this.prisma.transaction.groupBy({
        by: ['userId', 'type'],
        where: { userId: { not: null }, type: { in: [TransactionType.LOAN, TransactionType.LOAN_PAYMENT] } },
        _sum: { amount: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['employeeName'],
        where: { type: TransactionType.LOAN, userId: null, employeeName: { not: null } },
        _sum: { amount: true },
      }),
      this.prisma.user.findMany({ select: { id: true, username: true } }),
    ]);

    const names = new Map(users.map((u) => [u.id, u.username]));
    const acc = new Map<string, { loaned: number; paid: number }>();
    for (const r of byUser) {
      const e = acc.get(r.userId!) || { loaned: 0, paid: 0 };
      const v = Number(r._sum.amount ?? 0);
      if (r.type === TransactionType.LOAN) e.loaned = v;
      else e.paid = v;
      acc.set(r.userId!, e);
    }
    const rows: BorrowerLedger[] = [...acc.entries()].map(([id, e]) => ({
      name: names.get(id) || 'Unknown user',
      legacy: false,
      loaned: e.loaned,
      paid: e.paid,
      outstanding: round(e.loaned - e.paid),
    }));
    for (const l of legacy) {
      const loaned = Number(l._sum.amount ?? 0);
      rows.push({ name: l.employeeName!, legacy: true, loaned, paid: 0, outstanding: loaned });
    }
    return rows.sort((a, b) => b.outstanding - a.outstanding);
  }
}
