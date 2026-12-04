import type { Queryable } from './db';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  disabled: boolean;
  created_at: Date;
  last_login_at: Date | null;
}

export class EmailTakenError extends Error {
  constructor() {
    super('An account with that email already exists.');
    this.name = 'EmailTakenError';
  }
}

export async function createUser(db: Queryable, id: string, email: string, passwordHash: string): Promise<void> {
  try {
    await db.query('insert into users (id, email, password_hash) values ($1, $2, $3)', [id, email, passwordHash]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new EmailTakenError();
    throw e;
  }
}

export const findUserByEmail = async (db: Queryable, email: string): Promise<UserRow | null> =>
  (await db.query<UserRow>('select * from users where email = $1', [email])).rows[0] ?? null;

export const findUserById = async (db: Queryable, id: string): Promise<UserRow | null> =>
  (await db.query<UserRow>('select * from users where id = $1', [id])).rows[0] ?? null;

export const setPasswordHash = (db: Queryable, id: string, hash: string) => db.query('update users set password_hash = $2 where id = $1', [id, hash]);
export const touchLogin = (db: Queryable, id: string) => db.query('update users set last_login_at = now() where id = $1', [id]);
export const setDisabled = (db: Queryable, id: string, disabled: boolean) => db.query('update users set disabled = $2 where id = $1', [id, disabled]);
export const deleteUserRow = (db: Queryable, id: string) => db.query('delete from users where id = $1', [id]); // sessions and usage cascade
export const listUsers = async (db: Queryable): Promise<Array<Pick<UserRow, 'id' | 'email' | 'disabled' | 'created_at' | 'last_login_at'>>> =>
  (await db.query<UserRow>('select id, email, disabled, created_at, last_login_at from users order by created_at')).rows;
