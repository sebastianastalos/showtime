// Keep the timetable intact. A later seat refresh can reopen a full screening.
export function withAvailability(showing, availability) {
  const { available, total, soldOut } = availability ?? {};
  const seat = total > 0 ? { available, pct: Math.round(((total - available) / total) * 100) } : null;
  const full = showing.soldOut || soldOut || seat?.available === 0;
  return { ...showing, seat, soldOut: full, bookUrl: full ? null : showing.bookUrl };
}
