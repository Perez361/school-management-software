# Using credit on a bill leaves the payment alone

When the school uses a pupil's credit on another bill, the payment it came from keeps its bill, its amount and its receipt. A separate record says how much of that payment is paying which bill, and each bill's paid amount is worked out from both. No new receipt is given, because no new money came in: the bill shows the receipt of the payment the credit came from. We chose this because a receipt is what the parent holds and what Paystack's records are compared with, so it must always say what was really paid.

## Considered options

- **Move or split the payment.** Simple sums, but a receipt for 150 would turn into two of 100 and 50, and online payments would no longer match Paystack's in the daily check.
- **Record a new payment of the kind "credit".** The bill would look paid like any other, but the same money would count twice in what the school collected.

## Consequences

- Money counts in the term of the bill it pays. Using old credit on this term's bill lowers what an earlier term collected, so a past term's figure can change.
- The part of a payment that is paying another bill can't be given back, and the payment can't be reversed, nor can a bill be voided while credit is paying it. The credit is taken off first.
- Using credit needs a connection, because two computers offline could use the same credit.
- Only the same pupil's bills can be paid, not a brother's or sister's.
