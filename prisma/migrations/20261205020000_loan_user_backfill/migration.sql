-- Loans are now assigned to a user. Convert legacy loans whose employee name matches a
-- username; unmatched rows keep their employeeName and still count against the central fund.
UPDATE "Transaction" t
SET "userId" = u."id", "employeeName" = NULL
FROM "User" u
WHERE t."type" = 'LOAN'
  AND t."userId" IS NULL
  AND lower(t."employeeName") = lower(u."username");
