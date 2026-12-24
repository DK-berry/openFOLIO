export function validIssn(id: string) {
  return (
    /^\d{4}-\d{3}[\dX]$/.test(id) &&
    [...id.replace("-", "")].reduce(
      (n, c, i) => n + (c === "X" ? 10 : Number(c)) * (8 - i),
      0,
    ) %
      11 ===
      0
  );
}
