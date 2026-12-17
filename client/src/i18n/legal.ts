// src/i18n/legal.ts — Privacy Policy and Terms of Use, in every language.
//
// Describes what the code actually does (see the migrations and worker/README).
// {operator}, {contactEmail}, {retention}, {minAge}, {governingLaw} and
// {pricing} come from src/config/legal.ts; undecided ones are shown as a
// highlighted "to be decided" marker. Face-data wording must stay consistent
// with face.consentPoints in en.ts / he.ts.
import type { Lang } from '@/i18n/I18nProvider';

/** A paragraph, or a bullet list. */
export type LegalBlock = string | string[];
export interface LegalSection {
  title: string;
  body: LegalBlock[];
}
export interface LegalDoc {
  title: string;
  intro: string;
  sections: LegalSection[];
}

const privacyEn: LegalDoc = {
  title: 'Privacy Policy',
  intro:
    'FaceO lets people share event photos and, if they choose, find the photos they appear in using face recognition. This policy explains what we store, who can see it, and how to remove it. FaceO is operated by {operator}.',
  sections: [
    {
      title: 'What we store',
      body: [
        [
          'Account: your e-mail address, name, and optionally a phone number and profile picture. If you sign in with Google, we receive your name and e-mail address from Google.',
          'Guest access: if you open an invite link without an account, we create a guest account with no e-mail address. You may give a name.',
          'Photos: the files you upload (or import from Google Drive), stored as uploaded, together with basic details such as size, dimensions and the time the photo was taken. Files can contain embedded information added by the camera, such as location.',
          'Groups: the groups and events you create or join, and who uploaded what.',
        ],
      ],
    },
    {
      title: 'Face recognition',
      body: [
        'Face recognition is how FaceO groups photos by person. It involves biometric data, so it works like this:',
        [
          'Every uploaded photo is scanned on our server. For each face found, a numeric face signature is stored so that photos of the same person can be grouped (for example "Guest 3"), including people who do not have an account. These signatures are never shown to anyone and cannot be downloaded.',
          'Your personal face profile is created only after you give explicit consent and take a selfie. Selfies are deleted right after processing; only a numeric face signature is kept. Only you can access it.',
          'Faces you confirm as yourself in photos are also used to recognise you better.',
          'You can withdraw consent at any time in your profile: your face profile is deleted immediately. Faces already linked to you in photos stay linked until you remove them.',
          'In any photo you can choose "Hide me from this photo" or "That\'s not me" to remove yourself from it.',
        ],
      ],
    },
    {
      title: 'Who can see what',
      body: [
        [
          'Everyone in a group, including guests who joined from the invite link, can see and download every photo in that group.',
          'Members with an account also see who was recognised in each photo. Guests see only themselves.',
          'Anyone with a group\'s invite link can join it. Group admins can reset the link.',
          'Photo files are stored at long, hard-to-guess addresses. Anyone who has a photo\'s address can open it, so share them only with people you trust.',
        ],
      ],
    },
    {
      title: 'Service providers',
      body: [
        'We use these providers to run FaceO. They process data only on our behalf:',
        [
          'Supabase: accounts and database.',
          'Cloudflare: photo storage (R2), website hosting, and bot protection (Turnstile).',
          'Modal: the server that runs face recognition.',
          'Google: only if you sign in with Google or import photos from Google Drive.',
        ],
      ],
    },
    {
      title: 'How long we keep data',
      body: [
        [
          'Guest accounts that are not saved as a real account are deleted after 30 days. Their faces in photos go back to being an unnamed guest.',
          'Deleting a photo or a group deletes the files and the face data that belong to them.',
          'Members\' accounts, photos and face data: {retention}',
        ],
      ],
    },
    {
      title: 'Your choices and rights',
      body: [
        [
          'Change your name, phone and picture in your profile.',
          'Withdraw face recognition consent in your profile at any time.',
          'Remove yourself from any photo with "Hide me from this photo".',
          'To get a copy of your data or to delete your account, write to {contactEmail}.',
        ],
      ],
    },
    {
      title: 'Children',
      body: ['Minimum age to create an account: {minAge}'],
    },
    {
      title: 'Contact',
      body: ['Questions or requests about privacy: {contactEmail}'],
    },
  ],
};

