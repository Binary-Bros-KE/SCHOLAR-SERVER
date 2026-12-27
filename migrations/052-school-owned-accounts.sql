-- Every account belongs to exactly one institution. The same email can exist in several
-- institutions as unrelated accounts with their own passwords; only platform operators have no
-- institution (school_id NULL) and they hold no memberships.
ALTER TABLE users ADD COLUMN school_id UUID REFERENCES schools(id);
ALTER TABLE users DROP CONSTRAINT users_email_key;

-- Split any account that was linked to several institutions: it keeps its first one (the one it
-- owns, if any), and each other institution gets a copy with the same email, name and password.
-- Rows of that institution that point at the account are moved to the copy. Operators keep no
-- institution, so every membership they had moves to a copy. Nothing is split in a database
-- where no account is shared; one that is needs a superuser to run this once (FK checks are
-- switched off while the rows move and re-checked by the constraints added below).
DO $$
DECLARE
  u RECORD;
  m RECORD;
  col RECORD;
  copy UUID;
  kept BOOLEAN;
  split BOOLEAN;
BEGIN
  split := EXISTS (
    SELECT 1 FROM memberships x LEFT JOIN platform_operators o ON o.user_id = x.user_id
    GROUP BY x.user_id HAVING count(*) > 1 OR bool_or(o.user_id IS NOT NULL)
  );
  IF split THEN
    PERFORM set_config('session_replication_role', 'replica', true);
  END IF;
  FOR u IN
    SELECT us.*, EXISTS (SELECT 1 FROM platform_operators o WHERE o.user_id = us.id) AS operator
    FROM users us WHERE EXISTS (SELECT 1 FROM memberships x WHERE x.user_id = us.id)
  LOOP
    kept := u.operator;
    FOR m IN
      SELECT school_id FROM memberships WHERE user_id = u.id
      ORDER BY (role = 'owner') DESC, school_id
    LOOP
      IF NOT kept THEN
        UPDATE users SET school_id = m.school_id WHERE id = u.id;
        kept := true;
        CONTINUE;
      END IF;
      copy := gen_random_uuid();
      INSERT INTO users(id, email, name, password_hash, created_at, school_id)
      VALUES (copy, u.email, u.name, u.password_hash, u.created_at, m.school_id);
      -- Columns in institution tables that point at an account, directly or through memberships.
      FOR col IN
        SELECT DISTINCT t.relname AS tab, a.attname AS col
        FROM pg_constraint k
        JOIN pg_class t ON t.oid = k.conrelid
        JOIN LATERAL unnest(k.conkey, k.confkey) AS p(own, ref) ON true
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = p.own
        JOIN pg_attribute r ON r.attrelid = k.confrelid AND r.attnum = p.ref
        WHERE k.contype = 'f'
          AND ((k.confrelid = 'users'::regclass AND r.attname = 'id')
            OR (k.confrelid = 'memberships'::regclass AND r.attname = 'user_id'))
          AND EXISTS (SELECT 1 FROM pg_attribute s WHERE s.attrelid = k.conrelid
            AND s.attname = 'school_id' AND NOT s.attisdropped)
      LOOP
        EXECUTE format('UPDATE %I SET %I = $1 WHERE %I = $2 AND school_id = $3',
          col.tab, col.col, col.col) USING copy, u.id, m.school_id;
      END LOOP;
    END LOOP;
  END LOOP;
  IF split THEN
    PERFORM set_config('session_replication_role', 'origin', true);
  END IF;
END $$;

CREATE UNIQUE INDEX users_school_email ON users(school_id, email) WHERE school_id IS NOT NULL;
CREATE UNIQUE INDEX users_operator_email ON users(email) WHERE school_id IS NULL;
ALTER TABLE users ADD CONSTRAINT users_id_school UNIQUE (id, school_id);
-- A membership can only link an account to the institution that account belongs to.
ALTER TABLE memberships ADD CONSTRAINT memberships_account_school
  FOREIGN KEY (user_id, school_id) REFERENCES users(id, school_id);
