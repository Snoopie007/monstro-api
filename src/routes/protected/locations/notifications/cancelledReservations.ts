import { formatInTimeZone } from "date-fns-tz";

// Emails render on a UTC server, so class dates and times are formatted in the location's zone.
export function cancelledReservations(
    reservations: Array<{ className: string; originalTime: string }>,
    timezone: string,
) {
    return reservations.map((reservation) => {
        const start = new Date(reservation.originalTime);
        return {
            className: reservation.className,
            originalDate: formatInTimeZone(start, timezone, "yyyy-MM-dd"),
            originalTime: formatInTimeZone(start, timezone, "h:mm a zzz"),
        };
    });
}
