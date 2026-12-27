-- Accounts are created ready to use (staff and owners with a password, students on admission),
-- so staff/student invitations and owner activation handoffs no longer exist.
DROP TABLE invitations;
DROP TABLE platform_onboardings;
-- Undelivered activation tokens for those flows can never be redeemed.
DELETE FROM account_outbox WHERE kind IN ('owner-activation','staff-activation','student-activation');
ALTER TABLE account_outbox DROP CONSTRAINT account_outbox_kind_check;
ALTER TABLE account_outbox ADD CONSTRAINT account_outbox_kind_check CHECK (kind = 'password-recovery');
