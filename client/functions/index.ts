// client/functions/index.ts — Cloudflare Pages Function for "/" only.
//
// Link previews need absolute og:url / og:image, and the site's address is
// only known per request (preview deployments, a future custom domain). This
// serves the normal index.html with those two tags added. Other paths are
// untouched (invite links have their own function in join/[token].ts).

interface Env {
  ASSETS: { fetch: (input: Request | URL | string) => Promise<Response> };
}

interface Context {
  request: Request;
  env: Env;
}

interface RewriterElement {
  append(content: string, options?: { html?: boolean }): void;
}
declare class HTMLRewriter {
  on(selector: string, handlers: { element(el: RewriterElement): void }): HTMLRewriter;
  transform(response: Response): Response;
}

export const onRequestGet = async ({ request, env }: Context): Promise<Response> => {
  const url = new URL(request.url);
  const page = await env.ASSETS.fetch(new URL('/', url));
  if (!(page.headers.get('Content-Type') ?? '').includes('text/html')) return page;
  const tags = `\n  <meta property="og:url" content="${url.origin}/" />\n  <meta property="og:image" content="${url.origin}/icon-512.png" />\n`;
  return new HTMLRewriter().on('head', { element: (el) => el.append(tags, { html: true }) }).transform(page);
};
