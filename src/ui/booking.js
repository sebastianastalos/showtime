// Keep the timetable intact. A later seat refresh can reopen a full screening.
export function withAvailability(showing, availability) {
  const { available, total, soldOut } = availability ?? {};
  const seat = total > 0 ? { available, pct: Math.round(((total - available) / total) * 100) } : null;
  const full = showing.soldOut || soldOut || seat?.available === 0;
  return { ...showing, seat, soldOut: full, bookUrl: full ? null : showing.bookUrl };
}

// Calendar downloads use the advertised times including trailers. A release reminder
// is an all-day event with no local venue or implication of a ticket.
export function calendarEvent(film, showing, cinema) {
  const escape = (value) => String(value).replace(/[\\,;]/g, "\\$&").replace(/\r\n?|\n/g, "\\n");
  const timestamp = (time) => new Date(time).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = (film.releaseDate ?? film.distribution?.date ?? film.ukDate)?.slice(0, 10);
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Showtime//Cinema//EN", "BEGIN:VEVENT",
    "UID:" + encodeURIComponent(showing?.id ?? film.key + "-" + day) + "@showtime",
    "DTSTAMP:" + timestamp(Date.now()),
    "SUMMARY:" + escape(showing ? film.title : film.title + " release date"),
  ];
  if (showing) {
    lines.push("DTSTART:" + timestamp(showing.startsAt));
    if (showing.endsAt) lines.push("DTEND:" + timestamp(showing.endsAt));
    lines.push("LOCATION:" + escape(cinema));
  } else {
    lines.push("DTSTART;VALUE=DATE:" + day.replaceAll("-", ""), "TRANSP:TRANSPARENT");
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  // Fold at 75 octets without splitting a Unicode code point.
  const encoder = new TextEncoder();
  return lines.map((line) => {
    let length = 0, result = "";
    for (const char of line) {
      const size = encoder.encode(char).length;
      if (length + size > 75) {
        result += "\r\n ";
        length = 1;
      }
      result += char;
      length += size;
    }
    return result;
  }).join("\r\n") + "\r\n";
}
