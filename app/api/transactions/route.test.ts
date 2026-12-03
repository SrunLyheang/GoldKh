import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  deviceIdMock,
  createTransactionMock,
  listTransactionsMock,
  deleteAllMock,
  isRateLimitedMock,
} = vi.hoisted(() => ({
  deviceIdMock: vi.fn(),
  createTransactionMock: vi.fn(),
  listTransactionsMock: vi.fn(),
  deleteAllMock: vi.fn(),
  isRateLimitedMock: vi.fn(),
}));

vi.mock("@/lib/identity/server", () => ({
  getDeviceId: deviceIdMock,
}));

vi.mock("@/lib/db/queries/transactions", () => ({
  createTransactionForUser: createTransactionMock,
  listTransactionsForUser: listTransactionsMock,
  deleteAllTransactionsForUser: deleteAllMock,
}));

vi.mock("@/lib/api/rateLimit", () => ({
  isRateLimited: isRateLimitedMock,
}));

import { DELETE, GET, POST } from "./route";

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api/transactions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validPayload = {
  type: "buy",
  quantity: "10",
  unit: "chi",
  pricePerUnit: "300.5",
  currency: "USD",
  transactionDate: "2026-01-15",
};

describe("GET /api/transactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when there is no session", async () => {
    deviceIdMock.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/transactions"));
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.error.code).toBe("UNAUTHORIZED");
    expect(listTransactionsMock).not.toHaveBeenCalled();
  });

  it("scopes the query to the session's userId, never a client value", async () => {
    deviceIdMock.mockResolvedValue("dev_123");
    listTransactionsMock.mockResolvedValue([{ id: "tx_1" }]);

    const res = await GET(new Request("http://localhost/api/transactions"));
    const body = await res.json();

    expect(listTransactionsMock).toHaveBeenCalledWith("dev_123");
    expect(body).toEqual({ data: [{ id: "tx_1" }] });
  });
});

describe("POST /api/transactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isRateLimitedMock.mockResolvedValue(false);
  });

  it("returns 429 when the session has exceeded the rate limit", async () => {
    deviceIdMock.mockResolvedValue("dev_123");
    isRateLimitedMock.mockResolvedValue(true);

    const res = await POST(jsonRequest(validPayload));
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(createTransactionMock).not.toHaveBeenCalled();
  });

  it("returns 401 when there is no session, before touching the body", async () => {
    deviceIdMock.mockResolvedValue(null);

    const res = await POST(jsonRequest(validPayload));

    expect(res.status).toBe(401);
    expect(createTransactionMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid payload with 400 and does not call the DB", async () => {
    deviceIdMock.mockResolvedValue("dev_123");

    const res = await POST(jsonRequest({ ...validPayload, unit: "ounce" }));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(createTransactionMock).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON body with 400 and does not call the DB", async () => {
    deviceIdMock.mockResolvedValue("dev_123");

    const res = await POST(
      new Request("http://localhost/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not json",
      })
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(createTransactionMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin request with 403 and does not call the DB", async () => {
    deviceIdMock.mockResolvedValue("dev_123");

    const res = await POST(
      new Request("http://localhost/api/transactions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://evil.example",
        },
        body: JSON.stringify(validPayload),
      })
    );
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("CROSS_ORIGIN");
    expect(createTransactionMock).not.toHaveBeenCalled();
  });

  it("accepts a same-origin request", async () => {
    deviceIdMock.mockResolvedValue("dev_123");
    createTransactionMock.mockResolvedValue({ id: "tx_new" });

    const res = await POST(
      new Request("http://localhost/api/transactions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify(validPayload),
      })
    );

    expect(res.status).toBe(201);
    expect(createTransactionMock).toHaveBeenCalled();
  });

  it("creates a transaction scoped to the session userId, ignoring any userId in the body", async () => {
    deviceIdMock.mockResolvedValue("dev_123");
    createTransactionMock.mockResolvedValue({ id: "tx_new" });

    const res = await POST(
      jsonRequest({ ...validPayload, userId: "someone_else" })
    );
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(createTransactionMock).toHaveBeenCalledWith(
      "dev_123",
      expect.objectContaining({ type: "buy", quantity: "10" })
    );
    expect(body).toEqual({ data: { id: "tx_new" } });
  });
});

describe("DELETE /api/transactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isRateLimitedMock.mockResolvedValue(false);
    deviceIdMock.mockResolvedValue("dev_123");
  });

  function deleteReq() {
    return new Request("http://localhost/api/transactions", { method: "DELETE" });
  }

  it("returns 401 and never touches the DB without a session", async () => {
    deviceIdMock.mockResolvedValue(null);
    const res = await DELETE(deleteReq());
    expect(res.status).toBe(401);
    expect(deleteAllMock).not.toHaveBeenCalled();
  });

  it("returns 429 when rate-limited", async () => {
    isRateLimitedMock.mockResolvedValue(true);
    const res = await DELETE(deleteReq());
    expect(res.status).toBe(429);
    expect(deleteAllMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin request with 403", async () => {
    const res = await DELETE(
      new Request("http://localhost/api/transactions", {
        method: "DELETE",
        headers: { origin: "https://evil.example" },
      })
    );
    expect(res.status).toBe(403);
    expect(deleteAllMock).not.toHaveBeenCalled();
  });

  it("wipes the caller's rows scoped to the session userId and returns the count", async () => {
    deleteAllMock.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);
    const res = await DELETE(deleteReq());
    const body = await res.json();
    expect(deleteAllMock).toHaveBeenCalledWith("dev_123");
    expect(body).toEqual({ data: { deleted: 3 } });
  });
});
