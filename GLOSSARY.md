# School management

The words this project uses for running a school's records, attendance, marks and fees. This is a list of meanings, not a specification.

## Marks

**CA**:
A pupil's continuous assessment in one subject and term, out of 50. It is always worked out from their CA scores, never entered.
_Avoid_: CA total, cumulative assessment, class score

**CA score**:
What a pupil got in one piece of work, such as a class test or homework, and what it was out of.
_Avoid_: CA entry, assessment

**Exam mark**:
What a pupil got in the end-of-term exam in one subject, out of 100. It counts half.
_Avoid_: Exam score

**Result**:
A pupil's CA, exam mark, total, grade and remark in one subject and term.
_Avoid_: Record, score

**Position**:
A pupil's place in the class by the average of their totals. Pupils with the same average share a position.
_Avoid_: Rank, ranking

**Published results**:
The marks parents were given when the school published the term. Later corrections reach parents only when the school publishes again.
_Avoid_: Released results, live results

## Fees

**Owed**:
What is left to pay on a pupil's bills, over every term unless a term is named. Money paid over one bill never lowers what is owed on another.
_Avoid_: Arrears, net balance, debt

**Credit**:
Money the school is keeping for a pupil because no bill needed it: what was paid over a bill, or a payment that is not on any bill. A pupil can owe and have credit at the same time.
_Avoid_: Negative balance, overpayment, surplus

**Use credit**:
Put some or all of a pupil's credit towards another of their bills. The school decides it, bill by bill. The payment the credit came from and its receipt stay as they were.
_Avoid_: Transfer, apply, reallocate, carry over

**Take off**:
Undo a use of credit, so the bill is owed again and the pupil has the credit back.
_Avoid_: Reverse (that is for a payment), unapply

**Give back**:
Return money to a parent, in cash or by mobile money, and record it on the payment it came from. The school does this itself. The payment and its receipt stay as they were.
_Avoid_: Refund, repay, cash out

**Reverse**:
Mark a payment as entered by mistake: the money never came, or was already recorded. No money changes hands.
_Avoid_: Delete, cancel, give back

**Collected**:
All the money received on a term's bills, what was paid over included, less what was given back. Credit counts in the term of the bill it was used on, not the term it came from.
_Avoid_: Revenue, income

**Collection rate**:
How much of what was billed for a term has been paid, in per cent. Money paid over a bill does not raise it.
_Avoid_: Payment rate, percentage collected

## People

**At the school**:
A pupil who is in a class now. Class lists, registers, mark sheets, class billing and school notices are about these pupils only.
_Avoid_: Active, enrolled, current

**Left**:
A pupil who is not at the school any more, because they transferred, were withdrawn or graduated. They keep their records and what they owe, and their parent still sees both.
_Avoid_: Inactive, archived, deleted

**Transferred**:
Left for another school.
_Avoid_: Moved (that is a change of class)

**Withdrawn**:
Left for any other reason.
_Avoid_: Dropped out, removed

**Last day**:
The last day a pupil was at the school. A register up to that day can still name them.
_Avoid_: Leaving date, exit date

**Bring back**:
Put a pupil who left in a class again.
_Avoid_: Reactivate, restore, re-enrol

**Change class**:
Move a pupil at the school from one class to another.
_Avoid_: Transfer

**Student ID**:
The number a pupil is known by at the school, typed from the school's own list or given by the app. It belongs to one pupil for good, also after they left.
_Avoid_: Admission number, registration number, index number

**Staff role**:
What a staff member does at the school, such as Teacher or Bursar. It says nothing about what they can open in the app.
_Avoid_: Job title, position

**Login role**:
What a user account may see and change: admin, teacher or accountant.
_Avoid_: Staff role, access level

**Office role**:
A staff role without a subject or class of its own: Admin, Headmaster or Bursar. Anyone with another role can have both.
_Avoid_: Non-teaching staff

**Class teacher**:
The staff member in charge of a class.
_Avoid_: Form master, homeroom teacher

## Working offline

**Change**:
One thing a person saved, such as a register, a mark sheet, a payment or an edit to a pupil. It is the same change however many times it is sent.
_Avoid_: Operation, op, queue item, mutation

**Waiting change**:
A change kept on the computer that the server has not answered yet.
_Avoid_: Pending change, unsynced change, queued change

**Conflict**:
Two people changed the same score or the same detail, and the second had not seen the first one's version.
_Avoid_: Clash, collision, merge error

**Needs review**:
The state of a change that was not saved in full, until the person who made it decides what happens to it.
_Avoid_: Failed, error list

**Left out**:
Said of a pupil named in a register or mark sheet who could not be saved with it, because they moved class or are not on the school's records.
_Avoid_: Skipped, partial

**Possible duplicate**:
A payment for the same pupil and the same amount on the same day as another one, so it may be the same money entered twice. Only a person can say which it is.
_Avoid_: Double payment, repeated payment

**Provisional receipt**:
The receipt for a payment that is still a waiting change. It has no receipt number yet.
_Avoid_: Temporary receipt, draft receipt
