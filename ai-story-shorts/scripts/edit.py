#!/usr/bin/env python3
"""Edit an AI story short: clips -> 1080x1920 30 fps with blur / zoom whips at every cut, yellow word captions, light grain
and vignette; voice + a few sound effects (each peak on its word) + music ducked under the voice.
  edit.py <dir>        (needs numpy + pillow; ffmpeg on PATH)"""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

SKILL = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W, H, FPS = 1080, 1920, 30
WHIP = 3  # frames each side of a cut
MODES = ["zoom", "h", "v", "h", "zoom"]
CAPTION_Y = 1569  # lower middle, clear of faces
FONTS = ["/System/Library/Fonts/Supplemental/Arial Rounded Bold.ttf", "/Library/Fonts/Arial Rounded Bold.ttf",
         "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"]


def font():
    for f in FONTS:
        if os.path.exists(f):
            return ImageFont.truetype(f, 74)
    return ImageFont.load_default()


FONT = font()
rng = np.random.default_rng(3)
GRAIN = [rng.normal(0, 3.2, (H, W)).astype(np.float32) for _ in range(6)]
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
VIG = (1 - 0.16 * np.clip(np.sqrt(((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2) - 0.5, 0, None) ** 1.5)[..., None]


def whip(img, amt, mode):
    """Motion-blur whip. amt 0..1."""
    if amt <= 0.01:
        return img
    a = np.asarray(img, np.float32)
    if mode == "zoom":
        acc = np.zeros_like(a)
        for i in range(7):
            sc = 1 + amt * 0.35 * i / 6
            w2, h2 = int(W * sc), int(H * sc)
            z = img.resize((w2, h2), Image.BILINEAR).crop(((w2 - W) // 2, (h2 - H) // 2, (w2 - W) // 2 + W, (h2 - H) // 2 + H))
            acc += np.asarray(z, np.float32)
        return Image.fromarray((acc / 7).astype(np.uint8))
    axis = 1 if mode == "h" else 0
    shift = int(amt * 260)
    acc = np.zeros_like(a)
    for i in range(10):
        acc += np.roll(a, int(shift * i / 9) - shift // 2 + int(amt * 120), axis=axis)
    return Image.fromarray((acc / 10).astype(np.uint8))


def captions(words):
    """1-3 words per chunk, broken after punctuation, timed to the voice."""
    chunks, cur = [], []
    for w in words:
        cur.append((w["word"], w["start"]))
        if w["word"][-1] in ".,?!" or len(cur) == 3 or sum(len(x[0]) for x in cur) > 13:
            chunks.append(cur)
            cur = []
    if cur:
        chunks.append(cur)
    out = []
    for i, ch in enumerate(chunks):
        t0 = max(0, ch[0][1] - 0.04)
        t1 = chunks[i + 1][0][1] - 0.04 if i + 1 < len(chunks) else t0 + 1.4
        out.append((t0, t1, " ".join(x[0] for x in ch)))
    return out


def caption(img, text, dim):
    """Bold rounded yellow with a dark outline; dim for the first 3 frames of each chunk."""
    d = ImageDraw.Draw(img, "RGBA")
    bb = d.textbbox((0, 0), text, font=FONT, stroke_width=6)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    x, y = (W - tw) / 2 - bb[0], CAPTION_Y - th / 2 - bb[1]
    fill = (176, 150, 30, 255) if dim else (255, 226, 26, 255)
    d.text((x + 2, y + 4), text, font=FONT, fill=(20, 10, 6, 110), stroke_width=6, stroke_fill=(20, 10, 6, 110))
    d.text((x, y), text, font=FONT, fill=fill, stroke_width=6, stroke_fill=(24, 12, 8, 255))


def decode(path, t0, n):
    """Yield n frames one at a time from ffmpeg (one frame in memory, not a whole shot). Holds the last frame if the clip runs short."""
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-ss", f"{t0:.3f}", "-i", path, "-vf", f"fps={FPS},scale={W}:{H}:flags=lanczos,setsar=1",
                          "-frames:v", str(n), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    size, last, got = W * H * 3, None, 0
    try:
        while got < n:
            buf = p.stdout.read(size)
            if len(buf) < size:
                break
            last = np.frombuffer(buf, np.uint8).reshape(H, W, 3)
            got += 1
            yield last
    finally:
        p.stdout.close()
        p.wait()
    if last is None:
        raise RuntimeError(f"no frames decoded from {path}")
    for _ in range(n - got):
        yield last


def dur(p):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p],
                                capture_output=True, text=True).stdout)


def main(d):
    d = os.path.abspath(d)
    slug = os.path.basename(d)
    plan = json.load(open(os.path.join(d, "plan.json")))
    words = [w for s in json.load(open(os.path.join(d, "audio", "words.json")))["segments"] for w in s["words"] if "start" in w]
    caps = captions(words)
    shots = plan["shots"]
    os.makedirs(os.path.join(d, "out"), exist_ok=True)
    pic = os.path.join(d, "out", "picture.mp4")
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
                            "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p", pic], stdin=subprocess.PIPE)
    fi = 0
    for i, s in enumerate(shots):
        n = int(round(s["t1"] * FPS)) - int(round(s["t0"] * FPS))
        clip = os.path.join(d, "clips", s["id"] + ".mp4")
        cl = dur(clip)
        # the acting builds through the clip, so use its later part
        off = max(0.2, min(cl - n / FPS - 0.08, (cl - n / FPS) * 0.65))
        for k, frame in enumerate(decode(clip, off, n)):
            a = frame.astype(np.float32) * np.array([1.02, 1.0, 0.97], np.float32)
            img = Image.fromarray(np.clip(a * VIG + GRAIN[fi % 6][..., None], 0, 255).astype(np.uint8))
            if i > 0 and k < WHIP:
                img = whip(img, (WHIP - k) / WHIP, MODES[(i - 1) % len(MODES)])
            if i < len(shots) - 1 and n - 1 - k < WHIP:
                img = whip(img, (WHIP - (n - 1 - k)) / WHIP, MODES[i % len(MODES)])
            t = fi / FPS
            for c0, c1, txt in caps:
                if c0 <= t < c1:
                    caption(img, txt, (t - c0) * FPS < 3)
                    break
            enc.stdin.write(img.tobytes())
            fi += 1
    enc.stdin.close()
    enc.wait()
    # sound
    SR = 48000
    load = lambda p: np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                                                  capture_output=True, check=True).stdout, np.float32).copy()
    vo = load(os.path.join(d, "audio", "vo.wav"))
    end = plan["end"]
    mix = np.zeros(int((end + 1) * SR), np.float32)
    mix[:len(vo)] += vo
    toks = [w["word"].lower().strip(".,?!'\"") for w in words]
    for phrase, fx, gain in plan.get("sfx", []):
        want = phrase.lower().split()
        hit = next((i for i in range(len(toks)) if toks[i:i + len(want)] == want), None)
        path = os.path.join(SKILL, "sfx", fx + ".mp3")
        if hit is None or not os.path.exists(path):
            print("sound effect skipped:", phrase, fx)
            continue
        s = load(path)
        s = s / max(1e-6, np.abs(s).max())
        pk = int(np.argmax(np.convolve(np.abs(s), np.ones(480) / 480, "same")))
        st = int(words[hit]["start"] * SR) - pk
        a0 = max(0, st)
        seg = s[a0 - st:][: len(mix) - a0]
        mix[a0:a0 + len(seg)] += seg * gain
    raw = os.path.join(d, "audio", "mix.f32")
    mix.tofile(raw)
    final_audio = os.path.join(d, "audio", "final_mix.wav")
    music = os.path.join(d, "audio", "music.mp3")
    if os.path.exists(music):
        fc = (f"[1:a]atrim=0:{end},afade=t=out:st={max(0, end - 1.2)}:d=1.2,volume=0.30,aresample=48000,aformat=channel_layouts=stereo[m];"
              "[0:a]aformat=channel_layouts=stereo,asplit=2[v][key];[m][key]sidechaincompress=threshold=0.05:ratio=6:attack=20:release=300[md];"
              "[v][md]amix=inputs=2:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", raw, "-i", music,
                        "-filter_complex", fc, "-ar", "48000", final_audio], check=True)
    else:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", raw, "-af",
                        "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", final_audio], check=True)
    final = os.path.join(d, "out", slug + ".mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", pic, "-i", final_audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
                    "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", final], check=True)
    sheet = os.path.join(d, "out", "contact-sheet.jpg")
    rows = max(1, -(-int(end / 2 + 1) // 9))  # one cell every 2 s, 9 a row, enough rows for the whole video
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", final, "-vf", f"fps=1/2,scale=180:-1,tile=9x{rows}", "-frames:v", "1", sheet])
    print("wrote", final, "and", sheet)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
