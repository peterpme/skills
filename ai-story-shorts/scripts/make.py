#!/usr/bin/env python3
"""AI story short: story.json -> voice -> word times -> character sheets -> stills (GPT Image 2.5) -> clips (Seedance 2.5)
-> music -> edit (edit.py). Every vendor call is a Graphed Tool, billed in Graphed credits.

  make.py estimate <dir>      cost estimate from story.json, no paid calls
  make.py sheets   <dir>      character model sheets only (look at them before the full run)
  make.py run      <dir>      everything; finished steps are cached, so a re-run only redoes what is missing
  make.py redo     <dir> s03 s07   delete those shots (still + clip) and make them again, then re-edit

Options: --account <id> --project <slug> (or GRAPHED_ACCOUNT / GRAPHED_PROJECT; saved after the first run),
         --res 480p|720p (Seedance, default 480p), --parallel N (shots at once, default 4)."""
import argparse, json, math, os, random, re, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

SKILL = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAVED = os.path.expanduser("~/.config/graphed/ai-story-shorts.json")
IMG_TOOL = "kie:gpt-image-2-5-flare-image-to-image"
VID_TOOL = "bytedance:seedance-2-5"
VID_FALLBACK = "kie:bytedance/seedance-2-5"
TTS_TOOL = "fal:fal-ai/minimax/speech-02-hd"
MUSIC_TOOL = "fal:fal-ai/elevenlabs/music"
# credits (1 credit ~ 1 cent), Graphed catalog rates, Dec 2026
RATE = {"480p": 11.95, "720p": 26.565, "still": 3.45, "sheet": 7.0, "music_min": 69.0, "tts_1k": 11.5, "words_s": 0.144}

STYLE = ("Match the rendering style of the style reference images: a modern adult-animation look like a hand-inked cartoon cel. "
         "Thin warm sepia-black ink outlines with a slight hand wobble, flat colour fills with hard-edged two-tone shading, "
         "salmon / hot-pink skin on every character, cobalt and periwinkle blues, cream, gold and red accents, "
         "short tick-mark texture for hair, stubble, pores, fabric weave and wood grain, rich patterned cloth, "
         "warm cinematic light with soft bloom and a light film grain, painterly atmospheric backgrounds with depth. "
         "Caricature proportions: big lumpy heads, small features crowded in the middle, small hooded eyes with lilac whites. "
         "Use the style reference images ONLY for drawing style, palette, texture and lighting; never copy a person, face, clothing, "
         "vehicle, setting or text from them. If a character model sheet is given, draw that character exactly as on the sheet. "
         "Absolutely no text, no captions, no subtitles, no letters, no logos, no signs with words, no watermark.")
MOTION = ("2D hand-drawn cartoon animation. Keep the exact art style, colours, ink line work and character designs of the first frame. "
          "Snappy, expressive cartoon acting with quick poses and overshoot. No text, no captions, no new characters. ")
STYLE_REFS = {"ext": ["day-exterior", "night-street"], "int": ["interior-desk", "interior-shop"], "night": ["night-street", "interior-shop"]}
CTX = {}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# ---------------------------------------------------------------- Graphed CLI
def g(*args, scoped=True):
    cmd = ["graphed", *args] + (["--account", CTX["account"], "--project", CTX["project"]] if scoped else [])
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"graphed {' '.join(args[:3])}: {r.stderr.strip()[:500]}")
    return r.stdout.strip()


def preflight():
    """Stop before any paid call if a local tool is missing."""
    miss = [t for t in ("ffmpeg", "ffprobe", "graphed") if subprocess.run(["which", t], capture_output=True).returncode]
    if subprocess.run([sys.executable, "-c", "import numpy, PIL"], capture_output=True).returncode:
        miss.append(f"numpy + pillow for {sys.executable} (pip3 install numpy pillow)")
    if miss:
        sys.exit("Missing: " + ", ".join(miss))