const privacyHe: LegalDoc = {
  title: 'מדיניות פרטיות',
  intro:
    'FaceO מאפשר לשתף תמונות מאירועים, ולמי שבוחר בכך, למצוא את התמונות שבהן הוא מופיע באמצעות זיהוי פנים. המדיניות הזו מסבירה מה נשמר, מי רואה מה ואיך מוחקים. מפעיל השירות: {operator}.',
  sections: [
    {
      title: 'מה נשמר',
      body: [
        [
          'חשבון: כתובת אימייל, שם, ולפי בחירה גם מספר טלפון ותמונת פרופיל. בהתחברות עם Google מתקבלים מ-Google השם וכתובת האימייל.',
          'כניסת אורחים: מי שפותח קישור הזמנה בלי חשבון מקבל חשבון אורח בלי כתובת אימייל. אפשר לתת שם.',
          'תמונות: הקבצים שמעלים (או מייבאים מ-Google Drive), כפי שהועלו, יחד עם פרטים בסיסיים כמו גודל, מידות ומועד הצילום. קבצים יכולים לכלול מידע שהמצלמה הוסיפה, כמו מיקום.',
          'קבוצות: הקבוצות והאירועים שיוצרים או מצטרפים אליהם, ומי העלה מה.',
        ],
      ],
    },
    {
      title: 'זיהוי פנים',
      body: [
        'זיהוי הפנים הוא הדרך שבה FaceO מקבץ תמונות לפי אדם. מדובר במידע ביומטרי, ולכן כך זה עובד:',
        [
          'כל תמונה שעולה נסרקת בשרת שלנו. לכל פנים שנמצאות נשמרת חתימת פנים מספרית, כדי לקבץ תמונות של אותו אדם (למשל "אורח 3"), גם של אנשים בלי חשבון. החתימות האלה לא מוצגות לאף אחד ואי אפשר להוריד אותן.',
          'פרופיל פנים אישי נוצר רק אחרי מתן הסכמה מפורשת וצילום סלפי. הסלפי נמחקים מיד אחרי העיבוד; נשמרת רק חתימת פנים מספרית, ורק לבעלי הפרופיל יש גישה אליה.',
          'פנים שמאשרים בתמונות כפנים שלכם משמשות גם לזיהוי טוב יותר.',
          'אפשר לבטל את ההסכמה בכל רגע בפרופיל: פרופיל הפנים נמחק מיד. פנים שכבר קושרו אליכם בתמונות נשארות מקושרות עד שמסירים אותן.',
          'בכל תמונה אפשר לבחור "הסתר אותי מהתמונה" או "זה לא אני" כדי להסיר את עצמכם ממנה.',
        ],
      ],
    },
    {
      title: 'מי רואה מה',
      body: [
        [
          'כל המשתתפים בקבוצה, כולל אורחים שהצטרפו מקישור ההזמנה, יכולים לראות ולהוריד את כל התמונות בקבוצה.',
          'חברים עם חשבון רואים גם מי זוהה בכל תמונה. אורחים רואים רק את עצמם.',
          'כל מי שיש לו את קישור ההזמנה יכול להצטרף. מנהלי הקבוצה יכולים לאפס את הקישור.',
          'קובצי התמונות נשמרים בכתובות ארוכות שקשה לנחש. מי שיש לו כתובת של תמונה יכול לפתוח אותה, לכן כדאי לשתף אותן רק עם אנשים שסומכים עליהם.',
        ],
      ],
    },
    {
      title: 'ספקי שירות',
      body: [
        'הספקים האלה משמשים להפעלת FaceO, ומעבדים מידע רק בשבילנו:',
        [
          'Supabase: חשבונות ומסד נתונים.',
          'Cloudflare: אחסון תמונות (R2), אחסון האתר והגנה מבוטים (Turnstile).',
          'Modal: השרת שמריץ את זיהוי הפנים.',
          'Google: רק בהתחברות עם Google או בייבוא תמונות מ-Google Drive.',
        ],
      ],
    },
    {
      title: 'כמה זמן המידע נשמר',
      body: [
        [
          'חשבונות אורח שלא נשמרו כחשבון רגיל נמחקים אחרי 30 יום. הפנים שלהם בתמונות חוזרות להיות אורח ללא שם.',
          'מחיקת תמונה או קבוצה מוחקת את הקבצים ואת נתוני הפנים ששייכים להם.',
          'חשבונות, תמונות ונתוני פנים של חברים: {retention}',
        ],
      ],
    },
    {
      title: 'הבחירות והזכויות שלכם',
      body: [
        [
          'שינוי שם, טלפון ותמונה בפרופיל.',
          'ביטול ההסכמה לזיהוי פנים בפרופיל, בכל רגע.',
          'הסרה של עצמכם מכל תמונה עם "הסתר אותי מהתמונה".',
          'לקבלת עותק של המידע או למחיקת החשבון: {contactEmail}.',
        ],
      ],
    },
    {
      title: 'ילדים',
      body: ['גיל מינימלי לפתיחת חשבון: {minAge}'],
    },
    {
      title: 'יצירת קשר',
      body: ['שאלות ובקשות בנושא פרטיות: {contactEmail}'],
    },
  ],
};

