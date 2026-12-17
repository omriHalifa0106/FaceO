// client/functions/join/[token].ts — Cloudflare Pages Function for /join/:token.
//
// WhatsApp, Telegram, iMessage etc. build a link preview from the page's
// <meta> tags without running JavaScript, so every invite looked like a bare
// "FaceO". This serves the normal app page (index.html) with the event name
// in the title and Open Graph tags. The app itself is unchanged.
//
// Reads the event name with get_invite_preview (open to the anon role since
// 20261217000000_guest_access). Uses the same variables as the build
// (Pages → Settings → Variables): VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY.
// Any failure falls back to the plain page.

interface Env {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  ASSETS: { fetch: (input: Request | URL | string) => Promise<Response> };
}

interface Context {
  request: Request;
  env: Env;
  params: { token?: string | string[] };
}

interface RewriterElement {
  append(content: string, options?: { html?: boolean }): void;
  setInnerContent(content: string, options?: { html?: boolean }): void;
  remove(): void;
}
declare class HTMLRewriter {
  on(selector: string, handlers: { element(el: RewriterElement): void }): HTMLRewriter;
  transform(response: Response): Response;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

const escapeAttr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function eventName(env: Env, token: string): Promise<string | null> {
  if (!TOKEN_RE.test(token) || !env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) return null;
  try {
    const res = await fetch(`${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/get_invite_preview`, {
      method: 'POST',
      headers: { apikey: env.VITE_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_token: token }),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{ name?: string }>;
    const name = rows?.[0]?.name?.trim();
    return name ? name.slice(0, 120) : null;
  } catch {
    return null;
  }
}

export const onRequestGet = async ({ request, env, params }: Context): Promise<Response> => {
  const url = new URL(request.url);
  const page = await env.ASSETS.fetch(new URL('/', url));
  const token = typeof params.token === 'string' ? params.token : '';
  const name = await eventName(env, token);

  const title = name ? `${name} · FaceO` : 'FaceO';
  const description = name
    ? 'הוזמנת לאירוע: סלפי אחד ו-FaceO מוצא את התמונות שלך · You are invited: one selfie and FaceO finds your photos'
    : 'מצאו את התמונות שלכם מהאירוע · Find the photos you are in';
  const meta = [
    ['og:type', 'website'],
    ['og:site_name', 'FaceO'],
    ['og:title', title],
    ['og:description', description],
    ['og:url', url.toString()],
    ['og:image', `${url.origin}/icon-512.png`],
    ['twitter:card', 'summary'],
  ]
    .map(([property, content]) => `<meta property="${property}" content="${escapeAttr(content)}" />`)
    .join('\n  ');

  const response = new HTMLRewriter()
    .on('title', { element: (el) => el.setInnerContent(title) })
    // index.html carries generic tags; crawlers read the first og:title, so drop them.
    .on('meta[property^="og:"]', { element: (el) => el.remove() })
    .on('meta[name="description"]', { element: (el) => el.remove() })
    .on('head', {
      element: (el) => el.append(`\n  <meta name="description" content="${escapeAttr(description)}" />\n  ${meta}\n`, { html: true }),
    })
    .transform(page);

  const headers = new Headers(response.headers);
  // The event name can change (or the link be reset): keep previews short-lived.
  headers.set('Cache-Control', 'public, max-age=300');
  return new Response(response.body, { status: response.status, headers });
};
