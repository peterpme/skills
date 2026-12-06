---
name: amazon-returns
description: "Use when Peter wants his Amazon returns gathered, sorted by drop-off store (Whole Foods, Kohl's, UPS) or turned into a printable sheet or PDF with each return's QR code and a product photo, or wants a new return started (\"what do I need to return\", \"get my returns ready\", \"print my return QR codes\"). Works in the T3 preview browser on his signed-in Amazon account. Not for buying, tracking orders or refund disputes."
compatibility: T3 Code preview tools (preview_open, preview_evaluate, preview_act). macOS with curl and sips. Google Chrome for the PDF.
---

# Amazon returns

Goal: Peter walks out the door with one printed sheet that has every pending return grouped by store, each with its QR code, a photo so he can match the item, and a checkbox. Hard-to-undo steps (starting or cancelling a return) happen only after he answers.

## Rules that matter

- **Peter signs in and clears bot checks himself.** If the tab lands on `/ap/signin` or `/checkpoint/` ("I am human"), stop and ask him to do it in the preview tab. Never type his password and never click the checkbox: that is defeating Amazon's bot check. Show the tab (`preview_open` with `open: true`) so he can find it.
- **Use your own tab.** If he is driving a tab, `preview_navigate` on it fails. Open a new one with `reuseExistingTab: false`; it shares his session.
- **Go slowly.** Firing many requests at once triggers the bot check. One cart or label page at a time, through a hidden same-origin iframe, is fine (see below). Each `preview_evaluate` has a 15 s limit, so do one page per call.
- **Read the store from the label page, not from memory or Peter's guess.** The list page does not say where an item goes. If his screenshot or wording disagrees with the label ("Merged Plan for Label and Labelless Kohls" means Kohl's), put it where the label says and tell him.
- **Ask before anything that changes his account:** starting a return (reason, packaging, refund method, drop-off), cancelling one. Default pick to offer: Whole Foods drop-off, refund to the original card. Amazon's reason list changes; map his answer to the closest option and say which you picked.
- **Keep it private.** QR codes, order numbers, his address and the UPS label are his. Do not publish them (artifact, gist, tweet) unless he asks for that exact thing. For anything shared publicly, build a demo with fake items and fake codes (see the end).

## Steps

1. **List returns.** Open `https://www.amazon.com/spr/returns/history` (Returns Center → Your Returns). Read `document.body.innerText`. Each block has return date, order #, RMA ID, status, item, price, and a "View return/refund status" link to `/spr/returns/cart?orderId=…`. Keep the ones in the time window Peter gave that are not yet dropped off. "Refund issued" does not mean returned: if he says he still has the item, keep it (Amazon will charge it back otherwise).
2. **Find each label page.** These pages render client-side, so `fetch()` HTML is empty. Load `/spr/returns/cart?orderId=<id>` in a hidden iframe, poll ~8 s for links matching `/spr/returns/label/`, take their `href`s (one per returned item; an order can have several), remove the iframe.
3. **Read each label page** the same way. Text after "Your Return Instructions" gives the store ("any Whole Foods Market store", "Kohl's", "UPS location") and "must be sent by <date>". Images: `alt="QR Code Label"` is the QR (a pre-signed S3 URL, valid 7 days, downloadable with plain `curl`); `alt="Return Mailing Label"` is a UPS label that needs printing (an `amazon.com/documents/download/...` URL that needs his cookies and expires quickly). Product photo: the `_SS160_` image; for a bigger one rewrite the file name to `<id>._AC_SL400_.jpg` on `m.media-amazon.com/images/I/`.
4. **Save files** to `~/Desktop/returns-<YYYY-MM-DD>/img/`: `curl -sf` each QR and photo, then `file` them to make sure they are images. For a cookie-only image (the UPS label), fetch it in the page and trigger a download (`a.download` on a blob URL); `preview_status` lists the saved path under `downloads`. Copy it into `img/`.
5. **Returns Peter adds by screenshot** (other accounts, return summary cards): crop the QR with `sips -c <h> <w> --cropOffset <y> <x>`, then Read the crop to check it is the whole code with a white edge. Find a photo by searching Amazon for the item title (`fetch('/s?k=…')`, first `[data-component-type="s-search-result"] img.s-image`). Say these codes were not scan-tested.
6. **Write `returns.json`** in that folder (schema at the top of `scripts/build-sheet.py`) and run `python3 -I <this skill>/scripts/build-sheet.py ~/Desktop/returns-<date>`. It writes `returns.html` and `returns.pdf`: a summary table, one section per store, two QR cards per row, UPS labels full size on their own page.
7. **Check it like Peter will.** Read the PDF: every item present (n of n), each QR next to the right photo, labels whole. Flag past-due deadlines in the item's `warn`.
8. **Close your tabs** (`t3_preview_close`).

## Report

Answer first (how many returns, where the PDF is), then what needs his attention: wrong-store codes, past deadlines, items Amazon already refunded, codes cut from screenshots. Then the counts per store.

## Public demo version

When Peter wants to show this off, copy the layout, never the data. Make a new folder, invent items, generate QR codes with `qrencode -o qr_N.png -s 8 -m 2 "<joke text or link>"`, use emoji as `photo`, drop the UPS label image, and use made-up order numbers. Render a PNG for posting with Chrome: `--headless=new --screenshot=<out>.png --window-size=1200,<height> --hide-scrollbars file://…/returns.html`. Read the PNG before handing it over to confirm nothing real (name, address, order number, real QR) leaked in.
