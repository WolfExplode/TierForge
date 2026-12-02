# TierForge

TierForge is a local-first tier-list builder that imports TierMaker lists and supported game wikis. Boards are stored as JSON and can be exported as PNG, Markdown, CSV, or a TierMaker remix.

**Try it:** https://tierforge.lilacsummons.xyz/

## Run locally

Requires Node.js 20 or later. Double-click `TierForge.cmd`, or run:

```powershell
npm run serve
```

Local boards are saved in `Saved/`; imported images are cached under `Images/`.

## Import

Open **Import** to load a built-in catalog, paste a TierMaker `/list/` or `/create/` URL, or choose an image folder. You can also merge new entries into the current board or relink existing items without changing tiers, tags, or notes.

The local runtime supports three image modes:

- **Remote:** Keep source URLs.
- **Local files:** Cache images under `Images/catalogs/` or `Images/imports/`.
- **Embedded:** Store image data in the board JSON for portability.

TierMaker remix placements are stored in TierMaker's browser storage, not the URL. If a remix cannot be imported directly, use **Import → Grab from page** and follow the bookmarklet instructions.

PNG exports embed the complete board. Drag the original PNG back into TierForge to restore an editable board; screenshots and re-encoded images may lose this metadata.

PNG item images saved by the local importer also embed their item name, tags, description, notes, and
source URL. Adding those files back to TierForge restores those fields automatically.

## Controls

- Click to select; Shift-click to select a range.
- Drag a selected tile to move the selection.
- Hold `Ctrl` while dropping to repeat the relative move across sub-boards.
- Press `1`–`9` to move items to a tier, or `0` for the pool.
- Press `/` to search, `Ctrl+A` to select matches, `Delete` to remove, and `Ctrl+Z` to undo.
- Double-click a tile to edit it; press `Ctrl+S` to save a named board.

Search terms are combined with AND. Filters include `tag:starter`, `tier:A`, `note:vulnerable`, `-word`, and quoted phrases.

## Build rankings with an agent

Open the board you want to rank. From DevTools or a browser automation tool's script evaluator,
call `window.TierForge.getBoard()` to read the current board, its item and tier IDs, and each
sub-board's placements. Match your source data to the items, then use those IDs to submit the
complete ranking for each sub-board you want to update.

```js
const board = window.TierForge.getBoard();
const act2 = board.subBoards.find(sub => sub.name === 'Act 2');
const bigBang = board.items.find(item => item.name.replace(/\s/g, '').toLowerCase() === 'bigbang');

// Example that ranks Big Bang first in the top tier and leaves the rest in the pool.
await window.TierForge.applyRankings({
  revision: board.revision,
  rankings: [{ subBoardId: act2.id, tiers: { [board.tiers[0].id]: [bigBang.id] } }],
});
```

List item IDs in display order within each tier. Omitted tiers in a submitted sub-board are
cleared and omitted items go to its unranked pool. Other sub-boards are preserved. Submit
multiple entries in `rankings` to update them in one edit. The app validates the whole batch
before changing the board, and **Ctrl+Z** undoes it in one step. If the board changed after
you read it, fetch a fresh revision and rebuild your rankings.

The call waits for autosave and returns ranked and unranked counts by sub-board. Pass
`saveNamed: true` to also write the named board under its current title, as **Ctrl+S** does.
The ranking API runs on the open page in hosted and local mode. Apply rankings outside co-op.

## Deploy

TierForge uses Cloudflare Workers Static Assets:

```powershell
npm install
npm run deploy
```

For Git-connected deployments, leave the build command blank and use `npx wrangler deploy` as the deploy command. No secrets, databases, or manually provisioned Cloudflare resources are required.

Hosted boards use browser `localStorage`, so export important boards before clearing site data or switching devices. Catalog assets are bundled; refresh them with `npm run update:catalogs`.

## Co-op

The hosted site can start an ephemeral co-op room from the current board. Share its eight-character
code or invite link with up to three other people. Moves, edits, cursors, selections, imports, and
per-person undo synchronize in real time. The host can end the room; if the host disconnects for 60
seconds, hosting transfers to the longest-connected guest.

Co-op rooms do not support local-only images. Those cards retain their names and metadata but use a
missing-image placeholder. Rooms are deleted 60 seconds after everyone disconnects, so use **Save a
copy** or Export to keep the result. Co-op is intentionally unavailable in `TierForge.cmd` and
`npm run serve`.
