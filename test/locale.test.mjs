import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  addLocaleColumn,
  locale,
  pagePath,
  sourcePath,
} from "../dist/locale.js";
import { renderLetter } from "../dist/mail.js";

test("legacy rows retain their values and Spanish after repeated initialization", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const table of ["customers", "message_orders", "billing_attempts"]) {
    db.exec(
      `CREATE TABLE ${table}(id TEXT PRIMARY KEY); INSERT INTO ${table} VALUES('old')`,
    );
    addLocaleColumn(db, table);
    addLocaleColumn(db, table);
    assert.equal(
      db.prepare(`SELECT locale FROM ${table} WHERE id='old'`).get().locale,
      "es",
    );
    assert.throws(() => db.exec(`UPDATE ${table} SET locale='de'`));
  }
  assert.equal(locale("en-US"), "es");
  for (const path of [
    "/app/mensajes",
    "/api/app/me",
    "/mcp",
    "/oauth/choose?request=opaque",
    "/admin",
    "/assets/essoria.js",
    "https://example.test/",
  ]) {
    assert.equal(pagePath(path, "en"), path);
    assert.equal(sourcePath(path), path);
  }
});

test("all current transactional templates use the chosen language, with Spanish for old queued letters", () => {
  const origin = "https://essoria.example";
  const templates = [
    "register",
    "login",
    "reset",
    "welcome",
    "access",
    "changed",
    "linked",
    "unlinked",
    "relinkQR",
    "relinkMeta",
    "balance100",
    "balance50",
    "balanceEmpty",
    "balanceReminder",
  ];
  for (const template of templates) {
    const letter = {
      to: "demo@example.test",
      template,
      issued: Date.UTC(2027, 0, 2),
      trialDays: 0,
    };
    if (["register", "login", "reset"].includes(template))
      letter.token = "a".repeat(43);
    if (["balanceEmpty", "balanceReminder"].includes(template))
      letter.deadline = Date.UTC(2027, 0, 17);
    const es = renderLetter(origin, letter);
    assert.deepEqual(renderLetter(origin, { ...letter, locale: "es" }), es);
    const en = renderLetter(origin, { ...letter, locale: "en" });
    assert.notEqual(en.subject, es.subject, template);
    assert.match(es.html, /<html lang="es">/);
    assert.match(en.html, /<html lang="en">/);
    assert.match(en.text, /Help · https:\/\/essoria.example\/en\/contact/);
    assert.doesNotMatch(en.text, /[¿¡áéíóúñ]/);
    const link = new URL(en.text.match(/https:\/\/\S+/)[0]);
    assert.equal(link.origin, origin);
    assert.ok(
      link.pathname.startsWith("/en/") ||
        link.searchParams.get("lang") === "en",
      template,
    );
    if (letter.token) {
      assert.equal(link.hash, "#" + letter.token);
      assert.equal(link.search, "");
      assert.match(en.text, /15 minutes/);
    }
    if (letter.deadline) assert.match(en.text, /January 17, 2027/);
    if (template === "welcome" || template === "register")
      assert.match(en.text, /50 sends per month/);
  }
});

test("only known product errors are translated, preserving numbers and provider details", async (t) => {
  globalThis.document = { documentElement: { lang: "en" } };
  t.after(() => {
    delete globalThis.document;
  });
  const { uiMessage } = await import("../public/errors.js");
  assert.equal(
    uiMessage("Correo o contraseña incorrectos."),
    "Incorrect email or password.",
  );
  assert.equal(
    uiMessage(
      "No se envió el mensaje. El archivo supera el límite de 12 MiB. Prueba con un archivo más pequeño.",
    ),
    "The message wasn’t sent. The file exceeds the 12 MiB limit. Try a smaller file.",
  );
  assert.equal(
    uiMessage(
      "Envío pausado para este número. Espera 17 s. El mensaje no se envió ni quedó en cola.",
    ),
    "Sending is paused for this number. Wait 17 s. The message wasn’t sent or queued.",
  );
  for (const value of [
    undefined,
    "Foto",
    "externo: Correo o contraseña incorrectos.",
    "ERR_CUSTOM_017",
    { status: "ok" },
  ])
    assert.equal(uiMessage(value), value);
});

test("a canceled language change keeps drafts until the messaging session closes", async (t) => {
  const document = new EventTarget();
  let draft = "",
    accept = false,
    prompts = 0;
  globalThis.document = document;
  globalThis.window = {
    confirm: () => {
      prompts++;
      return accept;
    },
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
  });
  const { protectDrafts } = await import("../public/language.js");
  const controller = new AbortController();
  protectDrafts(() => !!draft, controller.signal);
  const change = () =>
    document.dispatchEvent(new Event("essoria:language", { cancelable: true }));
  assert.equal(change(), true);
  draft = "Pendiente";
  assert.equal(change(), false);
  accept = true;
  assert.equal(change(), true);
  controller.abort();
  accept = false;
  assert.equal(change(), true);
  assert.equal(prompts, 2);
});
