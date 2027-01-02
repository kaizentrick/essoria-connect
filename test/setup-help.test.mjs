import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { Portal, portalOptions } from "../dist/portal.js";
import { hash } from "../dist/store.js";
import { fixture } from "./helpers.mjs";

const hour = 3_600_000;
function setup(t, overrides = {}) {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const f = fixture(t),
    { store, sessions, access, tools, config } = f,
    { db } = store;
  const sent = [];
  const options = {
    signupOpen: true,
    commercialReady: false,
    setupHelp: true,
    mailer: async (m) => {
      sent.push(m);
    },
    ...overrides,
  };
  const open = () =>
    new Portal(store, access, sessions, tools, config, options);
  const portal = open(),
    box = portal.accounts.outbox;
  function advance(ms) {
    store.releaseLease();
    t.mock.timers.tick(ms);
    store.acquireLease(randomUUID());
  }
  function enroll(
    id = "a",
    email = id + "@correo.local",
    created = Date.now(),
  ) {
    const a = store.createAccount("Empty-" + id);
    store.transaction(() => {
      db.prepare(
        "INSERT INTO customers(id,email,account,created,trial_until) VALUES(?,?,?,?,?)",
      ).run(id, email, a.id, created, created + 7 * 24 * hour);
      box.setup.enroll(id, email, created);
    });
    return a.id;
  }
  const states = () =>
    db
      .prepare(
        "SELECT state FROM mail_outbox WHERE template IN ('setup24','setup72') ORDER BY rowid",
      )
      .all()
      .map((x) => x.state);
  return {
    ...f,
    db,
    box,
    portal,
    options,
    open,
    enroll,
    sent,
    states,
    advance,
  };
}

test("setup starts only on explicit enablement, never scans old registrations or re-enrolls on restart", async (t) => {
  assert.equal(portalOptions({}).setupHelp, false);
  assert.equal(portalOptions({ ESSORIA_SETUP_HELP: "1" }).setupHelp, false);
  const f = setup(t, { setupHelp: false });
  f.enroll("old");
  Object.assign(
    f.options,
    portalOptions({
      ESSORIA_SIGNUP_OPEN: "true",
      ESSORIA_SETUP_HELP: "true",
      ESSORIA_SETUP_EXCLUDE: " internal@correo.local ",
    }),
  );
  f.open();
  f.enroll("internal");
  f.enroll("example", "fake@example.com");
  f.enroll("reserved", "fake@brand.test");
  f.options.meta = {
    reviewers: ["REVIEW@correo.local"],
    reviewPass: { email: "pass@correo.local", through: 1 },
  };
  f.enroll("review");
  f.enroll("pass");
  f.options.meta = undefined;
  assert.deepEqual(f.states(), []);
  f.enroll("new");
  assert.deepEqual(f.states(), ["queued", "queued"]);
  f.options.setupHelp = false;
  f.open();
  f.options.setupHelp = true;
  f.advance(24 * hour);
  await f.open().accounts.outbox.drain();
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.states(), ["cancelled", "cancelled"]);
});

