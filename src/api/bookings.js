// Booking lists may expose an explicit end or the owner's confirmed duration.
export function bookingEnd(booking) {
  const start = Date.parse(booking.starts_at);
  if (!Number.isFinite(start)) return undefined;
  if (booking.ends_at != null) {
    const end = Date.parse(booking.ends_at);
    return typeof booking.ends_at === "string" &&
      Number.isFinite(end) &&
      end > start
      ? booking.ends_at
      : undefined;
  }
  const minutes = booking.duration_minutes;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
    return undefined;
  const end = new Date(start + minutes * 60000);
  return Number.isFinite(end.getTime()) ? end.toISOString() : undefined;
}
