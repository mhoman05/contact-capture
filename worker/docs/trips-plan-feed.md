# Trips plan feed (how Instinct writes restaurant, hotel, activity and guide updates into Trips)

The Trips app (tripsmh.github.io/trips) pulls `GET /trips/feed` when it opens. Besides bookings and the calendar copy, the feed now
carries plan items and guide sections. They are rows in the private Notion "Trips inbox" database (properties: Name, Kind, Status, Key, Payload, Copied).
No credentials belong in this file or in any row.

## Plan item (restaurant, hotel idea, activity)
- Kind `trip-item`, Status `Active`, Name free text, Key `<id>@<rev>`.
- Payload JSON: `id` (letters, digits, `_.:-`, up to 80), `rev` (integer as string, higher replaces lower), `type` (`restaurant` | `hotel` | `activity`),
  `title`, `trip` `{name,start,end,destination}` (name and dates must identify exactly one trip in the app, otherwise the app shows a "Not matched" banner),
  `day` (YYYY-MM-DD, optional), `meal`, `time`, `status`, `note` (up to 400), `url` (https only).
- `status`: `idea`, `trying` (Trying to book), `booked`, `failed` (Couldn't book), `needsok` (Needs your OK), `cancelled` (removes the item).
- Write `booked` only from a real confirmation. Change status by writing a new row with the same `id` and a higher `rev`; set the old row Status to `Superseded`.
- Restaurants made in Mesa also appear through Mesa's published bookings; a booked item with the same name on the same day is shown once.

## Guide
- One row per section: Kind `trip-guide`, Status `Active`, Key `<id>@<rev>|<n>`.
- Payload: `id`, `rev`, `n` (1..of), `of` (up to 40), `title`, `trip`, `heading`, `body` (up to 1900 chars), `at` (ISO time).
- The app shows a guide only when all sections 1..of of its newest rev have arrived. To update, write all sections of rev+1, then mark the old rows `Superseded`.

## Rules
- Plan items and guide rows are read only by the feed; the app never writes back. Phones get them on next open or refresh.
- A request such as "plan 3 dinners" is handled in chat under the user's own booking rules; the app has no booking step.
- Test rows: use trip dates in 2099 and a name starting `ZZTEST`, and archive them afterwards.
