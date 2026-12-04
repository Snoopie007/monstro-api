import { afterAll, beforeAll, expect, test } from "bun:test";
import { cancelledReservations } from "./cancelledReservations";

// The API and workers run in UTC.
const originalTZ = process.env.TZ;
beforeAll(() => { process.env.TZ = "UTC"; });
afterAll(() => { process.env.TZ = originalTZ; });

test("an afternoon class keeps the time the studio scheduled", () => {
    const [reservation] = cancelledReservations(
        [{ className: "Piano", originalTime: "2026-12-02T21:30:00.000Z" }],
        "America/New_York",
    );

    expect(reservation).toEqual({
        className: "Piano",
        originalDate: "2026-12-02",
        originalTime: "4:30 PM EST",
    });
});

test("an evening class stays on its local date when UTC has moved to the next day", () => {
    const [reservation] = cancelledReservations(
        [{ className: "Guitar", originalTime: "2026-12-25T01:00:00.000Z" }],
        "America/New_York",
    );

    expect(reservation).toEqual({
        className: "Guitar",
        originalDate: "2026-12-24",
        originalTime: "8:00 PM EST",
    });
});
