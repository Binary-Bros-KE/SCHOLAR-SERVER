-- Fees paid at admission are posted to Finance like any other payment, so each payment method
-- says which Finance account the money lands in. Existing methods are set from their names.
ALTER TABLE payment_methods
  ADD COLUMN finance_account TEXT NOT NULL DEFAULT 'bank' CHECK (finance_account IN ('cash','bank','mobile_money'));
UPDATE payment_methods SET finance_account='cash' WHERE lower(name) LIKE 'cash%';
UPDATE payment_methods SET finance_account='mobile_money' WHERE lower(name) LIKE '%m-pesa%' OR lower(name) LIKE '%mpesa%';
