import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const config = { runtime: "nodejs" };

const loginPath = "/_floodwatch/sign-in";
const logoutPath = "/_floodwatch/sign-out";
const cookieName = "__Host-floodwatch-session";
const sessionSeconds = 8 * 60 * 60;
const cookieAttributes = "; Path=/; Secure; HttpOnly; SameSite=Lax";
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Vercel-CDN-Cache-Control": "no-store",
};

function signature(password: string, host: string, expires: string) {
  return createHmac("sha256", password)
    .update("floodwatch-session-v1:" + host + ":" + expires)
    .digest();
}

function hasSession(request: Request, host: string, password: string, now: number) {
  const prefix = cookieName + "=";
  const cookie = request.headers.get("cookie")?.split(/;\s*/)
    .find((value) => value.startsWith(prefix))?.slice(prefix.length);
  const token = cookie?.match(/^([0-9]{10})\.([0-9a-f]{64})$/);
  if (!token) return false;

  const [, expires, proof] = token;
  if (Number(expires) <= now || Number(expires) > now + sessionSeconds) return false;
  return timingSafeEqual(Buffer.from(proof, "hex"), signature(password, host, expires));
}

function loginPage(method: string, status = 200) {
  const message = status === 401 ? "That password didn’t match. Try again." : "";
  const form = status === 503 ? "<p>Sign-in is temporarily unavailable.</p>" : `<p>Enter the site password to view the monitoring dashboard.</p>
    <form method="post" action="${loginPath}">
      <label for="password">Site password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required${message ? ' aria-invalid="true" aria-describedby="error"' : ''}>
      ${message ? '<p class="error" id="error" role="alert">' + message + '</p>' : ''}
      <button type="submit">Open dashboard</button>
    </form>`;
  return new Response(method === "HEAD" ? null : page(form), {
    status,
    headers: {
      ...privateHeaders,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function page(form: string) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sign in to FloodWatch</title>
<style>
/* Hallmark v2.0.0 | App sign-in | FloodWatch product tokens | One password form */
/* Reviewed for form keyboard access, error legibility and narrow screens. */
:root {
  --page: #edf4fb; --panel: #fff; --ink: #132d45; --muted: #475b70;
  --line: #b9cad9; --primary: #15568b; --hover: #104576; --focus: #246ca2;
  --error: #9d2633; --on-primary: #fff; --shadow: #173a5214;
  --body: system-ui, sans-serif;
}
* { box-sizing: border-box; }
html, body { margin: 0; overflow-x: clip; }
body {
  background: var(--page); color: var(--ink); font-family: var(--body);
  display: grid; align-items: center; min-height: 100svh; padding: 24px;
}
main {
  margin-inline: auto; width: min(100%, 420px); padding: clamp(22px, 6vw, 36px);
  background: var(--panel); border: 1px solid var(--line); border-top: 5px solid var(--primary);
  border-radius: 14px; box-shadow: 0 18px 54px var(--shadow);
}
.brand { color: var(--primary); font-size: 1rem; font-weight: 700; }
h1 { margin: 16px 0 8px; font-size: clamp(1.6rem, 5vw, 2rem); line-height: 1.15; overflow-wrap: break-word; min-width: 0; }
p { color: var(--muted); margin: 0; line-height: 1.55; }
form { display: grid; gap: 10px; margin-top: 24px; }
label { font-weight: 600; }
input, button { min-height: 46px; width: 100%; border-radius: 8px; font: inherit; }
input { border: 1px solid var(--line); padding: 10px 12px; color: var(--ink); background: var(--panel); }
input[aria-invalid="true"] { border-color: var(--error); }
.error { color: var(--error); }
button { border: 0; background: var(--primary); color: var(--on-primary); font-weight: 650; cursor: pointer; margin-top: 4px; }
button:hover, button:active { background: var(--hover); }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
</style>
<main>
  <span class="brand">FloodWatch</span>
  <h1>Unlock the dashboard</h1>
  ${form}
</main>
</html>`;
}

function redirect(location: string, cookie?: string) {
  const headers = new Headers({ ...privateHeaders, Location: location });
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export default async function middleware(request: Request) {
  const url = new URL(request.url);
  if (url.pathname === logoutPath) {
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { ...privateHeaders, Allow: "POST" } });
    }
    if (request.headers.get("origin") !== url.origin) {
      return new Response(null, { status: 403, headers: privateHeaders });
    }
    return redirect(loginPath, cookieName + "=; Max-Age=0" + cookieAttributes);
  }

  const password = process.env.FLOODWATCH_SITE_PASSWORD;
  const isLogin = url.pathname === loginPath;
  const isDashboard = url.pathname === "/" || url.pathname === "/index.html";
  if (!password || password.length < 16 || password.length > 256) {
    if (isLogin || isDashboard) return loginPage(request.method, 503);
    return new Response(null, { status: 503, headers: privateHeaders });
  }

  const now = Math.floor(Date.now() / 1000);
  if (isLogin && request.method === "POST") {
    const contentType = request.headers.get("content-type")?.split(";")[0];
    if (request.headers.get("origin") !== url.origin || contentType !== "application/x-www-form-urlencoded") {
      return new Response(null, { status: 403, headers: privateHeaders });
    }
    if (Number(request.headers.get("content-length")) > 4096) {
      return new Response(null, { status: 413, headers: privateHeaders });
    }
    const body = await request.text();
    if (body.length > 4096) return new Response(null, { status: 413, headers: privateHeaders });
    const entered = new URLSearchParams(body).get("password") ?? "";
    const actual = createHash("sha256").update(entered).digest();
    const expected = createHash("sha256").update(password).digest();
    if (!timingSafeEqual(actual, expected)) return loginPage(request.method, 401);

    const expires = String(now + sessionSeconds);
    const proof = signature(password, url.host, expires).toString("hex");
    return redirect("/", cookieName + "=" + expires + "." + proof +
      "; Max-Age=" + sessionSeconds + cookieAttributes);
  }

  const authenticated = hasSession(request, url.host, password, now);
  if (isLogin) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { ...privateHeaders, Allow: "GET, HEAD, POST" } });
    }
    return authenticated ? redirect("/") : loginPage(request.method);
  }
  if (authenticated) {
    // Vercel's continuation response lets the existing asset and API routes resolve.
    return new Response(null, { headers: { ...privateHeaders, "x-middleware-next": "1" } });
  }
  if (isDashboard && (request.method === "GET" || request.method === "HEAD")) return redirect(loginPath);
  return new Response(null, { status: 401, headers: privateHeaders });
}
