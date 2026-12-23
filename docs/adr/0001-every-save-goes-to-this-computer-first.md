# Every save goes to this computer first, then through one server route

The saves that work offline (registers, CA scores, exam scores, adding or editing pupils and parents, and payments taken at the school) are given a permanent id and written on the computer before anything is sent, even when it is online. They reach the server through one route, in order, and the server applies each id once. We chose this because sending straight to the server and queueing only on failure recorded the same cash twice whenever the server saved a payment but its answer was lost: the queued copy had a new id, so the server could not tell it was the same payment.

New bills have the same protection, but still need a connection.

## Considered options

- **Send straight to the server with an id, and queue only on failure.** This stops double payments, but a newer save can still overtake an older one that is waiting, and a power cut in the middle of a save loses it.
- **Keep the separate online routes (`POST /payments`, `PUT /attendance` and so on) beside the shared one.** Every rule would then have two ways in. That is how cash taken offline came to skip the parent's notification.

## Consequences

- The screen waits up to 10 seconds for the server's answer. After that the change is a waiting change, and any problem appears in "Needs review".
- While someone is still at the form, a register or mark sheet is saved for everyone or not at all. Once they have moved on, it is saved for everyone it can be, and the rest are listed as left out.
- When two people changed the same detail or score, whoever is at the form chooses which version stays, part by part. If they leave it, or have moved on, it waits in "Needs review", and the other person's version stays until they choose.
- A change the server keeps failing on is set aside after three tries. Otherwise it would block every later save on that computer.
