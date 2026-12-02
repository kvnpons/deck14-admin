-- AlterEnum
ALTER TYPE "TransactionType" ADD VALUE 'PETTY_CASH_ASSIGN';
ALTER TYPE "TransactionType" ADD VALUE 'PETTY_CASH_EXPENSE';

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "userId" TEXT;

-- CreateIndex
CREATE INDEX "Transaction_userId_idx" ON "Transaction"("userId");

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