def resolve_context(a):
    saved = json.load(open(SAVED)) if os.path.exists(SAVED) else {}
    acct = a.account or os.environ.get("GRAPHED_ACCOUNT") or saved.get("account")
    if not acct:
        accts = json.loads(g("--format", "json", "accounts", "list", scoped=False))["accounts"]
        if len(accts) != 1:
            sys.exit("Pick a Graphed account with --account:\n" + "\n".join(f"  {x['id']}  {x['name']}" for x in accts))
        acct = accts[0]["id"]
    proj = a.project or os.environ.get("GRAPHED_PROJECT") or (saved.get("project") if saved.get("account") == acct else None)
    if not proj:
        projs = json.loads(g("--format", "json", "projects", "list", "--account", acct, scoped=False))["projects"]
        if len(projs) != 1:
            sys.exit("Pick a Graphed project (for storage + tool runs) with --project:\n" + "\n".join(f"  {x['slug']}" for x in projs[:30]))
        proj = projs[0]["slug"]
    CTX.update(account=acct, project=proj)
    os.makedirs(os.path.dirname(SAVED), exist_ok=True)
    json.dump({"account": acct, "project": proj}, open(SAVED, "w"))
    log(f"account {acct} · project {proj}")


def upload(path, key):
    g("storage", "upload", path, key)
    return g("storage", "url", key, "--expires-in", "3600")  # storage refuses links over 1 h


def run_tool(tool, body, out, timeout=900):
    """graphed tools run --wait, then poll if --wait timed out. Retries rate limits and 5xx (a failed run bills nothing)."""
    bf = out + ".body.json"
    json.dump(body, open(bf, "w"), indent=1)
    last = ""
    for attempt in range(5):
        if os.path.exists(out):
            os.remove(out)
        r = subprocess.run(["graphed", "tools", "run", tool, "--body-file", bf, "--wait", "--timeout", str(timeout), "--out", out,
                            "--account", CTX["account"], "--project", CTX["project"]], capture_output=True, text=True)
        lg = r.stdout + r.stderr
        run = re.search(r"trn_[a-z0-9]+", lg)
        tries = 0
        while (not os.path.exists(out) or os.path.getsize(out) == 0) and run and "ended in failed" not in lg and tries < 45:
            time.sleep(20)
            tries += 1
            rr = subprocess.run(["graphed", "tools", "get", run.group(0), "--out", out, "--account", CTX["account"],
                                 "--project", CTX["project"]], capture_output=True, text=True)
            lg += rr.stdout + rr.stderr
        open(out + ".log", "w").write(lg)
        if os.path.exists(out) and os.path.getsize(out) > 0:
            return out
        last = lg[-500:]
        if not re.search(r"\b50[0234]\b|timeout|ECONNRESET|Internal Server Error|rate|frequency|too high|try again", lg, re.I):
            break
        time.sleep(20 * (attempt + 1) + random.uniform(0, 15))
    last = re.sub(r"\s+", " ", last)
    raise RuntimeError(f"{tool} failed: {last}")


def fetch(url, path):
    """Download to a temp file and rename it only when complete, so a broken download is never cached as done."""
    tmp = path + ".part"
    urllib.request.urlretrieve(url, tmp)
    if os.path.getsize(tmp) == 0:
        os.remove(tmp)
        raise RuntimeError(f"empty download for {os.path.basename(path)}")
    os.replace(tmp, path)
    return path


def image(path, prompt, refs, aspect="9:16", res="1K"):
    if os.path.exists(path):
        return path
    out = path + ".res.json"
    run_tool(IMG_TOOL, {"prompt": prompt, "input_urls": refs, "aspect_ratio": aspect, "resolution": res}, out, 600)
    d = json.load(open(out))
    url = (d.get("resultUrls") or (d.get("data") or {}).get("resultUrls") or [None])[0]
    if not url:
        raise RuntimeError(f"no image url: {str(d)[:300]}")
    return fetch(url, path)


