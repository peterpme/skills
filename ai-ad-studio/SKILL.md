---
name: ai-ad-studio
description: "When the user wants a static ad they can edit, or asks to make a Facebook, Instagram or Meta ad from product photos and a one-line brief, to split a finished ad into layers, or for an AdCreative.ai or Canva-style ad maker: layered static ads, editable AI ads, product ads for a sale or a holiday. Deploys AI Ad Studio on Graphed: Claude plans the copy and layout, Nano Banana makes a text-free scene with the real product, and the app splits it into a clean background, a product cutout and live text layers (headline, benefits, CTA) in a browser editor that exports a PNG. About 10 credits an ad: say the cost and get a yes before the first one. For ad ideas from a brand's Ad Library, see static-ads; for competitors' ads, see ad-spy. Also /graphed:ai-ad-studio."
argument-hint: "[product images + brief, e.g. \"~/Desktop/wallet.jpg, Ridge Facebook ad for Christmas, 4:5\" | a flat ad to split]"
---

# AI Ad Studio

A static ad app the agent deploys into the user's own Graphed project. One small Node process serves the editor and
the JSON API and runs the job worker (up to 3 ads at once). Postgres holds the ads (each ad is one JSON document of
layers); project object storage holds every image. The app is private behind the Graphed gateway (graphed.com
login). There are no public paths.

```bash
<skill-dir>/scripts/deploy.sh --account <act_…>               # deploy or update (apps/ai-ad-studio in the cwd)
graphed exec --project ai-ad-studio --account <act_…> -- sh -c 'node smoke.mjs; sleep 4'   # cloud check, free
graphed exec --project ai-ad-studio --account <act_…> -- sh -c 'node cli.mjs list; sleep 4'
```

Find the account id with `graphed --format json accounts list`. `deploy.sh` copies `<skill-dir>/app/` to
`apps/<slug>/`, runs the offline tests, and deploys. Re-running it updates the same project; the data stays.
Flags: `--slug`, `--name`, `--dir`, `--dry-run`. `graphed exec` often drops short output: keep the `; sleep 4`.

## How one ad is made

**Generate** (brief + up to 6 reference images, 1:1, 4:5 or 9:16):

1. **Plan.** Claude Sonnet (Graphed LLM proxy) sees the brief and the images and writes the ad: a title, the copy
   blocks (headline lines with `[bracket]` words on a highlight box, a benefits row, a CTA) with a box for each on a
   0-1000 grid, an accent color, and a **text-free** scene prompt that keeps the text zones empty.
2. **Scene.** Nano Banana 2 (`kie:nano-banana-2`, or Pro) renders the scene with the reference images, so the real
   product keeps its shape and color.
3. **Split**, both at once:
   - a Nano Banana edit "remove the product" gives the clean background plate;
   - BiRefNet (`fal:fal-ai/birefnet/v2`) gives the alpha of every object in the scene (product and props).
4. **Product cutout** (`lib/mask.mjs`): pixels that changed between the scene and the plate are the product. That
   region picks the product out of the BiRefNet alpha, so props (a plant, a gift box) stay in the background.
5. **Document**: background = the plate, the product as its own image layer, every copy block as live text.

**Split a flat ad** (upload a finished ad): Gemini Flash reads every text block (text, box, font, weight, size,
colors, highlight boxes), a Nano Banana edit removes all the text, then steps 3-5. The ad keeps its own shape: a
1:1, 4:5 or 9:16 ad gets that canvas, any other (a 1.91:1 link ad) a canvas 1080 wide at its own ratio.

## Cost (say it before the first ad)

1 credit = 1¢. The page shows the cost next to Generate.

| Step | Credits |
|------|---------|
| Plan (Sonnet) or read a flat ad (Gemini Flash) | about 1 |
| Nano Banana 2 image, 1K | 4.6 each, 2 per ad (scene + clean plate) |
| Nano Banana Pro image, 1K | 10.35 each, 2 per ad |
| BiRefNet cutout | 0.5 |
| Rewrite with AI (4 copy options) | about 0.5 |
| Remove background on an image layer | 0.5 |
| **One ad, Nano Banana 2** | **about 10-11** |
| **One ad, Nano Banana Pro** | **about 22** |

## Default run

1. **Ask first.** The product images (a clean product photo works best; a logo or a past ad for the brand look
   helps), the brief (product, offer, occasion, audience), the size (1:1 feed, 4:5 feed, 9:16 stories / reels),
   and how many variations. Say the cost (table above) and get a yes.
2. **Deploy** (once per account), run the smoke check, and give the user the URL.
3. **Make the ads.** Either the user does it on the page (Create tab: drop images, type the brief, pick the size
   and model, Generate), or from the terminal:
   ```bash
   graphed dev run --project <slug> --account <act_…> -- node apps/<slug>/scripts/upload.mjs ~/Desktop/wallet.jpg ~/Desktop/logo.png
   graphed exec --project <slug> --account <act_…> -- sh -c 'node cli.mjs generate "Ridge wallet Facebook ad for Christmas, 20% off" --refs <key1>,<key2> --aspect 4:5; sleep 4'
   ```
   Split a flat ad: upload it the same way, then `node cli.mjs split <key>`.