test("only the two registration deadlines count, with no address or unsubscribe secret in the queue", async (t) => {
  const f = setup(t);
  const id = f.enroll();
  f.store.updateAccount(id, { state: "qr", autoStart: true });
  f.box.setup.enroll("a", "a@correo.local", Date.now());
  assert.deepEqual(f.states(), ["queued", "queued"]);
  f.advance(24 * hour - 1);
  await f.box.drain();
  assert.equal(f.sent.length, 0);
  f.advance(1);
  await Promise.all([f.box.drain(), f.box.drain()]);
  assert.deepEqual(f.states(), ["accepted", "queued"]);
  const first = f.sent[0];
  assert.equal(first.to, "a@correo.local");
  assert.match(first.subject, /Cómo conectar WhatsApp/);
  assert.match(first.html, /<html lang="es">/);
  assert.match(first.text, /\/app\/conexiones\n/);
  assert.match(first.text, /Correo automático de Essoria/);
  assert.doesNotMatch(
    first.html + first.text,
    /¿|créditos|gratis|prueba|oferta|@correo.local|Empty-/i,
  );
  const stop = first.text.match(/#([\w-]{43})/)[1];
  assert.ok(
    f.db.prepare("SELECT 1 FROM setup_mail WHERE stop_hash=?").get(hash(stop)),
  );
  for (const table of ["setup_mail", "mail_outbox", "slots"]) {
    const stored = JSON.stringify(f.db.prepare("SELECT * FROM " + table).all());
    assert.ok(!stored.includes(stop));
    assert.ok(!stored.includes(first.to));
  }
  f.advance(48 * hour - 1);
  const next = f.open().accounts.outbox;
  await next.drain();
  assert.equal(f.sent.length, 1);
  f.db.prepare("UPDATE customers SET locale='en' WHERE id='a'").run();
  f.advance(1);
  await next.drain();
  await next.drain();
  assert.deepEqual(f.states(), ["accepted", "accepted"]);
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1].html, /<html lang="en">/);
  assert.match(f.sent[1].text, /Get help\n.*\/en\/contact\n/);
  assert.match(f.sent[1].text, /baja\?lang=en#/);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM setup_mail").get().n, 0);
  f.advance(8 * 24 * hour);
  await f.box.drain();
  assert.deepEqual(f.states(), []);
  assert.equal(f.sent.length, 2);
});

test("a completed QR link stops the second stage across logout, removal and restart", async (t) => {
  const f = setup(t);
  const account = f.enroll();
  f.advance(24 * hour);
  await f.box.drain();
  await f.sessions.start(account);
  const socket = f.fake.sockets.at(-1);
  await socket.emit({ "connection.update": { connection: "open" } });
  assert.deepEqual(f.states(), ["accepted", "cancelled"]);
  await f.sessions.logout(account);
  await f.portal.removeNumber("a", account);
  f.advance(48 * hour);
  await f.open().accounts.outbox.drain();
  assert.equal(f.sent.length, 1);
});

