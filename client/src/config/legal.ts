// src/config/legal.ts — product/legal decisions used by the Privacy and Terms pages.
//
// Every null here is a decision that has NOT been made yet. The pages render it
// as a highlighted "[To be decided: ...]" marker, so nothing is guessed and an
// unfinished policy is obvious on the page. Fill these in before going public.
export type Localized = { en: string; he: string };

export interface LegalConfig {
  /** Who runs the service (person or company), as it should appear in the policy. */
  operator: string | null;
  /** Address for privacy requests, account deletion and questions. */
  contactEmail: string | null;
  /** Date of the current version of both documents, e.g. "2027-01-01". */
  lastUpdated: Localized | null;
  /** How long accounts, photos and face data of members are kept. */
  retention: Localized | null;
  /** Minimum age to create an account. */
  minAge: Localized | null;
  /** Governing law / jurisdiction for the Terms. */
  governingLaw: Localized | null;
  /** Free and paid plans, prices. */
  pricing: Localized | null;
}

export const LEGAL: LegalConfig = {
  operator: 'FaceO',
  contactEmail: 'faceo.photos.app@gmail.com',
  lastUpdated: { en: 'December 22, 2026', he: '22 בדצמבר 2026' },
  retention: { en: 'kept for 3 months.', he: 'נשמרים 3 חודשים.' },
  minAge: { en: 'there is no minimum age.', he: 'אין גיל מינימלי.' },
  governingLaw: {
    en: 'These terms are governed by the laws of the State of Israel, and the competent courts in Israel have exclusive jurisdiction.',
    he: 'על התנאים חלים דיני מדינת ישראל, וסמכות השיפוט הבלעדית נתונה לבתי המשפט המוסמכים בישראל.',
  },
  // Free for now (config/billing.ts). Real prices go here when billing starts.
  pricing: {
    en: 'FaceO is currently free, with no limit on photos or members. If paid plans are added, we will announce them in advance, and payment is charged only for a plan that is explicitly chosen.',
    he: 'FaceO ניתן כרגע בחינם, בלי הגבלה על מספר התמונות או המשתתפים. אם יתווספו מסלולים בתשלום, נודיע על כך מראש, ותשלום ייגבה רק על מסלול שנבחר במפורש.',
  },
};

/**
 * Version of the Terms + Privacy text a new account agrees to. Stored in the
 * user's auth metadata at sign-up. Bump it when either document changes in
 * substance.
 */
export const LEGAL_VERSION = '2026-12-22';
