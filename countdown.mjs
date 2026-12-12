export function countdownTone(milliseconds) {
  if (!(milliseconds > 0) || milliseconds > 300000) return "";
  return milliseconds <= 60000 ? "critical" : "warning";
}
