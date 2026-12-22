// src/config/billing.ts — is paid usage switched on?
//
// FaceO is free for now. The groundwork for paid "event passes" is already in
// the database (supabase/migrations/20261210030000_plans.sql): a plans table,
// groups.plan_id / plan_expires_at, and triggers that enforce each plan's
// photo/member caps. Today the only plan, 'free', has no caps.
//
// While this is false the UI shows no plans, prices or upgrade links, only the
// group's usage. To start charging:
//   1. add paid rows to public.plans (and caps on 'free' if wanted);
//   2. set groups.plan_id from a trusted server (payment webhook, service role);
//   3. fill LEGAL.pricing with the real prices and bump LEGAL_VERSION;
//   4. flip this to true.
export const BILLING_ENABLED = false;
