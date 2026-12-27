-- Transactions are recorded only by the actions that move money (admissions, Finance payments),
-- never entered by hand on the Transactions page, so its command receipts are not needed.
DROP TABLE transaction_commands;
