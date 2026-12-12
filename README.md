# Rootscape — 3D Family Tree

Explore a GEDCOM or Gramps family tree in 3D. You can pan, zoom, tilt and rotate it, switch between generation, year and timeline layouts, and edit it with drag and drop. A REST API lets other tools read and change the same tree.

- **Colours:** males blue, females pink, unknown gender grey.
- **Generations layout:** each row is one generation. Children sit under their parents and partners sit side by side.
- **Years layout:** height is the birth year, and a vertical bar shows each person's lifespan.
- **Timeline layout:** one horizontal lifespan bar per person along a time axis. Rows are grouped by family or sorted by birth.
- **Shapes:** each layout can be shown flat, curved into an arc or wrapped around a cylinder.
- **Alive in year:** fades out everyone not alive in a chosen year. Press play to step through time.
- **Search and lineage:** find anyone, fly to them and highlight their ancestors, descendants or full lineage.
- **Detangle lines:** reorders people within each generation so fewer parent-to-child lines cross. It typically removes 60–80% of crossings.
- **Editing:** drag people to move them. Drop one person onto another to link them as parent, child, partner or sibling. You can also add, edit and delete people, with undo and redo. Saves go back to the GEDCOM file.
- **Import wizard:** upload, paste, or drag onto the window a **GEDCOM** (`.ged`) or **Gramps** (`.gramps`, `.gpkg`, Gramps XML) file. The wizard checks it (counts, gender split, missing dates, broken references) and then opens it.
- **Estimated dates:** missing dates are estimated from relatives and drawn as faint bars.

## Quick start (Docker)

```bash
docker compose up -d --build
open http://localhost:8484
```

Put `.ged` files in `./data` (it is mounted at `/data`) or import them through the wizard. Gramps files (`.gramps`, `.gpkg`) must go through the wizard or `POST /api/import`; the server only lists `.ged` files, so a Gramps file copied into `data/` won't appear. On first run with an empty `data/`, the app shows a welcome screen. From there you can import a file, open the bundled sample or start a new tree.

| Variable      | Default | Purpose |
|---------------|---------|---------|
| `HOST_PORT`   | `8484`  | Host port in `docker-compose.yml` |
| `BIND_ADDR`   | `0.0.0.0` | Host interface to listen on; use `127.0.0.1` for local-only |
| `API_TOKEN`   | *(empty)* | If set, every `/api` request needs `Authorization: Bearer <token>`. The UI asks for the token once and remembers it. |
| `CORS_ORIGIN` | *(empty)* | Set to allow browser calls to the API from another origin |
| `DATA_DIR`    | `/data` | Where GEDCOM files live |

> The compose file listens on all interfaces, so anyone on your network can use the app and the API, and the API can change and delete files. Set `API_TOKEN` (copy `.env.example` to `.env`) to require a token, or set `BIND_ADDR=127.0.0.1` to keep it local.

Without compose:

```bash
docker build -t rootscape .
docker run -d -p 127.0.0.1:8484:8080 -v "$PWD/data:/data" rootscape
```

## Development

```bash
npm install
npm start          # API + built UI on :8080 (run `npm run build` first)
npm run dev        # Vite dev server on :5173, proxies /api to :8080
npm run sample     # regenerate public/samples/ashworth.ged (fictional family)
```

The server has no runtime dependencies; it needs Node 20 or newer. It uses the same parsing, import and editing code as the browser (`src/gedcom.js`, `src/gramps.js`, `src/importers.js`, `src/edit.js`, `src/layout.js`).

## Detangling

By default, people in each generation are ordered by walking the family tree, eldest child first. That keeps families together, but on bigger trees, and wherever people marry across branches, many lines cross.

**Detangle lines** (in the left panel, or press `T`) reorders the tree to reduce those crossings:
- **Reorder each generation:** repeated sweeps up and down the tree move each couple towards the parents and children they connect to.
- **Swap neighbours:** couples next to each other trade places wherever that removes crossings.
- **Flip couples:** each partner moves to the side nearest their own parents.

