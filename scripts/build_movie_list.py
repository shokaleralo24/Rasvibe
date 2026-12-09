#!/usr/bin/env python3
"""RasVibe নিরাপদ মুভি লিস্ট তৈরি করে।

output_movies.json থেকে শুধু id, title আর img (পোস্টার) রাখে।
ভিডিও লিংক (link, video_url, download_link, .mp4/.m3u8/.mkv ইত্যাদি) কখনো আউটপুটে যায় না।

আউটপুট:
  movies.json            -> পুরো নিরাপদ লিস্ট
  movies/<id // 100>.json -> ১০০টা করে ছোট ভাগ, শেয়ার পেজ শুধু দরকারি ভাগটা লোড করে
"""
import json, os, re, shutil, sys, urllib.request

SOURCE = "https://raw.githubusercontent.com/raselmia017/movie_capture/main/output_movies.json"
IMG_EXT = re.compile(r"\.(jpe?g|png|webp|gif|avif)(\?.*)?$", re.I)
VIDEO_EXT = re.compile(r"\.(mp4|m3u8|mkv|avi|mov|webm|ts|flv|mpd)(\?|\||#|$)", re.I)
ID_OK = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
SHARD = 100

def clean_img(v):
    if not isinstance(v, str):
        return ""
    v = v.split("|")[0].strip()
    # শুধু ছবির লিংক রাখা হয় (.jpg/.png/.webp ...); ফোল্ডার বা ভিডিও লিংক বাদ
    if not re.match(r"^https?://", v, re.I) or not IMG_EXT.search(v):
        return ""
    return v

def main():
    req = urllib.request.Request(SOURCE, headers={"User-Agent": "rasvibe-list-builder"})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = json.load(r)
    if isinstance(data, dict):
        data = data.get("movies") or data.get("data") or data.get("items") or []

    out, seen = [], set()
    for m in data:
        if not isinstance(m, dict):
            continue
        mid = str(m.get("id", "")).strip()
        if not ID_OK.match(mid) or mid in seen:
            continue
        title = re.sub(r"\s+", " ", str(m.get("title", ""))).strip()
        if VIDEO_EXT.search(title):
            title = ""
        seen.add(mid)
        out.append({"id": mid, "title": title, "img": clean_img(m.get("img") or m.get("thumbnail"))})

    if len(out) < 100:
        sys.exit(f"Too few movies ({len(out)}); refusing to overwrite the list.")

    def dump(obj):
        return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))

    full = dump(out)
    # শেষ নিরাপত্তা চেক: কোনো ভিডিও লিংক ঢুকে পড়লে বিল্ড বন্ধ
    if VIDEO_EXT.search(full.replace('\\/', '/')) or '"link"' in full:
        sys.exit("Video link detected in output; aborting.")

    with open("movies.json", "w", encoding="utf-8") as f:
        f.write(full)

    shutil.rmtree("movies", ignore_errors=True)
    os.makedirs("movies")
    shards = {}
    for m in out:
        key = str(int(m["id"]) // SHARD) if m["id"].isdigit() else "other"
        shards.setdefault(key, []).append(m)
    for key, items in shards.items():
        with open(os.path.join("movies", key + ".json"), "w", encoding="utf-8") as f:
            f.write(dump(items))
    print(f"{len(out)} movies, {len(shards)} shards")

if __name__ == "__main__":
    main()