def video(path, first_frame_url, prompt, seconds, res):
    if os.path.exists(path) and os.path.getsize(path) > 10000:
        return path
    # first-frame Seedance must use the adaptive ratio (the still's own 9:16); 9:16 is refused
    body = {"prompt": prompt, "first_frame_url": first_frame_url, "resolution": res, "ratio": "adaptive", "duration": seconds,
            "generate_audio": False, "watermark": False, "output_format": "mp4"}
    try:
        tmp = path + ".result"
        run_tool(VID_TOOL, body, tmp, 900)
        if open(tmp, "rb").read(64).lstrip().startswith(b"{"):
            d = json.load(open(tmp))
            fetch(d.get("url") or d.get("video_url"), path)
        else:  # the tool wrote the video file itself
            os.replace(tmp, path)
    except Exception as e:
        log("BytePlus failed, using kie:", str(e)[:160])
        kb = {"prompt": prompt, "first_frame_url": first_frame_url, "resolution": res, "aspect_ratio": "adaptive",
              "duration": seconds, "generate_audio": False, "output_format": "mp4"}
        out = path + ".kie.json"
        run_tool(VID_FALLBACK, kb, out, 1200)
        d = json.load(open(out))
        fetch((d.get("resultUrls") or [None])[0], path)
    return path


# ---------------------------------------------------------------- story + timing
def load_story(d):
    st = json.load(open(os.path.join(d, "story.json")))
    for k in ("title", "text", "characters", "shots"):
        if k not in st:
            sys.exit(f"story.json needs '{k}'")
    for i, s in enumerate(st["shots"]):
        for c in s.get("ch", []):
            if c not in st["characters"]:
                sys.exit(f"shot {i+1}: unknown character '{c}'")
        if s.get("st", "int") not in STYLE_REFS:
            sys.exit(f"shot {i+1}: st must be one of {list(STYLE_REFS)}")
    return st


def norm(w):
    return re.sub(r"[^a-z0-9']", "", w.lower().replace("’", "'"))


def anchor_times(words, shots):
    """Each shot starts on its 'at' words, searched in order. The first shot always starts at 0."""
    toks = [norm(w["word"]) for w in words]
    starts, pos = [], 0
    for k, s in enumerate(shots):
        if k == 0:
            starts.append(0)
            continue
        want = [norm(x) for x in s["at"].split()]
        found = next((i for i in range(pos, len(toks)) if toks[i:i + len(want)] == want), None)
        if found is None:  # stop before any paid clip: a guessed start would shift this shot and the ones after it
            heard = " ".join(toks[pos:pos + 12])
            raise RuntimeError(f"shot {k+1}: words '{s['at']}' not found after word {pos} (next words heard: '{heard}'). "
                               "Change 'at' to words from audio/words.json (numbers come back as digits) and run again.")
        starts.append(found)
        pos = found + 1
    return [0.0 if k == 0 else max(0.0, words[i]["start"] - 0.06) for k, i in enumerate(starts)]


def estimate(st, res):
    words = len(st["text"].split())
    secs = words / 3.4 + 1
    n = len(st["shots"])
    clip_s = round(1.2 * sum(max(4, math.ceil(secs / n + 0.9)) for _ in range(n)))  # real shots vary in length
    c = dict(clips=clip_s * RATE[res], stills=n * RATE["still"], sheets=len(st["characters"]) * RATE["sheet"],
             music=(secs + 2) / 60 * RATE["music_min"], voice=len(st["text"]) / 1000 * RATE["tts_1k"], words=secs * RATE["words_s"])
    return secs, clip_s, {k: round(v) for k, v in c.items()}


# ---------------------------------------------------------------- steps
def prefix(d):
    """A storage prefix unique to this short, saved in the folder so retries reuse it (folder names can repeat)."""
    f = os.path.join(d, ".storage-prefix")
    if not os.path.exists(f):
        import uuid
        open(f, "w").write(f"ai-story-shorts/{re.sub(r'[^a-z0-9-]+', '-', os.path.basename(d).lower())}-{uuid.uuid4().hex[:10]}")
    return open(f).read().strip()