4. **Wait.** About 1-2 minutes an ad. `node cli.mjs list` shows each ad's stage; `node cli.mjs show <id>` shows the
   plan, the layers and any error. `node cli.mjs retry <id>` runs a failed ad again (paid steps that finished are
   not paid again).
5. **Check before you report.** Download the scene (`graphed storage download <original key from show>`) and look at
   it: the product looks like the reference, no text or garbled letters in the scene, and the text zones are empty.
   Then open the ad in the editor: the product layer moves on its own and the background under it is clean.
6. **Report.** The app URL with `#ad/<id>` for each ad, its title and credits, and what you are not sure about.
   Tell the user to finish in the editor (move the product, change words) and to press Export PNG.

## What the user sees

- **Topbar**: ad title, 1:1 / 4:5 / 9:16 (layers keep their place), undo / redo, saved state, Compare original
  (or hold C), Export PNG (1080 wide).
- **Left**: Create tab (reference images: upload, drag or paste; brief; model; Generate with the cost; "Upload flat
  ad to split into layers"; the Layers list: show / hide, lock, drag to reorder) and Your ads (thumbnails, delete,
  New blank ad).
- **Canvas**: click to select (transparent pixels of the product fall through to the layer below), drag to move
  (snaps to the centre lines), corners to scale, top dot to rotate. Keys: ⌘Z / ⌘⇧Z, ⌘D duplicate, Backspace
  delete, arrows nudge, Esc deselect. Bottom bar: checkerboard, zoom, Fit, + Add image.
- **Inspector**: text layers have font (10 web fonts), weight, align, text, size and color per line, highlight
  color, line box, wrap width, shadow, scale / rotation / opacity, and **Rewrite with AI**. Image layers have
  replace, **Remove background**, flip, use as background, scale / rotation / opacity. Canvas panel: + Add
  headline, + Add benefits row, + Add CTA button, + Upload image.

Text layer kinds: `stack` (lines; `[words]` sit on a highlight box), `row` (columns with dividers, `\n` breaks a
column), `button` (pill). A new ad's text carries a `fit` box: on first open each block is scaled to the box the
model planned, once the web fonts have loaded.

## Rules the app follows (do not undo them)

- **The scene is always text-free.** All copy is live text in the editor. Image models misspell words; a word baked
  into the scene cannot be edited.
- **One renderer.** The canvas on screen and the exported PNG use the same draw code, so the export matches what the
  user sees.
- **Images go through the app** (`/media/<key>`, same origin). A signed storage URL taints the canvas and Export
  PNG then fails.
- **The product cutout needs both signals.** The scene-vs-plate difference alone keeps shadows and changed
  background pixels; BiRefNet alone keeps every prop. A cutout that covers more than 75% of the scene is dropped
  (the plate edit changed the whole picture), and the ad keeps the full scene as its background. When the plate or
  the cutout fails, there is no product layer either, and the editor says why when the ad opens.
- **Boxes stay inside the canvas.** Planned boxes are clamped to a 1.5% margin and grown to fit their text.
- **Every Tools call has an idempotency key** that starts with a hash of the project's own database, so a worker
  restart never pays twice and two installs on one account never share results. A dropped connection retries the
  same run, never a new one. Running ads with no heartbeat for 2 minutes go back in the queue (checked every
  minute), and the plan is saved before the scene is paid for, so a resumed ad or a Retry reuses the same plan.

## Limits

- Generation needs cloud storage: kie fetches the reference images by signed URL. A local run without
  `graphed dev run` can only edit.
- Nano Banana keeps the product close to the reference, not pixel-exact. Small text on the product (a logo, a label)
  can change. For an exact product, upload a clean cutout and place it with + Upload image.
- The clean plate is an AI edit: where the product stood, the background is painted in, and its edges can be soft.
- Upload cap 25 MB; images are stored at most 2048 px. The scene is 1K (about 1024 px on the long side), drawn at
  1080 wide in the editor.
- English-first prompts. Other languages work for the copy but are not tested.
- Models: `google/gemini-2.5-flash` is gone from OpenRouter (Dec 2026); the reader uses `google/gemini-3.8-flash`.
  Change models with `PLANNER_MODEL` / `READER_MODEL` (see `env.example`).

## Data

Postgres `ads`: id, title, mode (generate | split | blank), prompt, refs (storage keys), source_key, aspect, model,
status (queued | running | done | error), stage, error, original_key, thumb_key, **doc** (the layered ad: size,
background color, layers), plan (what the LLM planned or read), credits. Storage: `uploads/` (reference images and
flat ads), `ads/<id>/` (scene, clean plate, product cutout, thumbnails).

`node cli.mjs sql "select id, title, credits from ads order by id desc limit 10"` reads it (SELECT / WITH only).

## Develop

`npm test` (offline, no paid calls: product cutout on a synthetic scene, document building, server routes, the CLI).
Local editor with no cloud: `node scripts/seed-demo.mjs <dir with scene.png plate.png cut.png blocks.json>`, then
`node server.mjs` (PGlite + `.data/storage`). Local with real tools:
`graphed dev run --account <act_…> --project <slug> -- node server.mjs` (see `env.example`).

## About Graphed

Graphed is a marketing cloud. It includes the infrastructure for an agent to do marketing: a data warehouse, data pipelines, a Postgres database, cron jobs, runtime servers, a tool catalog, custom domains, and internal app tooling.