It keeps the best order it finds. The panel shows the remaining crossings and the improvement. On the bundled sample, crossings drop from 161 to 30; on the 2,157-person Gramps example, from 4,218 to 1,557. It runs in milliseconds.

Notes:
- Detangling changes the Generations and Years views, which share the same left-to-right order. The Timeline view keeps its own row order.
- The setting is saved with the tree's layout and stays on after edits. Turn it off again with **Restore original order**.
- It can be undone with `Ctrl+Z`.
- Positions you dragged by hand in those two views are reset when you detangle, because they were relative to the old order. You're asked first.

## Importing from Gramps

Rootscape reads every file Gramps can export:

| File | What it is |
|---|---|
| `.gramps` | Gramps XML, gzipped. This is the default **Family Trees → Export → Gramps XML**. |
| `.gpkg` | Gramps XML package: a tar.gz holding `data.gramps` plus media. Media files are ignored. |
| `.xml` | Uncompressed Gramps XML |

The importer brings in:
- **People:** names (primary surname; given name and suffix), gender, birth, death and occupation. Baptism, christening, burial and cremation dates stand in when birth or death dates are missing.
- **Families:** parents, children in their recorded order, and marriages.
- **Places:** full place names built from the place hierarchy, e.g. `Leeds, Yorkshire, England`.
- **Dates:**
  - Exact, about, before, after, estimated and calculated dates, plus ranges ("between") and spans ("from … to").
  - Julian dates keep GEDCOM's own Julian marker.
  - Islamic, Hebrew, Persian and French Republican dates become approximate Gregorian years.

**Gramps imports are converted to GEDCOM 5.5.1 and stored as `<name>.ged`.** Editing, saving and the API then work the same as for any other tree. Sources, notes, media, events other than the ones listed above, and private flags are not carried over. Keep your Gramps database as the master copy if you rely on those.

From the API:

```bash
curl -X POST "http://localhost:8484/api/import?filename=family.gramps" --data-binary @family.gramps
```

## Controls

| Action | Mouse | Keyboard |
|---|---|---|
| Rotate / tilt | left-drag | `Q` `E` rotate · `R` `F` tilt |
| Pan | right-drag | `W` `A` `S` `D` / arrows |
| Zoom | wheel (zooms towards the cursor) | `+` `-` |
| Fit everything | | `0` |
| Select / fly to | click / double-click | `/` to search |
| Switch layout | | `1` `2` `3` |
| Detangle lines | | `T` |
| Edit mode | | `Ctrl+E` |
| Undo / redo / save | | `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+S` |

The pad in the bottom-right corner has buttons for rotate, tilt and zoom. Hold a button down to keep it moving. The pad also has Front, 3D and Top preset views.

**Editing (edit mode):**
- Drag a person to move them. Shift-drag moves them along with all their descendants.
- Drop a person onto someone else to open the connect menu. It only offers links that make sense; for example, it won't let you make someone their own ancestor.
- Use the details panel to add a parent, partner, child or sibling, edit details, remove relationships, or delete the person.
- Date fields in the person editor have a **date picker** (the calendar button). It handles the dates genealogy needs:
  - qualifiers: exact, about, before, after, estimated, and *between* ranges
  - partial dates: year only, or month and year
  - a calendar for picking the day

  It writes standard GEDCOM date phrases such as `ABT 3 JUN 1908` or `BET 1840 AND 1845`. You can still type dates; a hint under each field shows how the date was read, or warns if it wasn't recognised.
- Custom positions are saved per layout. For trees stored on the server they go in `data/.layouts/<file>.json`; otherwise they stay in your browser.

---

## REST API

Base URL: `http://localhost:8484/api`. Everything is JSON unless noted otherwise.

Paths use the file name, e.g. `ashworth.ged`. Names must end in `.ged` and may contain only letters, numbers, spaces and `. - _ ( )`.

Person ids are the GEDCOM xrefs without the `@` signs, e.g. `I12`. The API also accepts them with the `@` signs.

**Errors** come back as `{"error": "message", "status": 400}`:

