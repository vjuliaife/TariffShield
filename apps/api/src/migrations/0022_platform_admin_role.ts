import type { PoolClient } from 'pg';

// #559 — the users.role column carries an inline CHECK constraint created in
// 0001_initial_schema.ts that only permitted 'importer' and 'surety_admin'.
// (0013_tickets_notification_prefs_broker_role.ts assumed there was no such
// constraint when it added the 'broker' role, but the constraint does exist —
// it simply never fired because no broker row had been inserted yet.)
//
// The platform_admin role (and the already-declared broker role) therefore need
// the constraint relaxed before a user with either value can be created.
// Postgres auto-names an inline column CHECK "<table>_<column>_check", so the
// constraint to replace is users_role_check.
export const up = async (client: PoolClient): Promise<void> => {
  await client.query(`
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('importer', 'surety_admin', 'broker', 'platform_admin'));
  `);
};

export const down = async (client: PoolClient): Promise<void> => {
  await client.query(`
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('importer', 'surety_admin'));
  `);
};