def refs_for(d, st):
    """Fresh 1 h links for style frames and character sheets."""
    u = {}
    for k in sorted({x for v in STYLE_REFS.values() for x in v}):
        u[k] = upload(os.path.join(SKILL, "style", k + ".jpg"), f"ai-story-shorts/style/{k}.jpg")
    for k in st["characters"]:
        p = os.path.join(d, "sheets", k + ".png")
        if os.path.exists(p):
            u["char:" + k] = upload(p, f"{prefix(d)}/sheets/{k}.png")
    return u


def make_sheets(d, st):
    os.makedirs(os.path.join(d, "sheets"), exist_ok=True)
    u = refs_for(d, st)
    refs = [u[k] for k in ("night-street", "day-exterior", "interior-desk", "interior-shop")]

    def one(item):
        k, desc = item
        p = (f"Character model sheet for an animated short. {desc}. Show the SAME character five times on a plain warm cream paper "
             f"background: full body front view, full body three-quarter view, and three head close-ups (neutral, sly grin, shocked "
             f"with mouth open). Consistent design in every view. A caricature, not a portrait from a real photo. {STYLE}")
        return image(os.path.join(d, "sheets", k + ".png"), p, refs, aspect="3:2", res="2K")
    with ThreadPoolExecutor(4) as ex:
        for r in ex.map(one, st["characters"].items()):
            log("sheet", os.path.relpath(r, d))


