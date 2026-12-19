# 03 · Purchases, recipes and interface

## One purchase can require several commands

The phone counted packs while the server capped individual commands at
999 units. Buying 100 packs of ten pieces could make a valid purchase
vanish during malformed-command recovery. `frontend/src/add/commit.ts`
now computes how many whole packs fit, so that purchase sends 990 and 10
units. The shopping list deducts 99 packs and one pack. The session keeps
both IDs in order for reverse undo. This also applies to the staged basket
and to checked receipt rows.

A purchase used to lose its receipt text and exact price when reopened.
Draft reconstruction now retains those values. The remove toast delegates
re-adding to the reducer using the same conversion. This preserves all
source shopping items when several typed entries became one row.
The regression tests check both the commands and the saved IDs. A large
merged lot still needs a decision on removals beyond the wire limit.

`unpack.ts` decreased from 771 to 648 lines. The 160-line commit module
holds command construction for immediate, scanned, receipt and staged
purchases. The reducer still owns sheet transitions. The route no longer
rebuilds a purchase field by field when the toast restores it.

## Boundary mismatches

An 80-character recipe was accepted while the corresponding custom food
was limited to 60. The generated API now uses the shared 80-character
food name type for creating and renaming food. The new-product input
retains its existing 60-character limit. The rename form accommodates the
longer stored names. Locations use 40 and households retain 60. Whitespace
alone no longer creates empty names. `NameForm` releases its busy state in
a finally block. The caller still owns how to present submission errors.

## Rendering and navigation

The 984-line welcome file is now five directly imported sections.
`WelcomePage` owns the shared controls. `Tour`, `Reminder`, `HomeScreen` and
`CreateOrJoin` each own one interaction. The largest of the five is 292
lines. These modules stay in the same route bundle. The
[build comparison](07_performance.md) checks its compressed size.

The largest remaining UI problem is `routes/h/$householdId/add.tsx`.
Of its 898 lines, 739 belong to `Unpack`. It owns camera lifetime,
navigation, waiting mail, search, toast reversal and session edits. Split
receipt overlay state and async import first. Pass the resulting accepted
entries and commands to one session action. Test dismissing an import,
opening a second one and leaving the page before it resolves. Extract the
camera lifecycle after that. Moving individual JSX blocks alone would
leave stale callback and ownership problems intact.

```sh
mise run test:frontend src/add/unpack.test.ts src/add/receipt.test.ts
mise run test:focus tests/test_recipes.py tests/test_pack_sizes.py
mise run check:generated
wc -l frontend/src/add/{commit,unpack}.ts frontend/src/welcome/{WelcomePage,Tour,Reminder,HomeScreen,CreateOrJoin}.tsx
```