| Status | Meaning |
|---|---|
| 400 | Bad input |
| 401 | Missing or wrong token |
| 404 | File or person not found |
| 409 | Impossible relationship |
| 412 | ETag mismatch |
| 413 | Body too large (over 200 MB) |
| 422 | Body is not a GEDCOM or Gramps file |

**Concurrency:** every response that reads or writes a file includes an `ETag`. Send it back in `If-Match` on writes. If the file changed in the meantime, the write fails with `412` instead of overwriting someone else's edits. Writes to the same file are also queued one after another on the server.

### Service

| Method | Path | Description |
|---|---|---|
| GET | `/api` | API name and version |
| GET | `/api/health` | `{ ok, version, dataDir }`, used by the Docker health check |

### Files

| Method | Path | Description |
|---|---|---|
| GET | `/api/files` | List GEDCOM files: `{ files: [{ name, size, modified, people, families }] }` |
| GET | `/api/files/:name` | Raw GEDCOM text, with an `ETag` header |
| PUT | `/api/files/:name` | Create or replace a file. The body can be GEDCOM text (UTF-8, UTF-16 or ANSI) or a Gramps file (`.gramps`, `.gpkg` or XML); Gramps input is converted to GEDCOM. Returns `201` if the file is new, `200` if it was replaced, with `format` set to `gedcom`, `gramps` or `gpkg`. The previous version is kept as `:name.bak`. |
| POST | `/api/import?filename=x.gpkg` | Import a GEDCOM or Gramps file from the raw request body. It is stored as `x.ged`. Add `&name=other.ged` to pick the stored name, and `&overwrite=true` to replace an existing file (otherwise you get `409`). Returns `201` with counts, header info and the number of broken references. |
| DELETE | `/api/files/:name` | Delete a file and its saved layout. Returns `204`. |
| GET | `/api/files/:name/layout` | Custom node positions saved by the UI: `{ generations: { "@I1@": [du, dv] }, years: {…}, timeline: {…} }` |
| PUT | `/api/files/:name/layout` | Replace those positions |

```bash
# upload a GEDCOM
curl -X PUT --data-binary @family.ged -H 'content-type: text/plain' http://localhost:8484/api/files/family.ged

# upload a Gramps export; it is converted and stored as GEDCOM under the name in the URL
curl -X PUT --data-binary @family.gpkg http://localhost:8484/api/files/family.ged
```

### Reading a tree

| Method | Path | Description |
|---|---|---|
| GET | `/api/trees/:name` | Summary: counts, generations, gender split, living count, birth-year range, top surnames, header info, broken references |
| GET | `/api/trees/:name/people` | List people (see query parameters below) |
| GET | `/api/trees/:name/people/:id` | One person with their relatives |
| GET | `/api/trees/:name/people/:id/ancestors?depth=n` | Ancestors, each with a `depth` (1 = parents) |
| GET | `/api/trees/:name/people/:id/descendants?depth=n` | Descendants, each with a `depth` (1 = children) |
| GET | `/api/trees/:name/families` | All families: `{ id, husband, wife, children, marriage }` |
| GET | `/api/trees/:name/alive?year=1900` | Everyone alive in that year (estimated dates included) |
| GET | `/api/trees/:name/export.json` | The whole tree as JSON (people and families) |

**Query parameters for `GET /people`:**

| Parameter | Effect |
|---|---|
| `q` | Searches name, birthplace and id; every word must match |
| `sex` | `M`, `F` or `U` |
| `surname` | Exact surname |
| `generation` | Generation number; 1 is the oldest |
| `living` | `true` or `false` |
| `bornAfter`, `bornBefore` | Birth year range |
| `sort` | `birth` or `name` |
| `limit` | Page size, at most 1000 (default 100) |
| `offset` | Where the page starts |

A person looks like this:

