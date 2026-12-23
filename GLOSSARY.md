# School management

The words this project uses for running a school's records, attendance, marks and fees. This is a list of meanings, not a specification.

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

**Provisional receipt**:
The receipt for a payment that is still a waiting change. It has no receipt number yet.
_Avoid_: Temporary receipt, draft receipt
