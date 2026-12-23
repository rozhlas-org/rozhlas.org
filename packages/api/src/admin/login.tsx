import type { Context } from "hono";
import { page } from "./layout.tsx";

/** The same small page as the public site's /auth. */
export const loginPage = (c: Context, failed = false) =>
  page(
    c,
    { title: "Přihlášení" },
    <section class="auth">
      <h1>Administrace</h1>
      <form method="post" action="/admin/login">
        <label for="password">Heslo</label>
        <span class="field">
          <input type="password" id="password" name="password" autocomplete="current-password" required autofocus aria-invalid={failed ? "true" : undefined} aria-describedby={failed ? "failed" : undefined} />
        </span>
        {failed ? (
          <p class="auth-err" id="failed" role="alert">
            Heslo nesouhlasí, zkuste to znovu.
          </p>
        ) : null}
        <button class="btn btn--l btn--strong">Přihlásit se</button>
      </form>
    </section>,
    failed ? 401 : 200,
  );