def run(d, st, a):
    A = lambda *p: os.path.join(d, *p)
    for sub in ("audio", "stills", "clips", "out"):
        os.makedirs(A(sub), exist_ok=True)
    slug = os.path.basename(os.path.abspath(d))
    pre = prefix(d)
    # 1 voice (MiniMax via fal), pauses tightened to ~3.5 words a second
    if not os.path.exists(A("audio", "vo.wav")):
        out = A("audio", "tts.json")
        vs = {"voice_id": st.get("voice", "Deep_Voice_Man"), "speed": st.get("voice_speed", 1.12), "vol": 1, "pitch": 0}
        run_tool(TTS_TOOL, {"text": st["text"], "output_format": "url", "voice_setting": vs}, out, 300)
        fetch(json.load(open(out))["audio"]["url"], A("audio", "raw.mp3"))
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", A("audio", "raw.mp3"), "-af",
                        "silenceremove=start_periods=1:start_threshold=-40dB:stop_periods=-1:stop_duration=0.14:stop_threshold=-38dB:stop_silence=0.12,atempo=1.07",
                        "-ar", "48000", A("audio", "vo.wav")], check=True)
        log("voice done")
    # 2 word times (graphed:transcription)
    if not os.path.exists(A("audio", "words.json")):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", A("audio", "vo.wav"), "-b:a", "160k", A("audio", "vo.mp3")], check=True)
        url = upload(A("audio", "vo.mp3"), f"{pre}/vo.mp3")
        run_tool("graphed:transcription", {"url": url, "language": "en"}, A("audio", "words.json"), 600)
        log("word times done")
    words = [w for s in json.load(open(A("audio", "words.json")))["segments"] for w in s["words"] if "start" in w]
    vo_len = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", A("audio", "vo.wav")],
                                  capture_output=True, text=True).stdout)
    end = round(vo_len + 0.9, 2)
    t = anchor_times(words, st["shots"])
    plan = []
    for k, s in enumerate(st["shots"]):
        t0, t1 = t[k], (t[k + 1] if k + 1 < len(t) else end)
        plan.append(dict(id=f"s{k+1:02d}", t0=round(t0, 3), t1=round(t1, 3), clip=max(4, min(10, math.ceil(t1 - t0 + 0.9))),
                         ch=s.get("ch", []), st=s.get("st", "int"), at=s["at"], img=s["img"], mov=s["mov"]))
    json.dump(dict(title=st["title"], end=end, shots=plan, sfx=st.get("sfx", []), res=a.res), open(A("plan.json"), "w"), indent=1)
    log(f"{len(plan)} shots, {end}s, {sum(p['clip'] for p in plan)}s of video to render at {a.res}")
    # 3 character sheets (if missing), then fresh links
    if any(not os.path.exists(A("sheets", k + ".png")) for k in st["characters"]):
        make_sheets(d, st)
    u = refs_for(d, st)

    def music():
        mp3 = A("audio", "music.mp3")
        if os.path.exists(mp3) or not st.get("music"):
            return
        out = A("audio", "music.json")
        run_tool(MUSIC_TOOL, {"prompt": st["music"], "music_length_ms": int((end + 2) * 1000), "force_instrumental": True}, out, 600)
        fetch(json.load(open(out))["audio"]["url"], mp3)
        log("music done")

    def shot(p):
        png = A("stills", p["id"] + ".png")
        chars = "; ".join(f"{k.upper()}: {st['characters'][k]}" for k in p["ch"])
        prompt = ("Vertical 9:16 frame from an animated short. " + (f"Characters (draw them exactly as on their model sheets): {chars}. " if chars else "")
                  + p["img"] + " Keep the lower third of the frame free of faces and hands (captions go there). " + STYLE)
        refs = [u["char:" + c] for c in p["ch"]] + [u[k] for k in STYLE_REFS[p["st"]]]
        for attempt in range(4):
            try:
                image(png, prompt, refs)
                break
            except Exception as e:
                log(p["id"], "still retry:", str(e)[-140:])
                time.sleep(30 + random.uniform(0, 30))
        ff = upload(png, f"{pre}/stills/{p['id']}.png")
        video(A("clips", p["id"] + ".mp4"), ff, MOTION + p["mov"], p["clip"], a.res)
        return p["id"]

    def safe(p):
        try:
            return shot(p) + " ok"
        except Exception as e:
            return f"{p['id']} FAILED {str(e)[:200]}"

    with ThreadPoolExecutor(a.parallel + 1) as ex:
        fm = ex.submit(music)
        for r in ex.map(safe, plan):
            log(r)
        fm.result()
    missing = [p["id"] for p in plan if not os.path.exists(A("clips", p["id"] + ".mp4"))]
    if missing:
        sys.exit(f"missing clips {missing}: run the same command again (finished shots are kept)")
    subprocess.run([sys.executable, os.path.join(SKILL, "scripts", "edit.py"), d], check=True)
    log("DONE", A("out", slug + ".mp4"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["estimate", "sheets", "run", "redo"])
    ap.add_argument("dir")
    ap.add_argument("shots", nargs="*")
    ap.add_argument("--account")
    ap.add_argument("--project")
    ap.add_argument("--res", default="480p", choices=["480p", "720p"])
    ap.add_argument("--parallel", type=int, default=4)
    a = ap.parse_args()
    d = os.path.abspath(a.dir)
    st = load_story(d)
    if a.cmd == "estimate":
        secs, clip_s, c = estimate(st, a.res)
        print(f"~{secs:.0f}s video, {len(st['shots'])} shots, ~{clip_s}s of Seedance at {a.res}")
        print("credits:", c, "total ~", sum(c.values()), "(1 credit ~ 1 cent)")
        return
    preflight()
    resolve_context(a)
    if a.cmd == "sheets":
        make_sheets(d, st)
        return
    if a.cmd == "redo":
        for s in a.shots:
            for f in (f"stills/{s}.png", f"stills/{s}.png.res.json", f"clips/{s}.mp4"):
                if os.path.exists(os.path.join(d, f)):
                    os.remove(os.path.join(d, f))
    run(d, st, a)


if __name__ == "__main__":
    main()
