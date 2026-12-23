---
name: write-backend-tests
description: Rules for pytest tests in backend/tests, so the suite stays fast, stable and free of repeats. Use when adding, changing, reviewing, splitting or deleting a backend test, or when a backend test is slow or flaky.
---

# Write backend tests

To choose and run tests, follow [run-and-test](../run-and-test/SKILL.md).

## Before you add a test

1. Search `backend/tests` for the behaviour. If a test covers it, add a row or an
   assertion there.
2. Test each rule at one layer, the lowest that shows it. Test name matching with
   `first_suggestions` in `test_receipt_matching.py`, not with an uploaded PDF. At
   the HTTP layer, prove once that the route uses the rule.
3. Set up state with commands and read it back from an endpoint. Upload a receipt
   only when reading it is what you test.
4. Do not test:
   - constants and helpers of the tests themselves
   - a data migration that production has already run, or its frozen values against
     today's catalog
   - a label or receipt line that a corpus case already checks

## Use the shared helpers

| Need | Use |
| --- | --- |
| A signed-in member with a household | `anna` fixture; `Home.of(await make_user("Ben"))` for more people |
| A GET inside the household | `Home.get_json(path)`, or `stock`, `lots`, `shopping`, `foods` |
| Stock commands | `Home.send(...)` with `Home.add(...)` or `command(...)` |
| A small PDF receipt | `receipt_pdf(...)` and `Home.read_receipt(...)` |
| An MCP tool call | `mcp_token` fixture and `call_tool(client, token, name, arguments)` |
| The MCP envelope, headers or auth | `mcp_rpc(...)` |

They live in `conftest.py`, `stock_helpers.py` and `mcp_helpers.py`. If you are about
to copy a helper into a second file, move it there. `conftest.py` imports the other
two, so they must not import `conftest.py`.

## Keep each test small

- One behaviour per test, named after it. In a long journey the first failure hides
  the rest. Split it and give each part its own setup.
- Same steps with different values: one parametrized test with readable ids.
- Split a file by topic before it reaches 1,000 lines.

## Keep the suite fast and stable

- Receipts are read in a thread, see `reads_in_a_thread` in `conftest.py`. Mark a
  test `worker_process` only if it needs a process that can be killed.
- A deadline in a test must not include a cold start. Start the worker first, as
  `test_a_pdf_that_takes_too_long_to_read_is_too_large` in `test_pdf.py` does.
- Call code in-process. Do not start pytest or Python in a subprocess for something a
  function call shows.
- Tests that need an app but read no data override `clean_database`, as
  `test_frontend.py` does. Pure tests take no database fixture.
- Fix a flaky test at its cause. Reproduce it first, for example by delaying the slow
  step. Do not add a retry, a sleep or a longer timeout.

## Delete, merge or move tests

- Before deleting, name the test that stays and check that it covers every branch and
  every assertion of the old one. Move what it lacks. A comment or report that says
  "duplicate" is a claim to check.
- After removing a corpus receipt, remove its rows from `receipts/labels.tsv` unless
  another receipt prints the same label.
- After a move, compare `pytest --collect-only -q` before and after. Only the file
  part of the ids may differ. Explain every other difference in the commit message.
- After a rewrite, break the product code on purpose, see the test fail, then restore
  the code.
- Keep moves and rewrites in separate commits.
