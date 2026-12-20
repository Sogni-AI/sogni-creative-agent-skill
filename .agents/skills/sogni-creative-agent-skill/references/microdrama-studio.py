#!/usr/bin/env python3
"""Build a local Sogni Video Studio project from a microdrama shot sheet.

No login, network request, model job or rendering. See microdrama-handoff.md.
"""

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import tempfile
import uuid
import unicodedata
from fractions import Fraction
from pathlib import Path
from zipfile import ZIP_STORED, LargeZipFile, ZipFile, is_zipfile

FPS = 24
# Studio v1 source windows in whole seconds. Cut lengths are separate.
WINDOWS = {
    "ltx": (2, 20),
    "h3": (5, 15),
    "h3Standard": (5, 15),
    "happywan": (2, 45),
    "happywan-uncensored": (2, 45),
    "seedance": (4, 30),
    "seedance-2-5-uncensored": (4, 30),
}
MIME = {
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
}
SUFFIX = {
    "video/quicktime": "mov",
    "image/jpeg": "jpg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "application/octet-stream": "srt",
}


def uid():
    return str(uuid.uuid4())


def require(test, message):
    if not test:
        raise ValueError(message)


def fields(obj, allowed, where):
    require(isinstance(obj, dict), f"Expected an object for {where}.")
    extra = set(obj) - set(allowed.split())
    require(not extra, f"Unknown fields in {where} — {', '.join(sorted(extra))}.")
    return obj


def word(text, where, optional=False):
    require(isinstance(text, str) and (optional or text.strip()), f"Check {where}.")
    require(
        not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]", text),
        f"Invalid character in {where}.",
    )
    return text


def array(items, where):
    require(isinstance(items, list), f"Expected a list for {where}.")
    return items


def count(n, where, minimum=0):
    require(
        type(n) is int and minimum <= n <= 2**53 - 1,
        f"Use an integer of at least {minimum} for {where}.",
    )
    return n


def volume(n, where):
    require(type(n) in (float, int) and 0 <= n <= 1, f"Volume must be 0 to 1 in {where}.")
    return n


