// src/lib/passwordStrength.ts — a small, dependency-free strength estimate.
//
// Only MIN_PASSWORD is a rule (the form blocks shorter passwords); the rest
// is advice. Not a security control: Supabase Auth enforces its own policy.
import { MIN_PASSWORD } from '@/lib/validate';

export type Strength = 0 | 1 | 2 | 3 | 4; // empty, weak, fair, good, strong

const COMMON = ['password', 'passw0rd', '12345678', '123456789', '1234567890', 'qwerty', 'qwertyui', '11111111', 'abcd1234', 'iloveyou', 'faceo'];

export interface PasswordChecks {
  length: boolean;
  mixed: boolean; // letters and numbers
  long: boolean; // 12+
  notPersonal: boolean; // not the email name / a very common password
}

export function passwordChecks(password: string, email = ''): PasswordChecks {
  const lower = password.toLowerCase();
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  return {
    length: password.length >= MIN_PASSWORD,
    mixed: /[a-zA-Z֐-׿]/.test(password) && /\d/.test(password),
    long: password.length >= 12,
    notPersonal: !COMMON.some((c) => lower.includes(c)) && !(local.length >= 3 && lower.includes(local)),
  };
}

export function passwordStrength(password: string, email = ''): Strength {
  if (!password) return 0;
  const c = passwordChecks(password, email);
  if (!c.length || !c.notPersonal) return 1;
  let score = 2;
  if (c.mixed) score++;
  if (c.long || /[^a-zA-Z0-9֐-׿]/.test(password)) score++;
  return Math.min(4, score) as Strength;
}
