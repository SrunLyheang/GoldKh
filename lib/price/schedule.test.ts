import { describe, expect, it } from "vitest";
import { STALE_AFTER_MS } from "@/lib/constants/staleness";
import {
  freshSince,
  isUpdateDue,
  lastMarketClose,
  phnomPenhDay,
} from "./schedule";

// 2026-12-07 is a Monday; 2026-12-11 a Friday.
const utc = (iso: string) => new Date(`${iso}Z`);
const MIN = 60 * 1000;

describe("lastMarketClose", () => {
  it("is last Friday 22:00 UTC during the week", () => {
    expect(lastMarketClose(utc("2026-12-09T10:00:00"))).toEqual(
      utc("2026-12-04T22:00:00")
    );
  });

  it("is this Friday's 22:00 once it has passed", () => {
    expect(lastMarketClose(utc("2026-12-11T22:00:00"))).toEqual(
      utc("2026-12-11T22:00:00")
    );
    expect(lastMarketClose(utc("2026-12-13T12:00:00"))).toEqual(
      utc("2026-12-11T22:00:00")
    );
  });

  it("is still last week's close on Friday before 22:00", () => {
    expect(lastMarketClose(utc("2026-12-11T21:59:59"))).toEqual(
      utc("2026-12-04T22:00:00")
    );
  });
});

describe("freshSince", () => {
  it("is 30 minutes ago while the market is open", () => {
    const now = utc("2026-12-08T09:00:00");
    expect(freshSince(now)).toEqual(new Date(now.getTime() - STALE_AFTER_MS));
  });

  it("is the weekly close while the market is shut", () => {
    expect(freshSince(utc("2026-12-12T09:00:00"))).toEqual(
      utc("2026-12-11T22:00:00")
    );
  });
});

describe("isUpdateDue", () => {
  const now = utc("2026-12-08T09:00:00"); // Tuesday, market open

  it("is due with no snapshot at all", () => {
    expect(isUpdateDue(undefined, now)).toBe(true);
  });

  it("is not due for a price under 30 minutes old", () => {
    expect(isUpdateDue(new Date(now.getTime() - 29 * MIN), now)).toBe(false);
  });

  it("is not due for a price exactly 30 minutes old", () => {
    expect(isUpdateDue(new Date(now.getTime() - 30 * MIN), now)).toBe(false);
  });

  it("is due once the price is older than 30 minutes", () => {
    expect(isUpdateDue(new Date(now.getTime() - 30 * MIN - 1), now)).toBe(true);
  });

  it("fetches once after Friday's close, then holds all weekend", () => {
    const fridayAfternoon = utc("2026-12-11T20:00:00");
    // Saturday: the price from before the close is due once.
    expect(isUpdateDue(fridayAfternoon, utc("2026-12-12T05:00:00"))).toBe(true);

    const closingPrice = utc("2026-12-12T05:00:00");
    expect(isUpdateDue(closingPrice, utc("2026-12-13T12:00:00"))).toBe(false);
    expect(isUpdateDue(closingPrice, utc("2026-12-13T21:59:00"))).toBe(false);
  });

  it("is due again when the market reopens on Sunday 22:00 UTC", () => {
    const closingPrice = utc("2026-12-12T05:00:00");
    expect(isUpdateDue(closingPrice, utc("2026-12-13T22:00:00"))).toBe(true);
  });
});

describe("phnomPenhDay", () => {
  it("starts at 17:00 UTC the day before (midnight UTC+7)", () => {
    expect(phnomPenhDay(utc("2026-12-08T09:00:00"))).toEqual({
      start: utc("2026-12-07T17:00:00"),
      end: utc("2026-12-08T17:00:00"),
    });
  });

  it("rolls over exactly at midnight Phnom Penh time", () => {
    expect(phnomPenhDay(utc("2026-12-08T16:59:59")).start).toEqual(
      utc("2026-12-07T17:00:00")
    );
    expect(phnomPenhDay(utc("2026-12-08T17:00:00")).start).toEqual(
      utc("2026-12-08T17:00:00")
    );
  });
});
