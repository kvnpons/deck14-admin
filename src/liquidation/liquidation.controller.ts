import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Render,
  Req,
  Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { TransactionType } from '@prisma/client';
import { LiquidationService } from './liquidation.service';
import { CreateTransactionDto, RECORDABLE_TYPES } from './dto/transaction.dto';

/** Only allow redirecting back to an event page (no open redirects). */
const safeRedirect = (v?: string) => (v && /^\/events\/[\w-]+$/.test(v) ? v : '');

@Controller('liquidation')
export class LiquidationController {
  constructor(private readonly liquidation: LiquidationService) {}

  @Get()
  @Render('liquidation/index')
  async index(@Query('type') type?: TransactionType, @Query('eventId') eventId?: string) {
    const [transactions, ledger, events] = await Promise.all([
      this.liquidation.listTransactions({ type, eventId: eventId || undefined }),
      this.liquidation.loanBook(),
      this.liquidation.listEventsForSelect(),
    ]);
    return {
      title: 'Liquidation',
      transactions,
      ledger,
      typeFilter: type || '',
      eventFilter: eventId || '',
      events,
      transactionTypes: Object.values(TransactionType),
    };
  }

  @Get('loans')
  @Render('liquidation/loans')
  async loans() {
    const borrowers = await this.liquidation.loanBook();
    const sum = (f: (b: (typeof borrowers)[number]) => number) =>
      Math.round(borrowers.reduce((a, b) => a + f(b), 0) * 100) / 100;
    const totals = { loaned: sum((b) => b.loaned), paid: sum((b) => b.paid), outstanding: sum((b) => b.outstanding) };
    const chart = borrowers.filter((b) => b.outstanding > 0).map((b) => ({ label: b.name, value: b.outstanding }));
    return {
      title: 'Loan balances',
      borrowers: borrowers.map((b) => ({
        ...b,
        entries: [...b.entries].reverse(), // newest first
        share: b.outstanding > 0 && totals.outstanding > 0 ? ((b.outstanding / totals.outstanding) * 100).toFixed(1) : '',
      })),
      totals,
      hasChart: chart.length > 0,
      chartData: JSON.stringify(chart).replace(/</g, '\\u003c'),
    };
  }

  @Get('new')
  @Render('liquidation/new')
  async newPage(
    @Query('type') type?: TransactionType,
    @Query('eventId') eventId?: string,
    @Query('redirectTo') redirectTo?: string,
    @Query('userId') userId?: string,
  ) {
    const [events, users] = await Promise.all([
      this.liquidation.listEventsForSelect(),
      this.liquidation.listUsersForSelect(),
    ]);
    return {
      title: 'Record transaction',
      events,
      transactionTypes: RECORDABLE_TYPES,
      users,
      selectedType: type || TransactionType.INCOME,
      selectedEventId: eventId || '',
      selectedUserId: userId || '',
      redirectTo: safeRedirect(redirectTo),
    };
  }

  @Get(':id/edit')
  @Render('liquidation/new')
  async editPage(@Param('id') id: string, @Query('redirectTo') redirectTo?: string) {
    const [txn, events, users] = await Promise.all([
      this.liquidation.findOrThrow(id),
      this.liquidation.listEventsForSelect(),
      this.liquidation.listUsersForSelect(),
    ]);
    // Legacy PETTY_CASH rows are read-only history (the UI hides their Edit link).
    if (!(RECORDABLE_TYPES as TransactionType[]).includes(txn.type)) {
      throw new BadRequestException('This legacy transaction type cannot be edited.');
    }
    return {
      title: 'Edit transaction',
      isEdit: true,
      redirectTo: safeRedirect(redirectTo),
      txn,
      events,
      users,
      transactionTypes: RECORDABLE_TYPES,
      selectedType: txn.type,
      selectedEventId: txn.eventId || '',
      selectedUserId: txn.userId || '',
    };
  }

  @Post(':id')
  async update(
    @Param('id') id: string,
    @Body() dto: CreateTransactionDto,
    @Body('redirectTo') redirectTo: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.liquidation.update(id, dto);
    (req as any).flash('success', 'Transaction updated.');
    return res.redirect(safeRedirect(redirectTo) || '/liquidation');
  }

  @Post()
  async create(
    @Body() dto: CreateTransactionDto,
    @Body('redirectTo') redirectTo: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.liquidation.create(dto);
    (req as any).flash('success', 'Transaction recorded.');
    return res.redirect(safeRedirect(redirectTo) || '/liquidation');
  }

  @Post(':id/delete')
  async remove(
    @Param('id') id: string,
    @Body('redirectTo') redirectTo: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.liquidation.remove(id);
    (req as any).flash('success', 'Transaction removed.');
    return res.redirect(safeRedirect(redirectTo) || '/liquidation');
  }
}