```json
{
  "id": "I47",
  "name": "Leo Edward Ravenscroft",
  "given": "Leo Edward",
  "surname": "Ravenscroft",
  "sex": "M",
  "birth": { "date": "1909", "year": 1909, "approximate": false, "place": "Little Fennick, Norfolk" },
  "death": { "date": "23 JUL 2003", "year": 2003, "approximate": false, "place": null },
  "occupation": null,
  "living": false,
  "generation": 8,
  "estimated": { "birthYear": 1910, "deathYear": 2004, "birthIsEstimate": false, "deathIsEstimate": false },
  "parents": [], "spouses": ["I48"], "children": ["I60", "I61"], "siblings": []
}
```

`date` is the original GEDCOM date phrase, e.g. `ABT 1850` or `BET 1840 AND 1845`. `year` is that date as a number.

### Changing a tree

These endpoints load the file, apply the change and save the GEDCOM again. Tags the app doesn't model, such as sources, notes and media, are kept. Send `If-Match: <etag>` to guard against overwriting other changes.

| Method | Path | Body | Description |
|---|---|---|---|
| POST | `/api/trees/:name/people` | person fields | Create a person. Returns `201`, the new person and a `Location` header. |
| PATCH | `/api/trees/:name/people/:id` | some person fields | Change only the fields you send |
| DELETE | `/api/trees/:name/people/:id` | | Delete a person and their links. Returns `204`. |
| POST | `/api/trees/:name/relationships` | `{ "type", "from", "to" }` | Link two people (see types below) |
| DELETE | `/api/trees/:name/relationships?from=I1&to=I2` | | Remove any direct link between two people. Returns `204`. |

**Person fields:**

| Field | Notes |
|---|---|
| `given`, `surname` | Or send `name` instead, e.g. `"John /Smith/"` or `"John Smith"` |
| `sex` | `M`, `F` or `U` |
| `birthDate`, `deathDate` | GEDCOM date phrases, e.g. `12 MAR 1901`, `ABT 1850` |
| `birthPlace`, `deathPlace`, `occupation` | Free text |
| `deceased` | `true` marks someone as dead when no death date is known |

**Relationship types:**

| `type` | Meaning |
|---|---|
| `parent` | `from` is a parent of `to` |
| `child` | `from` is a child of `to` |
| `spouse` | `from` and `to` are partners |
| `sibling` | `from` and `to` are siblings |

The server refuses links that make no sense with `409`: someone becoming their own ancestor, a third parent, or a partnership between a person and their direct ancestor or descendant.

```bash
T=http://localhost:8484/api/trees/ashworth.ged

# add a person, then make them a child of I1
curl -X POST $T/people -H 'content-type: application/json' \
     -d '{"given":"Ada","surname":"Ashworth","sex":"F","birthDate":"ABT 1760","birthPlace":"Halden, Yorkshire"}'
curl -X POST $T/relationships -H 'content-type: application/json' \
     -d '{"type":"child","from":"I235","to":"I1"}'

# update safely using the ETag
ETAG=$(curl -sI $T/people/I235 | grep -i etag | cut -d' ' -f2 | tr -d '\r')
curl -X PATCH $T/people/I235 -H "if-match: $ETAG" -H 'content-type: application/json' -d '{"occupation":"Weaver"}'

# who was alive in 1850?
curl "$T/alive?year=1850" | jq '.total'
```

> If you have the same file open in the UI, saving from the UI after an API change prompts you before it overwrites.

## Project layout

```
server/server.js   zero-dependency Node HTTP server: static UI + REST API
src/gedcom.js      GEDCOM parser, date parsing, date estimation
src/gramps.js      Gramps XML importer (+ tiny XML parser, tar reader)
src/importers.js   format detection: GEDCOM / .gramps / .gpkg → model + GEDCOM text
src/layout.js      generation assignment, tree ordering, per-layout coordinates
src/edit.js        editing operations, undo history, GEDCOM writer
src/wrap.js        flat / arc / cylinder projection
src/viewer.js      three.js scene: instanced nodes, lifespan bars, links, labels, picking, dragging
src/wizard.js      import wizard
src/main.js        UI wiring
scripts/           sample generator
```

The sample tree (`public/samples/ashworth.ged`) is entirely fictional.
