import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { config, createLogger } from "@rozhlas/core";
import { loginPage } from "./admin/login.tsx";

// Session login+password gate in front of the Bull Board admin dashboard.
// A signed (HMAC-SHA256) cookie carries an expiry; no server-side session store
// is needed. Everything under /admin/* requires a valid session except the login
// route itself. If ADMIN_PASSWORD / SESSION_SECRET are unset, admin is locked.

const log = createLogger("admin-auth");

const COOKIE = "rozhlas_admin";
const LOGIN_PATH = "/admin/login";
const LOGOUT_PATH = "/admin/logout";
const ASSETS_PATH = "/admin/assets/"; // the login page needs its styles too
const ADMIN_HOME = "/admin"; // operator dashboard
const TTL_MS = config.SESSION_TTL_HOURS * 3600 * 1000;

const enabled = Boolean(config.ADMIN_PASSWORD && config.SESSION_SECRET);
if (!enabled) {
  log.warn("admin auth disabled: set ADMIN_PASSWORD and SESSION_SECRET to enable /admin");
}

function sign(payload: string): string {
  return createHmac("sha256", config.SESSION_SECRET!).update(payload).digest("base64url");
}

function issueToken(): string {
  const payload = `${Date.now() + TTL_MS}.${randomBytes(8).toString("hex")}`;
  return `${payload}.${sign(payload)}`;
}

function tokenValid(token: string | undefined): boolean {
  if (!token) return false;
  const i = token.lastIndexOf(".");
  if (i < 0) return false;
  const payload = token.slice(0, i);
  const sig = token.slice(i + 1);
  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const exp = Number(payload.split(".")[0]);
  return Number.isFinite(exp) && exp > Date.now();
}

function passwordOk(input: string): boolean {
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(config.ADMIN_PASSWORD!).digest();
  return timingSafeEqual(a, b);
}

const secureCookie = config.NODE_ENV === "production";

/** CSRF: refuse state changes sent from another site (Lax cookies aren't enough for destructive POSTs). */
export const sameOrigin: MiddlewareHandler = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin") || c.req.header("referer");
    if (origin && (!URL.canParse(origin) || new URL(origin).host !== c.req.header("host"))) return c.text("bad origin", 403);
  }
  return next();
};

/** Guard middleware: protects /admin/* (except the login route and static files). */
export const adminAuth: MiddlewareHandler = async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path === LOGIN_PATH || path === LOGOUT_PATH || path.startsWith(ASSETS_PATH)) return next();
  if (!enabled) return c.text("Admin disabled: ADMIN_PASSWORD/SESSION_SECRET not set", 503);
  if (tokenValid(getCookie(c, COOKIE))) return next();
  return c.redirect(LOGIN_PATH, 302);
};

/** Login/logout routes. Mount before the Bull Board so they aren't shadowed. */
export const adminAuthRoutes = new Hono();

adminAuthRoutes.get(LOGIN_PATH, (c) => {
  if (!enabled) return c.text("Admin disabled: ADMIN_PASSWORD/SESSION_SECRET not set", 503);
  if (tokenValid(getCookie(c, COOKIE))) return c.redirect(ADMIN_HOME, 302);
  return loginPage(c);
});

adminAuthRoutes.post(LOGIN_PATH, async (c) => {
  if (!enabled) return c.text("Admin disabled", 503);
  const body = await c.req.parseBody();
  const password = typeof body.password === "string" ? body.password : "";
  if (!password || !passwordOk(password)) {
    log.warn("failed admin login");
    return loginPage(c, true);
  }
  setCookie(c, COOKIE, issueToken(), {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "Lax",
    path: "/admin",
    maxAge: Math.floor(TTL_MS / 1000),
  });
  return c.redirect(ADMIN_HOME, 302);
});

adminAuthRoutes.get(LOGOUT_PATH, (c) => {
  deleteCookie(c, COOKIE, { path: "/admin" });
  return c.redirect(LOGIN_PATH, 302);
});
