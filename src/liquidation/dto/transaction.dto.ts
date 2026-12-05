import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';
import { TransactionType } from '@prisma/client';

const USER_TYPES = [
  TransactionType.LOAN,
  TransactionType.LOAN_PAYMENT,
  TransactionType.PETTY_CASH_ASSIGN,
  TransactionType.PETTY_CASH_RETURN,
  TransactionType.PETTY_CASH_EXPENSE,
  TransactionType.WITHDRAWAL,
] as string[];

/** Types that can be recorded from the UI (legacy PETTY_CASH is read-only history). */
export const RECORDABLE_TYPES = [
  TransactionType.INCOME,
  TransactionType.EXPENSE,
  TransactionType.LOAN,
  TransactionType.LOAN_PAYMENT,
  TransactionType.PETTY_CASH_ASSIGN,
  TransactionType.PETTY_CASH_EXPENSE,
  TransactionType.PETTY_CASH_RETURN,
  TransactionType.WITHDRAWAL,
];

export class CreateTransactionDto {
  @IsIn(RECORDABLE_TYPES)
  type!: TransactionType;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsString()
  @IsNotEmpty()
  description!: string;

  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsOptional()
  @IsDateString()
  occurredAt?: string;

  // Required for INCOME/EXPENSE; optional for PETTY_CASH_EXPENSE (charges the spend to that event).
  @ValidateIf(
    (o) =>
      o.type === TransactionType.INCOME ||
      o.type === TransactionType.EXPENSE ||
      (o.type === TransactionType.PETTY_CASH_EXPENSE && !!o.eventId),
  )
  @IsString()
  @IsNotEmpty({ message: 'Income/expense must be tied to an event' })
  eventId?: string;

  // Required for loans, loan payments, petty cash assignment / expense / return and withdrawals
  @ValidateIf((o) => USER_TYPES.includes(o.type))
  @IsString()
  @IsNotEmpty({ message: 'Select a user' })
  userId?: string;
}
