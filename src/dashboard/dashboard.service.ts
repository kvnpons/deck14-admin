import { Injectable } from '@nestjs/common';
import { BookingStatus, Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface FundSummary {
  // Within the selected date range
  income: number;
  expense: number; // EXPENSE + petty cash spends charged to an event (matches the event P&L table)
  net: number; // income - EXPENSE - all petty cash spent (each peso counted once)
  loans: number; // loans given
  loanPayments: number;
  pettyAssigned: number;
  pettySpent: number;
  pettyReturned: number;
  withdrawn: number;
}

export interface UserPettyCash {
  userId: string;
  username: string;
  assigned: number;
  spent: number;
  returned: number; // unspent petty cash given back to the central fund
  balance: number; // assigned - spent - returned
  withdrawn: number; // central fund paid out to this user
  loanOutstanding: number; // loans - loan payments
}

/** The partners who own the business equally; used for the Total Funds ownership split. */
export const OWNERS = ['kevin', 'pauljohn'];

export interface FundSlice {
  label: string;
  value: number;
  group: 'central' | 'petty' | 'loan';
}

export interface FundBalances {
  // Current (all-time) balances, independent of the date range
  // income - expense - loans + loan payments - assigned petty cash + petty cash returns - withdrawals
  centralFund: number;
  withdrawnTotal: number;
  loansOutstanding: number; // all loans - all loan payments (incl. legacy name-only loans)
  totalFunds: number; // central fund + petty cash funds still held + outstanding loans
  ownerShare: number; // totalFunds / owners
  owners: string[];
  fundSlices: FundSlice[]; // positive components of totalFunds, for the pie chart
  pettyCashTotal: number; // sum of user petty cash balances
  users: UserPettyCash[];
}

export interface DateRange {
  from: Date;
  to: Date; // inclusive end of day
}

export interface EventPnL {
  id: string;
  clientName: string;
  eventDate: Date;
  status: BookingStatus;
  income: number;
  expense: number;
  net: number;
}

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getTopPendingBookings(limit = 10) {
    return this.prisma.event.findMany({
      where: { status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] } },
      orderBy: { eventDate: 'asc' },
      take: limit,
    });
  }

  private async sumByType(where: Prisma.TransactionWhereInput): Promise<Record<TransactionType, number>> {
    const grouped = await this.prisma.transaction.groupBy({
      by: ['type'],
      where,
      _sum: { amount: true },
    });
    const totals = Object.fromEntries(
      Object.values(TransactionType).map((t) => [t, 0]),
    ) as Record<TransactionType, number>;
    for (const row of grouped) totals[row.type] = Number(row._sum.amount ?? 0);
    return totals;
  }

  async getFundSummary(range: DateRange): Promise<FundSummary> {
    const where = { occurredAt: { gte: range.from, lte: range.to } };
    const [t, linked] = await Promise.all([
      this.sumByType(where),
      this.prisma.transaction.aggregate({
        where: { ...where, type: TransactionType.PETTY_CASH_EXPENSE, eventId: { not: null } },
        _sum: { amount: true },
      }),
    ]);
    const round = (n: number) => Math.round(n * 100) / 100;
    return {
      income: t.INCOME,
      expense: round(t.EXPENSE + Number(linked._sum.amount ?? 0)),
      net: round(t.INCOME - t.EXPENSE - t.PETTY_CASH_EXPENSE),
      loans: t.LOAN,
      loanPayments: t.LOAN_PAYMENT,
      pettyAssigned: t.PETTY_CASH_ASSIGN,
      pettySpent: t.PETTY_CASH_EXPENSE,
      pettyReturned: t.PETTY_CASH_RETURN,
      withdrawn: t.WITHDRAWAL,
    };
  }

  /** Central fund = money not assigned to anyone; petty cash fund = money assigned to a user. */
  async getFundBalances(): Promise<FundBalances> {
    const [t, perUser, users] = await Promise.all([
      this.sumByType({}),
      this.prisma.transaction.groupBy({
        by: ['userId', 'type'],
        where: {
          userId: { not: null },
          type: {
            in: [
              TransactionType.PETTY_CASH_ASSIGN,
              TransactionType.PETTY_CASH_EXPENSE,
              TransactionType.PETTY_CASH_RETURN,
              TransactionType.WITHDRAWAL,
              TransactionType.LOAN,
              TransactionType.LOAN_PAYMENT,
            ],
          },
        },
        _sum: { amount: true },
      }),
      this.prisma.user.findMany({ orderBy: { username: 'asc' }, select: { id: true, username: true } }),
    ]);

    const blank = () => ({ assigned: 0, spent: 0, returned: 0, withdrawn: 0, loaned: 0, loanPaid: 0 });
    const byUser = new Map<string, ReturnType<typeof blank>>();
    for (const r of perUser) {
      const e = byUser.get(r.userId!) || blank();
      const v = Number(r._sum.amount ?? 0);
      if (r.type === TransactionType.PETTY_CASH_ASSIGN) e.assigned = v;
      else if (r.type === TransactionType.PETTY_CASH_EXPENSE) e.spent = v;
      else if (r.type === TransactionType.PETTY_CASH_RETURN) e.returned = v;
      else if (r.type === TransactionType.WITHDRAWAL) e.withdrawn = v;
      else if (r.type === TransactionType.LOAN) e.loaned = v;
      else e.loanPaid = v;
      byUser.set(r.userId!, e);
    }

    const round = (n: number) => Math.round(n * 100) / 100;
    const rows = users.map((u) => {
      const e = byUser.get(u.id) || blank();
      return {
        userId: u.id,
        username: u.username,
        assigned: e.assigned,
        spent: e.spent,
        returned: e.returned,
        balance: round(e.assigned - e.spent - e.returned),
        withdrawn: e.withdrawn,
        loanOutstanding: round(e.loaned - e.loanPaid),
      };
    });

    // Legacy PETTY_CASH rows (unmatched to a user) still left the central fund.
    const centralFund = round(
      t.INCOME -
        t.EXPENSE -
        t.LOAN +
        t.LOAN_PAYMENT -
        t.PETTY_CASH -
        t.PETTY_CASH_ASSIGN +
        t.PETTY_CASH_RETURN -
        t.WITHDRAWAL,
    );
    const loansOutstanding = round(t.LOAN - t.LOAN_PAYMENT);
    const pettyCashTotal = round(rows.reduce((a, r) => a + r.balance, 0));
    const totalFunds = round(centralFund + pettyCashTotal + loansOutstanding);

    // Who holds what: central fund, each user's petty cash, each borrower's loan (+ legacy name-only loans).
    const assignedLoans = round(rows.reduce((a, r) => a + r.loanOutstanding, 0));
    const fundSlices: FundSlice[] = [
      { label: 'Central fund', value: centralFund, group: 'central' as const },
      ...rows.map((r) => ({ label: `Petty cash · ${r.username}`, value: r.balance, group: 'petty' as const })),
      ...rows.map((r) => ({ label: `Loan · ${r.username}`, value: r.loanOutstanding, group: 'loan' as const })),
      { label: 'Loan · unassigned', value: round(loansOutstanding - assignedLoans), group: 'loan' as const },
    ].filter((s) => s.value > 0); // a pie can't show zero or negative slices
    return {
      fundSlices,
      centralFund,
      loansOutstanding,
      totalFunds,
      ownerShare: round(totalFunds / OWNERS.length),
      owners: OWNERS,
      withdrawnTotal: round(rows.reduce((a, r) => a + r.withdrawn, 0)),
      pettyCashTotal,
      users: rows,
    };
  }

  async getEventsPnL(range: DateRange): Promise<{ rows: EventPnL[]; totals: { income: number; expense: number; net: number } }> {
    const [events, grouped] = await Promise.all([
      this.prisma.event.findMany({
        where: { eventDate: { gte: range.from, lte: range.to } },
        orderBy: { eventDate: 'desc' },
      }),
      this.prisma.transaction.groupBy({
        by: ['eventId', 'type'],
        where: {
          eventId: { not: null },
          event: { is: { eventDate: { gte: range.from, lte: range.to } } },
          type: { in: [TransactionType.INCOME, TransactionType.EXPENSE, TransactionType.PETTY_CASH_EXPENSE] },
        },
        _sum: { amount: true },
      }),
    ]);

    const sums = new Map<string, { income: number; expense: number }>();
    for (const g of grouped) {
      const e = sums.get(g.eventId) || { income: 0, expense: 0 };
      const v = Number(g._sum.amount ?? 0);
      if (g.type === TransactionType.INCOME) e.income = v;
      else e.expense += v; // EXPENSE + event-linked PETTY_CASH_EXPENSE
      sums.set(g.eventId, e);
    }

    const rows = events.map((e) => {
      const { income, expense } = sums.get(e.id) || { income: 0, expense: 0 };
      return {
        id: e.id,
        clientName: e.clientName,
        eventDate: e.eventDate,
        status: e.status,
        income,
        expense,
        net: Math.round((income - expense) * 100) / 100,
      };
    });

    const income = rows.reduce((a, r) => a + r.income, 0);
    const expense = rows.reduce((a, r) => a + r.expense, 0);
    return { rows, totals: { income, expense, net: Math.round((income - expense) * 100) / 100 } };
  }
}
