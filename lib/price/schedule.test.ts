import { describe, expect, it } from "vitest";
import { isDailyUpdateDue, lastDailyBoundary } from "./schedule";

// 2026-12-07 is a Monday. 04:00 UTC = 11:00 Phnom Penh.
const utc = (iso: string) => new Date(`${iso}Z`);

describe("lastDailyBoundary", () => {
  it("is today's 04:00 UTC once it has passed on a weekday", () => {
    expect(lastDailyBoundary(utc("2026-12-08T09:00:00"))).toEqual(
      utc("2026-12-08T04:00:00")
    );
  });

  it("is exactly now at the boundary itself", () => {
    expect(lastDailyBoundary(utc("2026-12-08T04:00:00"))).toEqual(
      utc("2026-12-08T04:00:00")
    );
  });

  it("is yesterday's boundary before 11:00 Phnom Penh", () => {
    expect(lastDailyBoundary(utc("2026-12-08T03:59:59"))).toEqual(
      utc("2026-12-07T04:00:00")
    );
  });

  it("counts Saturday's boundary (the weekend catch-up)", () => {
    expect(lastDailyBoundary(utc("2026-12-12T10:00:00"))).toEqual(
      utc("2026-12-12T04:00:00")
    );
  });

  it("skips Sunday's boundary, holding Saturday's all Sunday", () => {
    expect(lastDailyBoundary(utc("2026-12-13T12:00:00"))).toEqual(
      utc("2026-12-12T04:00:00")
    );
  });

  it("holds Saturday's boundary through Monday before 11:00, after the market reopens", () => {
    // Sunday 22:00 UTC the market reopens; Monday 03:00 UTC is 10:00 ICT.
    expect(lastDailyBoundary(utc("2026-12-14T03:00:00"))).toEqual(
      utc("2026-12-12T04:00:00")
    );
  });
});

describe("isDailyUpdateDue", () => {
  const now = utc("2026-12-08T09:00:00"); // Tuesday 16:00 Phnom Penh

  it("is due with no snapshot at all", () => {
    expect(isDailyUpdateDue(undefined, now)).toBe(true);
  });

  it("is not due when the snapshot is from after today's 11:00", () => {
    expect(isDailyUpdateDue(utc("2026-12-08T04:30:00"), now)).toBe(false);
  });

  it("is not due for a snapshot captured exactly at the boundary", () => {
    expect(isDailyUpdateDue(utc("2026-12-08T04:00:00"), now)).toBe(false);
  });

  it("is due when the snapshot is from before today's 11:00", () => {
    expect(isDailyUpdateDue(utc("2026-12-08T03:59:00"), now)).toBe(true);
  });

  it("a refresh at 15:00 is not replaced until 11:00 the next day", () => {
    const refreshedAt = utc("2026-12-08T08:00:00");
    expect(isDailyUpdateDue(refreshedAt, utc("2026-12-09T03:59:00"))).toBe(false);
    expect(isDailyUpdateDue(refreshedAt, utc("2026-12-09T04:00:00"))).toBe(true);
  });

  it("fetches once on Saturday to pick up Friday's close, then holds until Monday", () => {
    const fridayMorning = utc("2026-12-11T05:00:00");
    // Saturday 07:00 Phnom Penh — before the catch-up boundary.
    expect(isDailyUpdateDue(fridayMorning, utc("2026-12-12T00:00:00"))).toBe(false);
    // Saturday 12:00 Phnom Penh — Friday's close is in.
    expect(isDailyUpdateDue(fridayMorning, utc("2026-12-12T05:00:00"))).toBe(true);

    const saturdayClose = utc("2026-12-12T05:00:00");
    expect(isDailyUpdateDue(saturdayClose, utc("2026-12-13T12:00:00"))).toBe(false);
    expect(isDailyUpdateDue(saturdayClose, utc("2026-12-14T03:00:00"))).toBe(false);
    expect(isDailyUpdateDue(saturdayClose, utc("2026-12-14T04:00:00"))).toBe(true);
  });
});
