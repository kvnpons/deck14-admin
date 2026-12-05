import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TransactionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTransactionDto } from './dto/transaction.dto';

export interface EmployeeLedger {
  employeeName: string;
  loans: number;
}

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
  private async toData(dto: CreateTransactionDto) {
    const eventOnly =
      dto.type === TransactionType.INCOME || dto.type === TransactionType.EXPENSE;
    const loan = dto.type === TransactionType.LOAN;
    const userBound =
      dto.type === TransactionType.PETTY_CASH_ASSIGN ||
      dto.type === TransactionType.PETTY_CASH_EXPENSE ||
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

    return {
      type: dto.type,
      amount: dto.amount,
      description: dto.description,
      eventId: eventOnly ? dto.eventId! : pettyEventId,
      employeeName: loan ? dto.employeeName! : null,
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
    const data = await this.toData(dto);
    return this.prisma.transaction.update({
      where: { id },
      // Leaving the date blank keeps the original one.
      data: { ...data, occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : existing.occurredAt },
    });
  }

  remove(id: string) {
    return this.prisma.transaction.delete({ where: { id } });
  }

  /** Outstanding loans per employee. Petty cash is tracked per user on the dashboard. */
  async employeeLedger(): Promise<EmployeeLedger[]> {
    const rows = await this.prisma.transaction.groupBy({
      by: ['employeeName'],
      where: { type: TransactionType.LOAN, employeeName: { not: null } },
      _sum: { amount: true },
    });
    return rows
      .map((r) => ({ employeeName: r.employeeName!, loans: Number(r._sum.amount ?? 0) }))
      .sort((a, b) => b.loans - a.loans);
  }
}