test("an empty profile differs from existing, historical, additional or Meta channels and ineligible accounts", async (t) => {
  const f = setup(t),
    { store, db, portal } = f;
  store.updateAccount(f.enroll("old"), {
    state: "logged_out",
    selfJid: "previous@s.whatsapp.net",
  });
  store.updateAccount(f.enroll("live"), { state: "open" });
  store.updateAccount(f.enroll("out"), { state: "logged_out" });
  db.prepare("INSERT INTO messages(account,id) VALUES(?,?)").run(
    f.enroll("past"),
    "record",
  );
  const removed = f.enroll("orphan");
  db.prepare("DELETE FROM accounts WHERE id=?").run(removed);
  store.createAccount(removed);
  store.put("auth", f.enroll("linked"), "creds", {
    me: { id: "linked@s.whatsapp.net" },
  });
  f.enroll("extra");
  const extra = store.createAccount("Extra");
  db.prepare("INSERT INTO company_numbers VALUES('extra',?)").run(extra.id);
  store.updateAccount(extra.id, {
    state: "paused",
    selfJid: "other@s.whatsapp.net",
  });
  f.enroll("cloud");
  store.put("meta-channel", "cloud", "key", { kind: "whatsapp" });
  f.enroll("instagram");
  portal.connections.record("instagram", "channel", "meta", "connected");
  portal.connections.remove("instagram", "channel");
  f.enroll("support");
  db.prepare("INSERT INTO support_requests VALUES(?,?,?,?)").run(
    "ticket",
    "SUPPORT@correo.local",
    "fixture",
    Date.now(),
  );
  db.exec("DELETE FROM support_requests");
  f.enroll("disabled");
  portal.connections.configure("disabled", false);
  portal.connections.configure("disabled", true);
  f.enroll("owner");
  f.enroll("expired");
  f.enroll("changed");
  f.enroll("deleted");
  f.enroll("review");
  f.enroll("held");
  db.exec(`UPDATE customers SET owner_access=1 WHERE id='owner';
    UPDATE customers SET trial_until=0 WHERE id='expired';
    UPDATE customers SET email='new@correo.local' WHERE id='changed';
    INSERT INTO billing_holds VALUES('hold','held','','dispute',1);
    DELETE FROM customers WHERE id='deleted'`);
  f.options.meta = { reviewers: ["review@correo.local"] };
  f.enroll("empty");
  f.advance(24 * hour);
  await f.box.drain();
  assert.deepEqual(
    f.sent.map((m) => m.to),
    ["empty@correo.local"],
  );
  assert.ok(
    f
      .states()
      .slice(0, -2)
      .every((s) => s === "cancelled"),
  );
  assert.deepEqual(f.states().slice(-2), ["accepted", "queued"]);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("a transactional handoff takes priority and activation while waiting prevents SMTP", async (t) => {
  const ready = Promise.withResolvers(),
    release = Promise.withResolvers();
  const sent = [];
  const f = setup(t, {
    mailer: async (m) => {
      sent.push(m);
      ready.resolve();
      await release.promise;
    },
  });
  const account = f.enroll();
  f.advance(24 * hour);
  f.box.enqueue("security@correo.local", "access");
  await ready.promise;
  assert.match(sent[0].subject, /inicio de sesión/);
  f.store.updateAccount(account, { state: "open" });
  release.resolve();
  await f.box.active;
  assert.deepEqual(f.states(), ["cancelled", "cancelled"]);
  assert.equal(sent.length, 1);
});

test("no invitation to link a device when QR capacity is exhausted", async (t) => {
  const f = setup(t, { maxNumbers: 1 });
  f.enroll();
  f.store.updateAccount(f.store.createAccount("Occupied").id, {
    state: "open",
    autoStart: true,
  });
  f.advance(24 * hour);
  await f.box.drain();
  assert.deepEqual(f.states(), ["cancelled", "cancelled"]);
  assert.deepEqual(f.sent, []);
});

test("security mail can enter the queue during a backlog of ineligible accounts", async (t) => {
  const f = setup(t);
  f.enroll("closed", undefined, Date.now() - hour);
  f.db.exec("UPDATE customers SET trial_until=0");
  f.enroll("new");
  f.advance(24 * hour);
  setImmediate(() => f.box.enqueue("security@correo.local", "access"));
  f.box.start();
  await f.box.active;
  await f.box.stop();
  assert.deepEqual(
    f.sent.map((m) => m.to),
    ["security@correo.local", "new@correo.local"],
  );
});

test("a delayed first acceptance never shifts the 72-hour deadline", async (t) => {
  const f = setup(t);
  f.enroll();
  f.advance(30 * hour - 1);
  await f.box.drain();
  assert.deepEqual(f.states(), ["accepted", "queued"]);
  f.advance(42 * hour + 1);
  await f.box.drain();
  assert.deepEqual(f.states(), ["accepted", "accepted"]);
  assert.match(f.sent[1].subject, /Se te atoró/);
});

test("one attempt per minute survives restart, expires stale stages, and never delays security mail", async (t) => {
  const f = setup(t);
  f.enroll("missed", undefined, Date.now() - 60 * hour);
  f.enroll("late", undefined, Date.now() - 6 * hour);
  f.enroll("first");
  f.enroll("second");
  f.advance(24 * hour);
  await f.box.drain();
  assert.deepEqual(f.states().slice(0, 4), Array(4).fill("cancelled"));
  assert.equal(f.sent.length, 1);
  const box = f.open().accounts.outbox;
  box.enqueue("security@correo.local", "changed");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].to, "security@correo.local");
  f.advance(59_999);
  await box.drain();
  assert.equal(f.sent.length, 2);
  f.advance(1);
  await box.drain();
  assert.deepEqual(f.sent.map((m) => m.to).sort(), [
    "first@correo.local",
    "second@correo.local",
    "security@correo.local",
  ]);
  f.advance(54 * hour);
  await box.drain();
  assert.equal(f.sent.length, 3);
});

