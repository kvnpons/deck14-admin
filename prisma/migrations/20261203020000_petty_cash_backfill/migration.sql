-- Legacy PETTY_CASH rows were disbursements to a named employee. Convert those whose
-- name matches a user into assignments; unmatched rows stay PETTY_CASH (legacy).
UPDATE "Transaction" t
SET "type" = 'PETTY_CASH_ASSIGN', "userId" = u."id", "employeeName" = NULL
FROM "User" u
WHERE t."type" = 'PETTY_CASH'
  AND lower(t."employeeName") = lower(u."username");