const termsEn: LegalDoc = {
  title: 'Terms of Use',
  intro: 'These terms apply to using FaceO, operated by {operator}. By creating an account or joining a group you agree to them and to the Privacy Policy.',
  sections: [
    {
      title: 'The service',
      body: ['FaceO is a shared photo album for events and groups, with optional face recognition that finds the photos you appear in.'],
    },
    {
      title: 'Your account',
      body: [
        [
          'Give accurate details and keep your password to yourself.',
          'Guest accounts live on one device. Save a real account to keep access.',
          'Minimum age: {minAge}',
        ],
      ],
    },
    {
      title: 'Your photos',
      body: [
        [
          'You keep all rights to the photos you upload.',
          'You let FaceO store, process (including face recognition) and show them to the members of the group you uploaded them to, only to run the service.',
          'Upload only photos you have the right to share, and respect the people in them. If someone asks to be removed from a photo, the uploader and group admins can delete it.',
        ],
      ],
    },
    {
      title: 'What is not allowed',
      body: [
        [
          'Unlawful, sexual, violent or hateful content, or content that harms minors.',
          'Using FaceO to identify, track or monitor people without their knowledge.',
          'Trying to access groups, photos or data you were not invited to, or to disrupt the service.',
        ],
        'We may remove content or close accounts that break these rules.',
      ],
    },
    {
      title: 'Groups and invite links',
      body: ['Anyone with a group\'s invite link can join and see and download all of its photos. Group admins decide who to invite, and can reset the link or remove photos.'],
    },
    {
      title: 'Plans and prices',
      body: ['{pricing}'],
    },
    {
      title: 'Availability and liability',
      body: [
        'We work to keep FaceO available and your photos safe, but the service is provided as is. Keep your own copies of photos that matter to you. Face recognition can make mistakes.',
      ],
    },
    {
      title: 'Changes and ending',
      body: [
        'We may update these terms; we will tell you about important changes in the app. You can stop using FaceO at any time. To delete your account, write to {contactEmail}.',
      ],
    },
    {
      title: 'Law',
      body: ['{governingLaw}'],
    },
    {
      title: 'Contact',
      body: ['{contactEmail}'],
    },
  ],
};

const termsHe: LegalDoc = {
  title: 'תנאי שימוש',
  intro: 'התנאים האלה חלים על השימוש ב-FaceO, שמופעל על ידי {operator}. פתיחת חשבון או הצטרפות לקבוצה מהווה הסכמה להם ולמדיניות הפרטיות.',
  sections: [
    {
      title: 'השירות',
      body: ['FaceO הוא אלבום תמונות משותף לאירועים ולקבוצות, עם זיהוי פנים אופציונלי שמוצא את התמונות שבהן אתם מופיעים.'],
    },
    {
      title: 'החשבון שלכם',
      body: [
        [
          'יש למסור פרטים נכונים ולשמור על הסיסמה.',
          'חשבון אורח קיים במכשיר אחד בלבד. כדי לשמור על הגישה, כדאי לשמור חשבון רגיל.',
          'גיל מינימלי: {minAge}',
        ],
      ],
    },
    {
      title: 'התמונות שלכם',
      body: [
        [
          'כל הזכויות בתמונות שאתם מעלים נשארות שלכם.',
          'אתם מרשים ל-FaceO לשמור ולעבד אותן (כולל זיהוי פנים) ולהציג אותן לחברי הקבוצה שאליה הועלו, רק לצורך הפעלת השירות.',
          'יש להעלות רק תמונות שמותר לכם לשתף, ולכבד את האנשים שמופיעים בהן. מי שמבקש להסיר את עצמו מתמונה, המעלה ומנהלי הקבוצה יכולים למחוק אותה.',
        ],
      ],
    },
    {
      title: 'מה אסור',
      body: [
        [
          'תוכן לא חוקי, מיני, אלים או מסית, או תוכן שפוגע בקטינים.',
          'שימוש ב-FaceO כדי לזהות, לעקוב או לנטר אנשים בלי ידיעתם.',
          'ניסיון לגשת לקבוצות, תמונות או מידע שלא הוזמנתם אליהם, או לשבש את השירות.',
        ],
        'ייתכן שנסיר תוכן או נסגור חשבונות שמפרים את הכללים.',
      ],
    },
    {
      title: 'קבוצות וקישורי הזמנה',
      body: ['כל מי שיש לו את קישור ההזמנה של קבוצה יכול להצטרף, לראות ולהוריד את כל התמונות שלה. מנהלי הקבוצה מחליטים את מי להזמין, ויכולים לאפס את הקישור או למחוק תמונות.'],
    },
    {
      title: 'תוכניות ומחירים',
      body: ['{pricing}'],
    },
    {
      title: 'זמינות ואחריות',
      body: [
        'אנחנו פועלים כדי ש-FaceO יהיה זמין והתמונות יישמרו, אבל השירות ניתן כמו שהוא (AS IS). כדאי לשמור עותק של תמונות חשובות. זיהוי פנים עלול לטעות.',
      ],
    },
    {
      title: 'שינויים וסיום',
      body: [
        'ייתכן שנעדכן את התנאים; על שינויים חשובים נודיע באפליקציה. אפשר להפסיק להשתמש ב-FaceO בכל עת. למחיקת החשבון: {contactEmail}.',
      ],
    },
    {
      title: 'דין',
      body: ['{governingLaw}'],
    },
    {
      title: 'יצירת קשר',
      body: ['{contactEmail}'],
    },
  ],
};

export const LEGAL_DOCS: Record<Lang, { privacy: LegalDoc; terms: LegalDoc }> = {
  en: { privacy: privacyEn, terms: termsEn },
  he: { privacy: privacyHe, terms: termsHe },
};
