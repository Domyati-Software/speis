# 04 · Households, accounts and trips

## Validate the state used for a decision

Household membership is read by the route guard and reused by dependency
injection. The old role handlers read a member list, counted owners and
then wrote changes. Two owners could each see the other before demoting
themselves. Both decisions would pass when made from the same initial
list. Similarly, two simultaneous location removals could each count the
other location. A stock add could race the emptiness check.

`households/routes.py` now locks the household before those decisions.
`_members_for_update` reloads the full set with `populate_existing` to
replace any cached role after waiting for the lock. It checks the caller
again and shares that list with the last-owner check. Removing memberships
from two households also locks the affected user before selecting another
main household. Setting the main household takes a shared household lock
and checks membership under it.

The maximum of 30 people is a workload assumption. No membership cap was
added. At this size loading the full member set simplifies the invariant.
The larger concern is the response shape. A location change returns the
household, all locations and all members. Thirty concurrent location
creations took 223 ms p95 with serialization, versus 87 ms originally.
This is one reason to avoid using full-detail responses for future frequent
actions. Existing clients expect this payload.

Both trip transitions now coordinate with claims and list writes.
Ending a trip deletes the current trip and releases claims. Starting one
already needed exclusive access to decide whether to notify the family.
An end-of-trip burst is slower. See the [API table](07_performance.md).

## Authentication and residual races

I traced provider sign-in, session lookup, caller membership, owner-only
routes and the user-to-household fallback. The auth and dev-login suites
use controlled identities. No external OAuth consent or provider callback
was exercised. Concurrent invite acceptance with two different codes for
one account still deserves a dedicated test. The route locks one invite
and checks membership before inserting. Two invite rows do not protect
that shared membership key. The intended treatment of the second code
should be explicit before changing redemption semantics.

The extra role recheck is local to member administration. Membership guards
for other requests still check the caller at request entry. Decide whether
revocation must also cancel requests that were already authorized.

```sh
mise run test:focus tests/test_auth.py tests/test_dev_login.py tests/test_households.py tests/test_trips.py
wc -l backend/src/speis/households/{routes,service,guards}.py
```

The household routes file is 546 lines. If another membership action is
added, put the state change and owner check together in the service, leave
response assembly in the controller, and add two-connection tests for
simultaneous demotion and simultaneous departure. The 30-person benchmark
exercises multiple location writers but only one owner doing role changes.