test("a temporary SMTP refusal can retry only while eligible, an ambiguous outcome ends both stages", async (t) => {
  let calls = 0;
  const f = setup(t, {
    mailer: async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error(), { responseCode: 450 });
      throw Object.assign(new Error(), { code: "ECONNECTION" });
    },
  });
  t.mock.method(console, "warn", () => {});
  f.enroll();
  f.advance(24 * hour);
  await f.box.drain();
  assert.deepEqual(f.states(), ["queued", "queued"]);
  f.advance(60_000);
  await f.box.drain();
  assert.deepEqual(f.states(), ["uncertain", "cancelled"]);
  f.advance(48 * hour);
  await f.open().accounts.outbox.drain();
  assert.equal(calls, 2);
});

test("a stop during a temporary SMTP refusal cannot revive the cancelled sequence", async (t) => {
  const release = Promise.withResolvers();
  let calls = 0;
  const f = setup(t, {
    mailer: async () => {
      calls++;
      await release.promise;
      throw Object.assign(new Error(), { responseCode: 450 });
    },
  });
  t.mock.method(console, "warn", () => {});
  f.enroll();
  f.advance(24 * hour);
  const pending = f.box.drain();
  assert.deepEqual(f.states(), ["sending", "queued"]);
  f.box.setup.cancel("a");
  release.resolve();
  await pending;
  f.advance(hour);
  await f.open().accounts.outbox.drain();
  assert.deepEqual(f.states(), ["cancelled", "cancelled"]);
  assert.equal(calls, 1);
});

for (const [responseCode, attempts] of [
  [550, 1],
  [421, 4],
]) {
  test(`SMTP ${responseCode} caps attempts at ${attempts} and rules out the second email`, async (t) => {
    let calls = 0;
    const f = setup(t, {
      mailer: async () => {
        calls++;
        throw Object.assign(new Error(), { responseCode });
      },
    });
    t.mock.method(console, "warn", () => {});
    f.enroll();
    for (const wait of [24 * hour, 60_000, 90_000, 270_000, hour, 47 * hour]) {
      f.advance(wait);
      await f.box.drain();
    }
    assert.equal(calls, attempts);
    assert.deepEqual(f.states(), ["rejected", "cancelled"]);
    assert.equal(f.box.setup.pending("a"), undefined);
  });
}

test("the last check before an SMTP retry sees new activation even without the connection callback", async (t) => {
  let calls = 0;
  const f = setup(t, {
    mailer: async () => {
      calls++;
      throw Object.assign(new Error(), { responseCode: 450 });
    },
  });
  t.mock.method(console, "warn", () => {});
  const account = f.enroll();
  f.advance(24 * hour);
  await f.box.drain();
  assert.deepEqual(f.states(), ["queued", "queued"]);
  f.advance(60_000);
  f.store.updateAccount(account, { state: "open" });
  await f.box.drain();
  assert.deepEqual(f.states(), ["cancelled", "cancelled"]);
  assert.equal(calls, 1);
});

test("a second process cannot claim live work or replay a lost handoff, including late completion by the first writer", async (t) => {
  const release = Promise.withResolvers();
  let calls = 0;
  const f = setup(t, {
    mailer: async () => {
      calls++;
      await release.promise;
    },
  });
  f.enroll("a", undefined, Date.now() - 24 * hour);
  const pending = f.box.drain();
  assert.deepEqual(f.states(), ["sending", "queued"]);
  const child = () =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { Service } from "./dist/service.js";
    import { loadConfig } from "./dist/config.js";
    const config=loadConfig({WA_DATA_DIR:process.argv[1],WA_PORT:"0",WA_AUTO_START:"false"});
    let calls=0;
    const service=new Service(config, undefined, {signupOpen:true, setupHelp:true, commercialReady:false,mailer:async()=>{calls++}});
    await service.start();
    await service.portal.accounts.outbox.active;
    await service.close();
    if (calls) process.exitCode=2;
  `,
        f.dir,
      ],
      { encoding: "utf8", timeout: 20000 },
    );
  try {
    const blocked = child();
    assert.match(blocked.stderr, /Another service owns this data directory/);
    f.store.releaseLease();
    const restarted = child();
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.deepEqual(f.states(), ["uncertain", "cancelled"]);
  } finally {
    release.resolve();
    await pending;
  }
  assert.deepEqual(f.states(), ["uncertain", "cancelled"]);
  assert.equal(calls, 1);
});
