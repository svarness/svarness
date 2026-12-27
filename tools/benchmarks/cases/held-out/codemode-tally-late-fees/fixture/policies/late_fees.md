# Late fees

We charge a late fee on completed orders that were paid after their
due date.

- The due date itself is not late: day 1 is the day after the due
  date.
- The fee is 25 cents for each day late.
- The fee for one order is capped at 2,000 cents.
- Only orders with status `completed` are charged.
- Orders with any other status (`open`, `cancelled`, `refunded`) are
  never charged, whatever their dates.
- An order paid on or before its due date is never charged.
