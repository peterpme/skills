#!/usr/bin/env python3
"""Build a printable returns sheet (HTML + PDF) from a returns.json file.

Usage: build-sheet.py <folder>

<folder>/returns.json:
{
  "title": "Amazon returns",            # optional
  "date": "Dec 6, 2026",
  "items": [
    {"store": "Whole Foods",            # any drop-off name; sections keep first-seen order
     "title": "Beats 240W USB-C cable, 10 ft",
     "meta": "$14.73 · Order 113-... · Return by Feb 1, 2027",
     "qr": "img/qr_beats.png",          # QR image path relative to <folder>; omit for label-only returns
     "photo": "img/beats.jpg",          # image path, or a single emoji
     "short": "Beats 10 ft cable",      # optional, used in the summary table
     "warn": "Deadline was Dec 5."}     # optional
  ],
  "labels": [{"store": "UPS", "image": "img/kc_label.png"}],   # optional, printed full size at the end of that store's section
  "notes": {"Whole Foods": "Show each QR to an associate or scan it at the kiosk."}  # optional
}

Writes <folder>/returns.html and, when Chrome is installed, <folder>/returns.pdf.
"""
import html, json, os, pathlib, shutil, subprocess, sys

DEFAULT_NOTES = {
    "Whole Foods": "Show each QR to a store associate or scan it at the returns kiosk. No box or label needed.",
    "Kohl's": "Show each QR at the Amazon Returns counter or kiosk. No box or label needed.",
    "UPS": "Box it, cut out the label, tape it flat on top over any old labels, drop it at any UPS location.",
}

CSS = """
@page{size:letter;margin:0.4in}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#000;font:11pt/1.3 -apple-system,system-ui,Helvetica,Arial,sans-serif}
main{max-width:7.7in;margin:0 auto;padding:16px}
h1{font-size:18pt;margin:0 0 2pt}
.sub{margin:0 0 10pt;font-size:10pt}
section+section{break-before:page}
h2{font-size:14pt;margin:0 0 2pt;padding:4pt 0;border-bottom:2pt solid #000}
.note{font-size:9.5pt;margin:2pt 0 8pt}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:8pt}
.card{border:1pt solid #000;border-radius:6pt;padding:8pt;break-inside:avoid;display:grid;grid-template-columns:1.6in 1fr;gap:8pt;align-items:start}
.card.noqr{grid-template-columns:1fr}
.qr img{width:1.6in;height:1.6in;image-rendering:pixelated;display:block}
.p{width:0.9in;height:0.9in;object-fit:contain;display:block;margin-bottom:4pt}
.emoji{width:0.9in;height:0.9in;font-size:0.7in;line-height:0.9in;text-align:center;margin-bottom:4pt}
.t{font-weight:700;font-size:10pt}
.m{font-size:8.5pt}
.box{display:inline-block;width:11pt;height:11pt;border:1.2pt solid #000;vertical-align:-2pt;margin-right:4pt}
.warn{font-size:8.5pt;font-weight:700;border:1pt solid #000;padding:2pt 4pt;margin-top:4pt}
.label{break-before:page}
.label img{width:100%;max-width:6in;display:block;margin:0 auto;border:1pt dashed #000}
.summary{width:100%;border-collapse:collapse;font-size:10pt;margin:0 0 10pt}
.summary td,.summary th{border-bottom:1pt solid #000;padding:3pt 4pt;text-align:left}
@media screen{body{background:#eee}main{background:#fff;margin:16px auto}}
@media (max-width:600px){.grid{grid-template-columns:1fr}}
"""

e = html.escape


def photo(p):
    if not p:
        return ""
    if os.path.splitext(p)[1]:
        return f'<img class="p" src="{e(p)}" alt="">'
    return f'<div class="emoji">{e(p)}</div>'


def card(it):
    warn = f'<div class="warn">{e(it["warn"])}</div>' if it.get("warn") else ""
    body = (f'<div>{photo(it.get("photo"))}<div class="t"><span class="box"></span>{e(it["title"])}</div>'
            f'<div class="m">{e(it.get("meta", ""))}</div>{warn}</div>')
    if it.get("qr"):
        return f'<div class="card"><div class="qr"><img src="{e(it["qr"])}" alt="QR code"></div>{body}</div>'
    return f'<div class="card noqr">{body}</div>'


def main(folder):
    d = pathlib.Path(folder)
    data = json.loads((d / "returns.json").read_text())
    items = data["items"]
    stores = list(dict.fromkeys(it["store"] for it in items))
    notes = {**DEFAULT_NOTES, **data.get("notes", {})}
    labels = data.get("labels", [])
    for it in items:
        for k in ("qr", "photo"):
            p = it.get(k)
            if p and os.path.splitext(p)[1] and not (d / p).exists():
                sys.exit(f"missing {k} for {it['title']!r}: {p}")

    rows = []
    for s in stores:
        n = sum(it["store"] == s for it in items)
        names = "; ".join(it.get("short", it["title"]) for it in items if it["store"] == s)
        rows.append(f"<tr><td>{e(s)}</td><td>{n}</td><td>{e(names)}</td></tr>")

    sections = []
    for s in stores:
        mine = [it for it in items if it["store"] == s]
        lab = "".join(f'<div class="label"><img src="{e(l["image"])}" alt="{e(s)} label"></div>'
                      for l in labels if l["store"] == s)
        word = "item" if len(mine) == 1 else "items"
        sections.append(
            f'<section><h2>{e(s)} · {len(mine)} {word}</h2><p class="note">{e(notes.get(s, ""))}</p>'
            f'<div class="grid">{"".join(card(it) for it in mine)}</div>{lab}</section>')

    title = data.get("title", "Amazon returns")
    doc = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Returns checklist</title><style>{CSS}</style></head>
<body><main>
<h1>{e(title)}: {len(items)} items</h1>
<p class="sub">{e(data.get("date", ""))}. Check the box as you hand each item over. Bring each item in its original product packaging.</p>
<table class="summary"><tr><th>Stop</th><th>Items</th><th>What</th></tr>{"".join(rows)}</table>
{"".join(sections)}
</main></body></html>
"""
    out = d / "returns.html"
    out.write_text(doc)
    print(f"wrote {out} ({len(items)} items, stores: {', '.join(stores)})")

    chrome = next((c for c in ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                               shutil.which("google-chrome"), shutil.which("chromium")] if c and os.path.exists(c)), None)
    if not chrome:
        print("no Chrome found; print returns.html from a browser instead")
        return
    pdf = d / "returns.pdf"
    subprocess.run([chrome, "--headless=new", "--disable-gpu", "--no-pdf-header-footer",
                    f"--print-to-pdf={pdf}", out.resolve().as_uri()],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f"wrote {pdf}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
