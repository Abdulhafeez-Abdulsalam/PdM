# ADR-0018: Importing a plant from the plant workbook

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

PdM ran on one built-in plant: 12 invented sites generated from a catalog. To show it to a company on its own equipment, someone had to edit code. We already had a plant workbook (Excel) with one definition of its sheets and columns (`plant-workbook.ts`): an export of the running plant and a blank template of the data a plant supplies. The missing piece was reading a filled-in template back in.

## Options considered

- **Parse the Excel file on the server.** Rejected: the server would need a spreadsheet parser and would take uploads of user files; the browser already has what it needs.
- **A table per kind of record for the imported plant.** Rejected for now: the command log already brings everything back, and the bigger storage redesign (WP-42) is a separate decision.

## Decision

1. **One set of rules, run twice.** `checkPlantWorkbook` (in the contracts) checks the file in the browser, for instant feedback with sheet, row and column. `checkPlantDefinition` checks again in the simulation before it loads anything, so a hand-made request can't slip a bad plant in. Both are the same code.
2. **The browser reads the .xlsx; the server receives JSON.** Excel parsing (fflate plus the browser's XML parser) stays out of the server. The server only takes a `PlantDefinition`, validated by its schema, at most 16 MiB (a larger limit for these two endpoints only).
3. **An import is an ordinary change.** `data.importPlant` and `data.resetPlant` are POST requests: audited, sent to the server's command log, and replayed on restart like any other change (ADR-0015). No new table. Only System Admin may do either (`admin.manage`). Checking (`data.previewPlant`) is a read and open to anyone who can see the page.
4. **Same simulation, different plant.** `buildImportedWorld` builds the world from the definition. A sensor whose signal and quantity match one the simulation models gets that model (realistic readings, faults); any other reads a steady value inside its limits. Faults are only placed where the asset has a sensor that shows them. The backend's `load()` rebuilds every per-plant store; the audit log, the clock, the simulation settings and people's roles carry over, and open live connections are pointed at the new plant.
5. **The built-in plant is untouched.** It is still built from the catalog with the same random draws, so every existing test and the asset CSV come out identical.

## Consequences

- ✅ A company's plant can be loaded from a file, with every problem explained, in both demo and server mode.
- ✅ The round trip works: export the plant, import it, get the same plant back (a test checks this).
- ❌ Switching starts the old plant's records afresh (they stay in the command and audit logs, not on screen). Going back to the demo plant gives a fresh one.
- ❌ In demo mode the import lasts until the page reloads.
- ❌ Imported plants have no climate or size data, and unmodelled signals read flat values.

These are tracked in `docs/weak-points.xlsx` (WP-52 to WP-58).