def timestamp(frame):
    seconds, ms = divmod((frame * 1000 + FPS // 2) // FPS, 1000)
    minutes, secs = divmod(seconds, 60)
    hours, mins = divmod(minutes, 60)
    require(hours < 100, "SRT time exceeds 99 hours.")
    return f"{hours:02}:{mins:02}:{secs:02},{ms:03}"


def subtitles(cues, total):
    blocks = []
    last = 0
    for i, cue in enumerate(cues, 1):
        label = f"caption {i}"
        require(isinstance(cue, list) and len(cue) == 3, f"Expected [from, to, text] for {label}.")
        a, b, text = cue
        count(a, label)
        count(b, label)
        text = word(text, label).strip().replace("\r\n", "\n").replace("\r", "\n")
        require(last <= a < b <= total, f"Overlapping, reversed or out-of-cut {label}.")
        require(all(line.strip() for line in text.splitlines()), f"Blank line inside {label}.")
        blocks.append(f"{i}\n{timestamp(a)} --> {timestamp(b)}\n{text}")
        last = b
    return ("\n\n".join(blocks) + "\n").encode("utf-8")


def ffprobe(path, *options):
    cmd = [
        os.environ.get("FFPROBE_PATH") or "ffprobe",
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        *options,
        "-of",
        "json",
        str(path),
    ]
    try:
        run = subprocess.run(cmd, capture_output=True, timeout=300, check=True)
        # Truncated fast-start MP4s often have a good duration and a zero exit code.
        require(not run.stderr, f"Decode error in {path.name}. Check the full original for damage.")
        return json.loads(run.stdout)
    except FileNotFoundError:
        raise ValueError(
            "Install FFprobe for media projects. A shot plan alone needs only Python."
        ) from None
    except subprocess.TimeoutExpired:
        raise ValueError(f"Decoding {path.name} took over five minutes. Check it separately.") from None
    except (subprocess.SubprocessError, json.JSONDecodeError):
        raise ValueError(
            f"FFprobe could not read {path.name}. Check its format and integrity."
        ) from None


def video_duration(path):
    # WebM often supplies only a container duration, which may include a longer song.
    data = ffprobe(path, "-select_streams", "v:0", "-show_entries", "packet=pts_time,duration_time")
    packets = data.get("packets", [])
    if packets and all("pts_time" in p and "duration_time" in p for p in packets):
        # The source window begins at the first picture, which need not have PTS zero.
        first = min(float(p["pts_time"]) for p in packets)
        return max(float(p["pts_time"]) + float(p["duration_time"]) for p in packets) - first


def probe(path, kind):
    meta = ffprobe(
        path,
        "-count_frames",
        "-show_entries",
        "stream=codec_type,codec_name,duration,nb_frames,nb_read_frames:stream_disposition=attached_pic:format=format_name,duration",
    )
    streams = meta.get("streams", [])
    target = "audio" if kind == "audio" else "video"
    s = next(
        (
            s
            for s in streams
            if s.get("codec_type") == target and not s.get("disposition", {}).get("attached_pic")
        ),
        None,
    )
    require(s and int(s.get("nb_read_frames", 0)) > 0, f"{path.name} has no decodable {target} stream.")
    fmt = meta.get("format", {})
    formats = fmt.get("format_name", "").split(",")
    ext = path.suffix.lower()[1:]
    codec = s.get("codec_name")
    mismatch = f"Contents do not match {path.name}. Use a correctly named original."
    if kind == "image":
        expected = {"png": "png", "webp": "webp", "jpg": "mjpeg", "jpeg": "mjpeg"}[ext]
        require(
            codec == expected and ("image2" in formats or any(f.endswith("_pipe") for f in formats)),
            mismatch,
        )
        require(s["nb_read_frames"] == "1", f"Use a single original still for {path.name}.")
        return None
    require(ext in formats, mismatch)
    if kind == "video":
        codecs = ("vp8", "vp9", "av1") if ext == "webm" else ("h264", "hevc", "av1", "vp9")
        require(codec in codecs, f"Unsupported video codec {codec} in {path.name}. Use H.264 MP4.")
        if "nb_frames" in s:
            require(int(s["nb_read_frames"]) >= int(s["nb_frames"]), f"Incomplete video in {path.name}.")
    elif ext == "m4a":
        require(
            codec in ("aac", "alac")
            and not any(
                t.get("codec_type") == "video" and not t.get("disposition", {}).get("attached_pic")
                for t in streams
            ),
            f"Use audio only in {path.name}.",
        )
    duration = s.get("duration")
    if duration is None:
        duration = fmt.get("duration") if kind == "audio" else video_duration(path)
    require(
        duration is not None,
        f"Could not verify {target} duration in {path.name}. Remux with timestamps.",
    )
    seconds = float(duration)
    require(math.isfinite(seconds) and seconds > 0, f"Invalid duration in {path.name}.")
    return max(1, math.floor(seconds * FPS + 0.5))


def signature(path):
    stat = path.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns


class Originals:
    def __init__(self, root):
        self.root = root
        self.sources = {}
        self.signatures = {}
        self.reviewed = {}
        self.items = {}

    def add(self, name, mime, data, frames=None):
        key = uid()
        self.items[key] = (name, mime, data, frames)
        return key

    def file(self, rel, allowed, where):
        file = Path(word(rel, f"relative media file in {where}"))
        require(not file.is_absolute(), "Use paths relative to the shot sheet.")
        path = (self.root / file).resolve()
        require(path.exists(), f"Missing {file} in {where}. Check the path relative to the sheet.")
        require(
            self.root in path.parents and path.is_file(),
            "Keep input files within the shot sheet folder.",
        )
        mime = MIME.get(path.suffix.lower(), "")
        kind = mime.split("/")[0]
        require(
            kind in allowed,
            f"Expected {' or '.join(allowed)} for {file} in {where}. Check the file extension.",
        )
        if path not in self.sources:
            self.signatures[path] = signature(path)
            try:
                self.sources[path] = self.add(path.name, mime, path, probe(path, kind))
            except ValueError as exc:
                raise ValueError(f"{where} — {exc}") from None
        key = self.sources[path]
        return key, self.items[key][3]

    def check_digest(self, key, expected, tag):
        path = self.items[key][2]
        require(isinstance(expected, str) and re.fullmatch("[a-fA-F0-9]{64}", expected),
                f"Use the full SHA-256 of the reviewed original in {tag}.")
        if key not in self.reviewed:
            digest = hashlib.sha256()
            with path.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            self.reviewed[key] = digest.hexdigest()
        require(self.reviewed[key] == expected.lower(),
                f"{tag} — {path.name} differs from the reviewed original. Check the file.")

    def package(self, project, dest):
        require(dest.name.endswith(".studio.zip"), "Use a new .studio.zip filename.")
        require(dest.parent.is_dir(), "Create the destination folder before packing.")
        require(not dest.exists(), "This project already exists. Choose a new filename.")
        with tempfile.TemporaryDirectory(dir=dest.parent) as scratch:
            tmp = Path(scratch) / "project.zip"
            entries = []
            with ZipFile(tmp, "x", compression=ZIP_STORED, allowZip64=False) as z:
                for key, (name, mime, data, _) in self.items.items():
                    ext = SUFFIX.get(mime, mime.split("/")[1])
                    digest = hashlib.sha256()
                    with z.open(f"media/{key}.{ext}", "w") as member:
                        if isinstance(data, bytes):
                            digest.update(data)
                            member.write(data)
                        else:
                            with data.open("rb") as src:
                                while chunk := src.read(1024 * 1024):
                                    digest.update(chunk)
                                    member.write(chunk)
                            require(
                                signature(data) == self.signatures[data],
                                f"{name} changed while packing. Retry the cut.",
                            )
                    if key in self.reviewed:
                        require(self.reviewed[key] == digest.hexdigest(), f"{name} changed after review.")
                    entries.append({"name": name, "type": mime, "sha256": digest.hexdigest()})
                manifest = dict(project, library=list(self.items), media=entries)
                z.writestr("project.json", json.dumps(manifest, ensure_ascii=False, allow_nan=False))
            with ZipFile(tmp) as z:
                require(z.testzip() is None, "Archive verification failed.")
            # Exclusive publication avoids overwriting an older cut on a race.
            os.link(tmp, dest)


def settings(sheet, shot, label):
    model = shot.get("model", sheet.get("model", "ltx"))
    require(isinstance(model, str) and model in WINDOWS, f"Unknown Studio model in {label}.")
    resolution = shot.get("resolution", sheet.get("resolution", 720 if model == "h3Standard" else 1080))
    sizes = (
        (720,)
        if model == "h3Standard"
        else (720, 1080, 2160)
        if model.startswith("seedance")
        else (720, 1080)
    )
    require(
        type(resolution) is int and resolution in sizes,
        f"Set resolution to {' or '.join(map(str, sizes))} for {model} in {label}. "
        "A shot inherits any explicit film resolution even when its model changes.",
    )
    return model, resolution


def setup(sheet, shot, length, originals, label):
    model, resolution = settings(sheet, shot, label)
    lo, hi = WINDOWS[model]

    def planned(s):
        if model in ("h3", "h3Standard"):
            return 124 + 17 * max(0, (s * FPS - 124 + 8) // 17)
        return s * FPS + (model == "ltx")

    seconds = next((s for s in range(lo, hi + 1) if planned(s) >= length), None)
    require(seconds or shot.get("takes"), f"Split {label} into shots that fit {model}.")
    audio = shot.get("audio", True)
    require(type(audio) is bool, f"Choose true or false for audio in {label}.")
    value = {
        "prompt": word(shot.get("direction"), f"{label} direction"),
        "camera": word(shot.get("camera", ""), "camera", True),
        "refs": [],
        "audio": audio,
        "engine": "h3" if model == "h3Standard" else model,
        "seconds": seconds or hi,
        "resolution": resolution,
    }
    if length <= 45 * FPS:
        value["cutFrames"] = length
    if model == "h3Standard":
        value["h3Standard"] = True
    if "opening" in shot:
        value["start"] = originals.file(shot["opening"], ("image",), label)[0]
    if "references" in shot:
        refs = array(shot["references"], f"{label} references")
        require(
            model == "h3" and "opening" not in shot and 1 <= len(refs) <= 9,
            f"Use 1–9 references with h3 and no fixed opening in {label}.",
        )
        value["refs"] = [originals.file(p, ("image",), label)[0] for p in refs]
    if "still" in shot:
        value["stillPrompt"] = word(shot["still"], "still prompt")
    return value, seconds is None


def transition(shot, label):
    if "transition" not in shot:
        return None
    spec = fields(shot["transition"], "kind frames easing", f"{label} transition")
    require(spec.get("kind") in ("dip", "crossfade"), f"Choose dip or crossfade for {label} transition.")
    require(
        spec.get("easing", "linear") in ("linear", "smooth"),
        f"Choose linear or smooth easing in {label}.",
    )
    count(spec.get("frames"), f"{label} transition frames", 2)
    return spec


def gaps(ranges, total):
    result = []
    cursor = 0
    for start, end in sorted(ranges):
        if start > cursor:
            result.append([cursor, start])
        cursor = max(cursor, end)
    if cursor < total:
        result.append([cursor, total])
    return result


def speech_timing(spec, tag, length, direction):
    fields(spec, "speaker line words_per_second characters_per_second frames reserve", tag + " speech")
    speaker = word(spec.get("speaker"), tag + " speaker")
    line = word(spec.get("line"), tag + " line")
    modes = [k for k in ("words_per_second", "characters_per_second", "frames") if k in spec]
    require(len(modes) == 1, f"{tag} speech needs measured frames or one explicit speaking rate.")
    mode = modes[0]
    if mode == "frames":
        spoken = count(spec[mode], tag + " speech frames", 1)
    else:
        rate = spec[mode]
        require(type(rate) in (int, float) and 0 < rate <= 2**53 - 1, f"Check {tag} speech rate.")
        # The writer chooses the unit and pace. Never infer a language from a prompt.
        units = len(line.split()) if mode == "words_per_second" else sum(
            unicodedata.category(c)[0] in ("L", "N") for c in line
        )
        require(units, f"Use measured speech frames for {tag}.")
        spoken = math.ceil(units * FPS / Fraction(str(rate)))
    reserve = count(spec.get("reserve", 0), tag + " speech reserve")
    direction["prompt"] += f'\n{speaker} says {json.dumps(line, ensure_ascii=False)}'
    return {"spoken": spoken, "reserve": reserve, "spare": length - spoken - reserve}


def check_revision(before, after, allow):
    """Compare shot sheets before assigning random Studio IDs. Shot numbers are one-based."""
    def entries(sheet):
        require(isinstance(sheet, dict), "Expected a JSON shot sheet.")
        shots = array(sheet.get("shots"), "shots")
        require(shots and all(isinstance(s, dict) for s in shots), "Check the original shots.")
        values = {k: v for k, v in sheet.items() if k != "shots"}
        for i, shot in enumerate(shots, 1):
            values.update({f"{i}.{k}": v for k, v in shot.items()})
        return values

    old, new = entries(before), entries(after)
    require(len(before["shots"]) == len(after["shots"]), "Shot count changed. Review the new cut separately.")
    keys = old.keys() | new.keys()
    invalid = set(allow) - keys
    require(not invalid, "Unknown revision fields: " + ", ".join(sorted(invalid)))
    changed = sorted(k for k in keys if k not in old or k not in new or
                     json.dumps(old[k], sort_keys=True) != json.dumps(new[k], sort_keys=True))
    blocked = sorted(set(changed) - set(allow))
    require(not blocked, "Unexpected revision changes: " + ", ".join(blocked))
    return changed


def assemble(sheet, originals):
    fields(
        sheet,
        "title brief ratio look model resolution shots series captions tracks replace_audio",
        "film",
    )
    if "model" in sheet:
        settings({}, sheet, "film defaults")
    elif "resolution" in sheet:
        # With no film model, 2160 may be inherited entirely by Seedance shots.
        resolution = sheet["resolution"]
        require(
            type(resolution) is int and resolution in (720, 1080, 2160),
            "Choose 720, 1080 or 2160 for the film resolution.",
        )
    ratio = sheet.get("ratio", "9:16")
    require(ratio in ("9:16", "16:9", "1:1", "21:9"), "Check the Studio aspect ratio.")
    project = {
        "version": 1,
        "id": uid(),
        "name": word(sheet.get("title"), "title"),
        "ratio": ratio,
        "look": word(sheet.get("look", ""), "look", True),
        "shots": [],
    }
    if "brief" in sheet:
        project["brief"] = word(sheet["brief"], "brief")
    if "series" in sheet:
        s = fields(sheet["series"], "episode cast ending references", "series")
        refs = array(s.get("references", []), "series references")
        require(len(refs) <= 9, "Studio supports up to nine cast references.")
        project["series"] = {
            "episode": count(s.get("episode", 1), "episode", 1),
            "cast": word(s.get("cast", ""), "cast", True),
            "ending": word(s.get("ending", ""), "ending", True),
            "references": [originals.file(p, ("image",), "series")[0] for p in refs],
        }
    bounds = [0]
    pending, stills, capped = [], [], []
    speech = []
    incoming = 0
    for i, shot in enumerate(array(sheet.get("shots"), "shots"), 1):
        tag = f"shot {i}"
        fields(
            shot,
            "name direction frames takes pick volume fit model resolution camera opening references still audio transition speech",
            tag,
        )
        length = count(shot.get("frames"), f"{tag} frames", 1)
        direction, limited = setup(sheet, shot, length, originals, tag)
        if "speech" in shot:
            timing = speech_timing(shot["speech"], tag, length, direction)
            speech.append({"shot": i, **timing})
        if limited:
            capped.append(i)
        takes = []
        for t in array(shot.get("takes", []), f"{tag} takes"):
            fields(t, "file start approved sha256", f"{tag} take")
            asset, available = originals.file(t.get("file"), ("video", "image"), tag)
            start = count(t.get("start", 0), f"{tag} start")
            if available is None:
                require(start == 0, f"Still in {tag} must start at zero.")
            else:
                require(
                    start + length <= available,
                    f"{tag} needs frame {start + length - 1} of {t['file']}, which has {available} frames.",
                )
            if "approved" in t:
                window = array(t["approved"], tag + " approved range")
                require(available is not None and len(window) == 2, f"{tag} needs a video range [in, out).")
                left, right = (count(n, tag + " approved frame") for n in window)
                require(0 <= left <= start and start + length <= right <= available,
                        f"{tag} — check [{start}, {start + length}) against approved [{left}, {right}) "
                        f"and the {available} frames in {t['file']}.")
            if "sha256" in t:
                originals.check_digest(asset, t["sha256"], tag)
            takes.append({"id": uid(), "asset": asset, "start": start, "length": length})
        pick = count(shot.get("pick", 0), f"{tag} pick")
        require(pick < max(1, len(takes)), f"Missing selected take in {tag}.")
        if not takes:
            pending.append(i)
        elif originals.items[takes[pick]["asset"]][3] is None:
            stills.append(i)
        fit = shot.get("fit", "contain")
        require(fit in ("contain", "cover"), f"Check framing in {tag}.")
        project["shots"].append(
            {
                "id": uid(),
                "name": word(shot.get("name", f"Shot {i:02}"), tag),
                "setup": direction,
                "takes": takes,
                "pick": pick,
                "volume": volume(shot.get("volume", 1), tag),
                "fit": fit,
                "zoomStart": 1,
                "zoomEnd": 1,
                "title": "",
                "titlePosition": "center",
            }
        )
        fade = transition(shot, tag)
        span = fade["frames"] if fade else 0
        require(
            incoming + span // 2 <= length, f"Shorten the transitions touching {tag} to fit its length."
        )
        if fade:
            require(i < len(sheet["shots"]), f"Remove the transition on {tag}. There is no next shot.")
            project["shots"][-1]["transition"] = fade
        incoming = (span + 1) // 2
        bounds.append(count(bounds[-1] + length, "total frames", 1))
    require(project["shots"], "Give the film at least one shot.")
    if "series" in project:
        attached = {k for s in project["shots"] for k in [s["setup"].get("start"), *s["setup"]["refs"]]}
        require(
            set(project["series"]["references"]) <= attached,
            "Use each returning cast image in a shot opening or reference so Studio can carry it forward.",
        )
    tracks, coverage = [], []
    for i, track in enumerate(array(sheet.get("tracks", []), "tracks"), 1):
        tag = f"track {i}"
        fields(track, "file name at trim volume", tag)
        audio, available = originals.file(track.get("file"), ("audio",), tag)
        at, trim = count(track.get("at", 0), tag), count(track.get("trim", 0), tag)
        require(at < bounds[-1] and trim < available, f"{tag} is outside the film or recording.")
        if volume(track.get("volume", 1), tag) > 0:
            coverage.append((at, at + available - trim))
        tracks.append(
            {
                "asset": audio,
                "name": word(track.get("name", originals.items[audio][0]), tag),
                "at": at,
                "trim": trim,
                "volume": track.get("volume", 1),
                "muted": False,
                "solo": False,
            }
        )
    replace = sheet.get("replace_audio", False)
    require(
        type(replace) is bool and (not replace or tracks), "Replacing shot audio requires a soundtrack."
    )
    extras = []
    cues = array(sheet.get("captions", []), "captions")
    if cues:
        extras.append(
            originals.add("Captions.srt", "application/octet-stream", subtitles(cues, bounds[-1]))
        )
    if tracks or extras:
        project["mixes"] = [
            {
                "id": uid(),
                "name": "Film mix",
                "active": True,
                "replace": replace,
                "tracks": tracks,
                "extras": extras,
            }
        ]
    return project, {
        "frames": bounds[-1],
        "fps": FPS,
        "seconds": round(bounds[-1] / FPS, 4),
        "boundaries": bounds,
        "shots": len(project["shots"]),
        "unfilled": pending,
        "stills": stills,
        "tracks": len(tracks),
        "replace_audio": replace,
        "replacement_gaps": gaps(coverage, bounds[-1]) if replace else [],
        "rerender_would_shorten": capped,
        "captions": len(cues),
        "media": len(originals.items),
        **({"speech_frames": speech, "speech_overruns": [s["shot"] for s in speech if s["spare"] < 0]}
           if speech else {}),
    }


def unique(pairs):
    result = {}
    for key, val in pairs:
        require(key not in result, f"Duplicate JSON field {key}.")
        result[key] = val
    return result


def invalid_number(number):
    raise ValueError(f"Use a finite JSON number in place of {number}.")


def read_sheet(path):
    guidance = "Open the ZIP in Studio to edit it. To rebuild, supply your original JSON shot sheet."
    require(not is_zipfile(path), guidance)
    try:
        sheet = json.loads(
            path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique, parse_constant=invalid_number
        )
    except UnicodeDecodeError:
        raise ValueError("Expected a UTF-8 JSON shot sheet.") from None
    require(not (isinstance(sheet, dict) and "version" in sheet and "library" in sheet), guidance)
    return sheet


def write_board(path, project, report):
    require(path.suffix.lower() == ".html", "Use a new .html name for the shot plan.")
    frames = report["boundaries"]
    timing = {item["shot"]: item for item in report.get("speech_frames", [])}
    shots = [
        dict(name=s["name"], start=frames[i], end=frames[i + 1], prompt=s["setup"]["prompt"],
             camera=s["setup"]["camera"], timing=timing.get(i + 1))
        for i, s in enumerate(project["shots"])
    ]
    # Only the written plan travels with this file. Keep all text inside the JSON element.
    data = dict(title=project["name"], ratio=project["ratio"], fps=FPS, frames=frames[-1], shots=shots)
    template = Path(__file__).with_name("microdrama-board.html").read_text(encoding="utf-8")
    encoded = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")
    with path.open("x", encoding="utf-8") as output:
        output.write(template.replace("__SHOT_DATA__", encoded))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sheet", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("-c", "--check", action="store_true", help="validate without writing")
    mode.add_argument("-o", "--output", type=Path, help="new .studio.zip path")
    mode.add_argument("--board", type=Path, help="new .html file for a timed text read-through")
    parser.add_argument("--against", type=Path, help="prior JSON sheet to protect during a revision")
    parser.add_argument("--allow", action="append", default=[], help="field allowed to change, e.g. 2.pick (repeatable)")
    args = parser.parse_args()
    try:
        sheet = args.sheet.resolve(strict=True)
        originals = Originals(sheet.parent)
        current = read_sheet(sheet)
        require(not args.allow or args.against, "Use --allow with --against and a prior JSON shot sheet.")
        if args.against:
            require(not sheet.samefile(args.against), "Use a separate prior shot sheet for --against.")
            changes = check_revision(read_sheet(args.against), current, args.allow)
        project, report = assemble(current, originals)
        if args.against:
            report["changed_fields"] = changes
        if args.output:
            originals.package(project, args.output)
            report["archive"] = str(args.output)
        if args.board:
            write_board(args.board, project, report)
            report["board"] = str(args.board)
        print(json.dumps(report, ensure_ascii=False))
    except LargeZipFile:
        parser.error("This project exceeds classic ZIP limits. Split the film into smaller cuts.")
    except (OSError, ValueError, RuntimeError) as e:
        parser.error(str(e))


if __name__ == "__main__":
    main()
