import { after, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import app from "../app";
import { getJwtSecret } from "../config/auth";
import { db } from "../config/database";

let server: Server;
let baseUrl: string;
let passwordHash: string;

const jwtSecret = "test_secret_that_is_long_enough_for_jwt_123456";
process.env.JWT_SECRET = jwtSecret;

function authToken(role: "admin" | "customer", userId = 1): string {
  return jwt.sign({ userId, role }, jwtSecret, { expiresIn: "1h" });
}

function authorization(role: "admin" | "customer", userId = 1): string {
  return `Bearer ${authToken(role, userId)}`;
}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(`${baseUrl}${path}`, init);
  return {
    status: response.status,
    body: await response.json(),
  };
}

function jsonRequest(method: string, body: unknown, token?: string): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: token } : {}),
    },
    body: JSON.stringify(body),
  };
}

function mockQuery(
  t: TestContext,
  implementation: (sql: string, params?: unknown) => Promise<unknown>,
) {
  t.mock.method(db, "query", implementation as unknown as typeof db.query);
}

function mockExecute(
  t: TestContext,
  implementation: (sql: string, params?: unknown) => Promise<unknown>,
) {
  t.mock.method(db, "execute", implementation as unknown as typeof db.execute);
}

before(async () => {
  passwordHash = await bcrypt.hash("password123", 4);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not expose a TCP address");
  }

  baseUrl = `http://127.0.0.1:${(address as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await db.end();
});

test("root, unknown endpoint, and malformed JSON return JSON", async () => {
  const root = await request("/");
  assert.equal(root.status, 200);
  assert.equal(root.body.success, true);

  const missing = await request("/api/not-found");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.success, false);

  const malformed = await request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.success, false);
});

test("registration rejects invalid input without querying MySQL", async () => {
  const response = await request(
    "/api/auth/register",
    jsonRequest("POST", { name: "A", email: "invalid", password: "short" }),
  );

  assert.equal(response.status, 400);
  assert.equal(response.body.success, false);
});

test("login returns a token for valid credentials", async (t) => {
  mockExecute(t, async (sql) => {
    assert.match(sql, /SELECT id, name, email, password, role FROM users/);
    return [
      [
        {
          id: 7,
          name: "Customer Test",
          email: "customer@example.com",
          password: passwordHash,
          role: "customer",
        },
      ],
      [],
    ];
  });

  const response = await request(
    "/api/auth/login",
    jsonRequest("POST", {
      email: "customer@example.com",
      password: "password123",
    }),
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.data.user.id, 7);
  assert.equal(typeof response.body.data.token, "string");
});

test("protected order endpoint rejects missing token", async () => {
  const response = await request(
    "/api/orders",
    jsonRequest("POST", {
      order_type: "pickup",
      payment_method: "cash",
      items: [{ shoe_id: 1, size: "42", quantity: 1 }],
    }),
  );

  assert.equal(response.status, 401);
});

test("shoe list and invalid shoe id have expected responses", async (t) => {
  mockQuery(t, async (sql) => {
    assert.match(sql, /SELECT \* FROM shoes ORDER BY id DESC/);
    return [
      [
        {
          id: 1,
          name: "Sepatu Susu",
          description: "Susu gula aren",
          price: "18000.00",
          image_url: null,
          category: "Sepatu",
          is_available: 1,
          sizes: "42,43",
          created_at: new Date(),
        },
      ],
      [],
    ];
  });

  const list = await request("/api/shoes");
  assert.equal(list.status, 200);
  assert.equal(list.body.data[0].name, "Sepatu Susu");

  const invalid = await request("/api/shoes/not-a-number");
  assert.equal(invalid.status, 400);
});

test("customer can create an order in one transaction", async (t) => {
  let committed = false;
  let released = false;

  const connection = {
    beginTransaction: async () => undefined,
    query: async (sql: string) => {
      if (sql.includes("SELECT id, name, price, is_available")) {
        return [
          [
            {
              id: 1,
              name: "Sepatu Susu",
              price: "18000.00",
              is_available: 1,
          sizes: "42,43",
            },
          ],
          [],
        ];
      }

      if (sql.includes("INSERT INTO orders")) {
        return [{ insertId: 42, affectedRows: 1 }];
      }

      if (sql.includes("INSERT INTO order_items")) {
        return [{ insertId: 43, affectedRows: 1 }];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => {
      committed = true;
    },
    rollback: async () => undefined,
    release: () => {
      released = true;
    },
  };

  t.mock.method(
    db,
    "getConnection",
    (async () => connection) as unknown as typeof db.getConnection,
  );

  const response = await request(
    "/api/orders",
    jsonRequest(
      "POST",
      {
        order_type: "pickup",
        payment_method: "qris",
        notes: "Less sugar",
        items: [{ shoe_id: 1, size: "42", quantity: 2 }],
      },
      authorization("customer", 7),
    ),
  );

  assert.equal(response.status, 201);
  assert.equal(response.body.data.id, 42);
  assert.equal(response.body.data.order_id, 42);
  assert.equal(response.body.data.total_price, 36000);
  assert.equal(committed, true);
  assert.equal(released, true);
});

test("customer cannot change admin-only order status", async () => {
  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "processing" }, authorization("customer")),
  );

  assert.equal(response.status, 403);
});

test("payment proof moves a non-cash order to pending", async (t) => {
  mockQuery(t, async (sql) => {
    if (sql.includes("SELECT id, payment_method, payment_status")) {
      return [
        [
          {
            id: 42,
            payment_method: "qris",
            payment_status: "unpaid",
          },
        ],
        [],
      ];
    }

    if (sql.includes("SET payment_status = 'pending'")) {
      return [{ affectedRows: 1 }];
    }

    throw new Error(`Unexpected query: ${sql}`);
  });

  const response = await request(
    "/api/payments/proof",
    jsonRequest(
      "POST",
      {
        order_id: 42,
        payment_proof_url: "https://example.com/proof.jpg",
      },
      authorization("customer", 7),
    ),
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.data.payment_status, "pending");
});

test("admin verification records an approved payment", async (t) => {
  let committed = false;
  let confirmationValues: unknown[] = [];

  const connection = {
    beginTransaction: async () => undefined,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT id, payment_method, payment_status")) {
        return [
          [
            {
              id: 42,
              payment_method: "transfer",
              payment_status: "pending",
              payment_proof_url: "https://example.com/proof.jpg",
            },
          ],
          [],
        ];
      }

      if (sql.includes("UPDATE orders SET payment_status")) {
        return [{ affectedRows: 1 }];
      }

      if (sql.includes("INSERT INTO payment_confirmations")) {
        confirmationValues = params ?? [];
        return [{ insertId: 1, affectedRows: 1 }];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => {
      committed = true;
    },
    rollback: async () => undefined,
    release: () => undefined,
  };

  t.mock.method(
    db,
    "getConnection",
    (async () => connection) as unknown as typeof db.getConnection,
  );

  const response = await request(
    "/api/orders/42/payment-status",
    jsonRequest("PATCH", { payment_status: "paid" }, authorization("admin", 1)),
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.data.payment_status, "paid");
  assert.equal(committed, true);
  assert.deepEqual(confirmationValues, [
    42,
    1,
    "https://example.com/proof.jpg",
    "approved",
  ]);
});

test("admin can mark a cash order paid without proof", async (t) => {
  const connection = {
    beginTransaction: async () => undefined,
    query: async (sql: string) => {
      if (sql.includes("SELECT id, payment_method, payment_status")) {
        return [
          [
            {
              id: 43,
              payment_method: "cash",
              payment_status: "unpaid",
              payment_proof_url: null,
            },
          ],
          [],
        ];
      }

      if (
        sql.includes("UPDATE orders SET payment_status") ||
        sql.includes("INSERT INTO payment_confirmations")
      ) {
        return [{ insertId: 1, affectedRows: 1 }];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => undefined,
    rollback: async () => undefined,
    release: () => undefined,
  };

  t.mock.method(
    db,
    "getConnection",
    (async () => connection) as unknown as typeof db.getConnection,
  );

  const response = await request(
    "/api/orders/43/payment-status",
    jsonRequest("PATCH", { payment_status: "paid" }, authorization("admin", 1)),
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.data.payment_status, "paid");
});

function mockStatusConnection(
  t: TestContext,
  order: {
    id: number;
    order_type?: string;
    order_status: string;
    payment_status: string;
  },
  state: { committed: boolean; rolledBack: boolean },
) {
  const connection = {
    beginTransaction: async () => undefined,
    query: async (sql: string) => {
      if (sql.includes("SELECT id, order_type, order_status, payment_status")) {
        return [[{ order_type: "pickup", ...order }], []];
      }

      if (sql.includes("UPDATE orders SET order_status")) {
        return [{ affectedRows: 1 }];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => {
      state.committed = true;
    },
    rollback: async () => {
      state.rolledBack = true;
    },
    release: () => undefined,
  };

  t.mock.method(
    db,
    "getConnection",
    (async () => connection) as unknown as typeof db.getConnection,
  );
}

test("order status cannot jump from waiting to completed", async (t) => {
  const state = { committed: false, rolledBack: false };
  mockStatusConnection(
    t,
    { id: 42, order_status: "waiting", payment_status: "unpaid" },
    state,
  );

  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "completed" }, authorization("admin")),
  );

  assert.equal(response.status, 409);
  assert.equal(state.committed, false);
  assert.equal(state.rolledBack, true);
});

test("order cannot be completed before it is paid", async (t) => {
  const state = { committed: false, rolledBack: false };
  mockStatusConnection(
    t,
    { id: 42, order_status: "ready", payment_status: "unpaid" },
    state,
  );

  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "completed" }, authorization("admin")),
  );

  assert.equal(response.status, 400);
  assert.equal(state.committed, false);
  assert.equal(state.rolledBack, true);
});

test("admin can complete a paid ready order", async (t) => {
  const state = { committed: false, rolledBack: false };
  mockStatusConnection(
    t,
    { id: 42, order_status: "ready", payment_status: "paid" },
    state,
  );

  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "completed" }, authorization("admin")),
  );

  assert.equal(response.status, 200);
  assert.equal(state.committed, true);
});

test("processing order moves to packed before handoff", async (t) => {
  const state = { committed: false, rolledBack: false };
  mockStatusConnection(
    t,
    { id: 42, order_status: "processing", payment_status: "paid" },
    state,
  );

  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "packed" }, authorization("admin")),
  );

  assert.equal(response.status, 200);
  assert.equal(state.committed, true);
});

test("a packed delivery order moves to delivering", async (t) => {
  const state = { committed: false, rolledBack: false };
  mockStatusConnection(
    t,
    {
      id: 42,
      order_type: "delivery",
      order_status: "packed",
      payment_status: "paid",
    },
    state,
  );

  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "delivering" }, authorization("admin")),
  );

  assert.equal(response.status, 200);
  assert.equal(state.committed, true);
});

test("a packed pickup order becomes ready instead of delivering", async (t) => {
  const state = { committed: false, rolledBack: false };
  mockStatusConnection(
    t,
    {
      id: 42,
      order_type: "pickup",
      order_status: "packed",
      payment_status: "paid",
    },
    state,
  );

  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "delivering" }, authorization("admin")),
  );

  assert.equal(response.status, 409);
  assert.equal(state.committed, false);
  assert.equal(state.rolledBack, true);
});

test("a delivering order can be completed once paid", async (t) => {
  const state = { committed: false, rolledBack: false };
  mockStatusConnection(
    t,
    {
      id: 42,
      order_type: "delivery",
      order_status: "delivering",
      payment_status: "paid",
    },
    state,
  );

  const response = await request(
    "/api/orders/42/status",
    jsonRequest("PATCH", { order_status: "completed" }, authorization("admin")),
  );

  assert.equal(response.status, 200);
  assert.equal(state.committed, true);
});

test("delivery orders require recipient and address", async () => {
  const missingAddress = await request(
    "/api/orders",
    jsonRequest(
      "POST",
      {
        order_type: "delivery",
        recipient_name: "Budi",
        recipient_phone: "08123456789",
        payment_method: "cash",
        items: [{ shoe_id: 1, size: "42", quantity: 1 }],
      },
      authorization("customer", 7),
    ),
  );

  assert.equal(missingAddress.status, 400);
  assert.equal(missingAddress.body.success, false);
});

test("payment proof is rejected for a cancelled order", async (t) => {
  let updated = false;

  mockQuery(t, async (sql) => {
    if (sql.includes("SELECT id, payment_method, payment_status, order_status")) {
      return [
        [
          {
            id: 42,
            payment_method: "qris",
            payment_status: "unpaid",
            order_status: "cancelled",
          },
        ],
        [],
      ];
    }

    if (sql.includes("SET payment_status = 'pending'")) {
      updated = true;
      return [{ affectedRows: 1 }];
    }

    throw new Error(`Unexpected query: ${sql}`);
  });

  const response = await request(
    "/api/payments/proof",
    jsonRequest(
      "POST",
      { order_id: 42, payment_proof_url: "https://example.com/proof.jpg" },
      authorization("customer", 7),
    ),
  );

  assert.equal(response.status, 400);
  assert.equal(updated, false);
});

test("payment status cannot be changed for a cancelled order", async (t) => {
  const connection = {
    beginTransaction: async () => undefined,
    query: async (sql: string) => {
      if (
        sql.includes(
          "SELECT id, payment_method, payment_status, payment_proof_url, order_status",
        )
      ) {
        return [
          [
            {
              id: 42,
              payment_method: "transfer",
              payment_status: "pending",
              payment_proof_url: "https://example.com/proof.jpg",
              order_status: "cancelled",
            },
          ],
          [],
        ];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => undefined,
    rollback: async () => undefined,
    release: () => undefined,
  };

  t.mock.method(
    db,
    "getConnection",
    (async () => connection) as unknown as typeof db.getConnection,
  );

  const response = await request(
    "/api/orders/42/payment-status",
    jsonRequest("PATCH", { payment_status: "paid" }, authorization("admin")),
  );

  assert.equal(response.status, 400);
});

test("only pending payments can be rejected", async (t) => {
  const connection = {
    beginTransaction: async () => undefined,
    query: async (sql: string) => {
      if (
        sql.includes(
          "SELECT id, payment_method, payment_status, payment_proof_url, order_status",
        )
      ) {
        return [
          [
            {
              id: 42,
              payment_method: "transfer",
              payment_status: "unpaid",
              payment_proof_url: "https://example.com/proof.jpg",
              order_status: "waiting",
            },
          ],
          [],
        ];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => undefined,
    rollback: async () => undefined,
    release: () => undefined,
  };

  t.mock.method(
    db,
    "getConnection",
    (async () => connection) as unknown as typeof db.getConnection,
  );

  const response = await request(
    "/api/orders/42/payment-status",
    jsonRequest("PATCH", { payment_status: "rejected" }, authorization("admin")),
  );

  assert.equal(response.status, 400);
});

test("shoe price outside decimal range and non-decimal strings are rejected", async () => {
  const admin = authorization("admin");

  const tooLarge = await request(
    "/api/shoes",
    jsonRequest(
      "POST",
      { name: "Sepatu Mahal", price: 1e12, category: "Sepatu", is_available: true },
      admin,
    ),
  );
  assert.equal(tooLarge.status, 400);

  const hex = await request(
    "/api/shoes",
    jsonRequest(
      "POST",
      { name: "Sepatu Hex", price: "0x100", category: "Sepatu", is_available: true },
      admin,
    ),
  );
  assert.equal(hex.status, 400);
});

test("profile endpoint returns name and email", async (t) => {
  mockExecute(t, async (sql) => {
    assert.match(sql, /SELECT id, name, email, role FROM users WHERE id = \?/);
    return [
      [
        {
          id: 7,
          name: "Budi",
          email: "budi@example.com",
          role: "customer",
        },
      ],
      [],
    ];
  });

  const response = await request("/api/auth/me", {
    headers: { Authorization: authorization("customer", 7) },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.user.name, "Budi");
  assert.equal(response.body.data.user.email, "budi@example.com");
});

test("admin order list includes customer name, email, and pagination meta", async (t) => {
  mockQuery(t, async (sql) => {
    if (sql.includes("COUNT(*) AS total")) {
      return [[{ total: 42 }], []];
    }

    assert.match(sql, /INNER JOIN users/);
    return [
      [
        {
          id: 42,
          user_id: 7,
          customer_name: "Budi",
          customer_email: "budi@example.com",
        },
      ],
      [],
    ];
  });

  const response = await request("/api/orders?page=2&limit=10", {
    headers: { Authorization: authorization("admin") },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data[0].customer_name, "Budi");
  assert.equal(response.body.data[0].customer_email, "budi@example.com");
  assert.deepEqual(response.body.meta, {
    page: 2,
    limit: 10,
    total: 42,
    total_pages: 5,
    has_more: true,
  });
});

test("order list rejects an unknown status filter before querying MySQL", async () => {
  const response = await request("/api/orders?order_status=selesai", {
    headers: { Authorization: authorization("admin") },
  });

  assert.equal(response.status, 400);
  assert.equal(response.body.success, false);
});

test("order creation replays the same order for a reused Idempotency-Key", async (t) => {
  let rolledBack = false;

  const connection = {
    beginTransaction: async () => undefined,
    query: async (sql: string) => {
      if (sql.includes("INSERT INTO order_idempotency")) {
        throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => undefined,
    rollback: async () => {
      rolledBack = true;
    },
    release: () => undefined,
  };

  t.mock.method(
    db,
    "getConnection",
    (async () => connection) as unknown as typeof db.getConnection,
  );

  mockQuery(t, async (sql) => {
    if (sql.includes("FROM order_idempotency")) {
      return [
        [
          {
            idempotency_key: "checkout-key-123456",
            user_id: 7,
            order_id: 42,
          },
        ],
        [],
      ];
    }

    if (sql.includes("SELECT * FROM orders WHERE id = ?")) {
      return [
        [
          {
            id: 42,
            user_id: 7,
            order_type: "pickup",
            total_price: "18000.00",
            payment_method: "qris",
            payment_status: "unpaid",
            payment_proof_url: null,
            order_status: "waiting",
            notes: null,
            created_at: new Date("2026-11-28T10:30:00.000Z"),
          },
        ],
        [],
      ];
    }

    if (sql.includes("SELECT * FROM order_items WHERE order_id = ?")) {
      return [
        [
          {
            id: 1,
            order_id: 42,
            shoe_id: 1,
            shoe_name: "Sepatu Susu",
            size: "42",
            quantity: 1,
            price: "18000.00",
            subtotal: "18000.00",
          },
        ],
        [],
      ];
    }

    throw new Error(`Unexpected query: ${sql}`);
  });

  const response = await request("/api/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authorization("customer", 7),
      "Idempotency-Key": "checkout-key-123456",
    },
    body: JSON.stringify({
      order_type: "pickup",
      payment_method: "qris",
      items: [{ shoe_id: 1, size: "42", quantity: 1 }],
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.order_id, 42);
  assert.equal(response.body.data.items.length, 1);
  assert.equal(rolledBack, true);
});

test("order creation rejects an invalid Idempotency-Key", async () => {
  const response = await request("/api/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authorization("customer", 7),
      "Idempotency-Key": "short",
    },
    body: JSON.stringify({
      order_type: "pickup",
      payment_method: "cash",
      items: [{ shoe_id: 1, size: "42", quantity: 1 }],
    }),
  });

  assert.equal(response.status, 400);
  assert.equal(response.body.success, false);
});

test("payment history includes rejected payments for admin", async (t) => {
  mockQuery(t, async (sql) => {
    if (sql.includes("COUNT(*) AS total")) {
      return [[{ total: 2 }], []];
    }

    assert.match(sql, /payment_confirmations/);
    return [
      [
        {
          order_id: 42,
          user_id: 7,
          customer_name: "Budi",
          customer_email: "budi@example.com",
          total_price: "18000.00",
          payment_method: "qris",
          payment_status: "rejected",
          payment_proof_url: "https://example.com/proof.jpg",
          order_status: "waiting",
          created_at: new Date("2026-11-28T10:00:00.000Z"),
          verified_at: new Date("2026-11-28T11:00:00.000Z"),
          verified_by: "Admin Shoes.id",
        },
        {
          order_id: 43,
          user_id: 8,
          customer_name: "Siti",
          customer_email: "siti@example.com",
          total_price: "22000.00",
          payment_method: "transfer",
          payment_status: "paid",
          payment_proof_url: "https://example.com/proof2.jpg",
          order_status: "processing",
          created_at: new Date("2026-11-28T09:00:00.000Z"),
          verified_at: new Date("2026-11-28T09:30:00.000Z"),
          verified_by: "Admin Shoes.id",
        },
      ],
      [],
    ];
  });

  const response = await request("/api/payments/history", {
    headers: { Authorization: authorization("admin") },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 2);
  assert.equal(response.body.data[0].payment_status, "rejected");
  assert.equal(response.body.data[0].verified_by, "Admin Shoes.id");
  assert.equal(response.body.meta.total, 2);
});

test("payment history is admin only", async () => {
  const response = await request("/api/payments/history", {
    headers: { Authorization: authorization("customer", 7) },
  });

  assert.equal(response.status, 403);
});

test("CORS only reflects configured or local origins", async () => {
  const allowed = await fetch(`${baseUrl}/`, {
    headers: { Origin: "http://localhost:5173" },
  });
  assert.equal(
    allowed.headers.get("access-control-allow-origin"),
    "http://localhost:5173",
  );

  const denied = await fetch(`${baseUrl}/`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
});

test("JWT secret must be configured with a minimum length", () => {
  const original = process.env.JWT_SECRET;

  try {
    process.env.JWT_SECRET = "";
    assert.throws(() => getJwtSecret());

    process.env.JWT_SECRET = "terlalu-pendek";
    assert.throws(() => getJwtSecret());
  } finally {
    process.env.JWT_SECRET = original;
  }
});

test("login attempts are rate limited", async (t) => {
  mockExecute(t, async () => [[], []]);

  const statuses: number[] = [];

  for (let i = 0; i < 15; i++) {
    const response = await request(
      "/api/auth/login",
      jsonRequest("POST", {
        email: `nobody${i}@example.com`,
        password: "password123",
      }),
    );
    statuses.push(response.status);
  }

  assert.ok(
    statuses.includes(429),
    `expected 429 among statuses: ${statuses.join(",")}`,
  );
});

