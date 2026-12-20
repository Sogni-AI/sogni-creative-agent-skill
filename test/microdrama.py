"""Exercise the local builder against generated media. No account or model calls."""

import hashlib
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

refs = Path(__file__).resolve().parents[1] / "references"
packer = refs / "microdrama-studio.py"
studio = runpy.run_path(str(packer))
example = refs / "microdrama-example.json"


def shot(frames=24, **kwargs):
    return dict(direction='Jo says, "He picked up."', frames=frames, **kwargs)


class Studio(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name).resolve()

    def build(self, *shots, **kwargs):
        return studio["assemble"](
            dict(title="Alternate", shots=list(shots), **kwargs),
            studio["Originals"](self.folder),
        )

    def test_example_and_revision(self):
        archive = self.folder / "01.studio.zip"
        command = [sys.executable, "-B", packer, example, "-o", archive]
        report = json.loads(subprocess.check_output(command, cwd=self.folder))
        self.assertEqual(report["boundaries"], [0, 80, 192, 264])
        self.assertEqual(report["unfilled"], [1, 2, 3])
        before = archive.read_bytes()
        retry = subprocess.run(command, check=False, capture_output=True)
        self.assertEqual(retry.returncode, 2)
        self.assertIn(b"already exists", retry.stderr)
        self.assertEqual(archive.read_bytes(), before)
        manifest = self.folder / "project.json"
        with ZipFile(archive) as z:
            manifest.write_bytes(z.read("project.json"))
        for path in (archive, manifest):
            with self.assertRaisesRegex(ValueError, "Open the ZIP in Studio"):
                studio["read_sheet"](path)

    def test_plan_grid_and_inheritance(self):
        p, _ = self.build(shot(49), shot(50), shot(124, model="h3Standard"), shot(125, model="h3"))
        self.assertEqual([s["setup"]["seconds"] for s in p["shots"]], [2, 3, 5, 6])
        self.assertTrue(p["shots"][2]["setup"]["h3Standard"])
        p, _ = self.build(shot(model="seedance"), shot(model="seedance-2-5-uncensored"), resolution=2160)
        self.assertEqual([s["setup"]["resolution"] for s in p["shots"]], [2160, 2160])
        with self.assertRaisesRegex(ValueError, "inherits"):
            self.build(shot(model="h3Standard"), model="seedance", resolution=2160)
        with self.assertRaisesRegex(ValueError, "film defaults"):
            self.build(shot(model="ltx"), model="typo")

    def test_bad_inputs(self):
        for item in (
            shot(False),
            shot(1.5),
            shot(0),
            shot(482),
            shot(typo=0),
            shot(volume=2),
            shot(pick=1),
            shot(audio=1),
            shot(takes=[{"file": "../outside.mp4"}]),
        ):
            with self.subTest(item=item), self.assertRaises(ValueError):
                self.build(item)
        for cues in ([[0, 25, "Long"]], [[1, 7, "One"], [6, 9, "Two"]], [[3, 6, "A\n\nB"]]):
            with self.subTest(cues=cues), self.assertRaises(ValueError):
                self.build(shot(), captions=cues)
        sheet = self.folder / "typo.json"
        for data in ('{"title":1,"title":2}', '{"volume":NaN}', "{"):
            sheet.write_text(data)
            with self.assertRaises(ValueError):
                studio["read_sheet"](sheet)

    def test_transition_span_and_cue_rounding(self):
        fade = {"kind": "crossfade", "frames": 5, "easing": "smooth"}
        p, report = self.build(shot(2, transition=fade), shot(3))
        self.assertEqual(p["shots"][0]["transition"], fade)
        self.assertEqual(report["boundaries"], [0, 2, 5])
        for sequence in (
            [shot(transition=fade)],
            [shot(transition=fade), shot(2)],
            [shot(transition=fade), shot(4, transition=fade), shot()],
        ):
            with self.assertRaisesRegex(ValueError, "transition"):
                self.build(*sequence)
        self.assertEqual(studio["timestamp"](1), "00:00:00,042")
        self.assertEqual(studio["timestamp"](24 * 3600 - 1), "00:59:59,958")

    def test_protect_revision(self):
        prior = self.folder / "v1.json"
        updated = self.folder / "v2.json"
        dest = self.folder / "rev.studio.zip"
        a = {"title": "Dinner", "shots": [shot(), shot(camera="Static")]}
        prior.write_text(json.dumps(a))
        a["shots"][1]["camera"] = "Dolly"
        updated.write_text(json.dumps(a))
        cmd = [sys.executable, "-B", packer, updated, "--against", prior, "--allow", "2.camera", "-o", dest]
        a["shots"][0]["frames"] -= 1
        a["shots"][1]["frames"] += 1
        updated.write_text(json.dumps(a))
        denied = subprocess.run(cmd, capture_output=True)
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn(b"1.frames", denied.stderr)
        self.assertFalse(dest.exists())
        a["shots"][0]["frames"] += 1
        a["shots"][1]["frames"] -= 1
        updated.write_text(json.dumps(a))
        self.assertEqual(json.loads(subprocess.check_output(cmd))["changed_fields"], ["2.camera"])
        for bad in [None, True, "Jo", {}, {"shots": []}, {"shots": [shot()]}]:
            with self.assertRaises(ValueError):
                studio["check_revision"](bad, a, [])
        with self.assertRaisesRegex(ValueError, "Unknown revision"):
            studio["check_revision"](a, a, ["3.camera"])
        a["shots"][0]["direction"] = 'Lou says, "He picked up."'
        with self.assertRaisesRegex(ValueError, "1.direction"):
            studio["check_revision"](studio["read_sheet"](prior), a, ["2.camera"])

    def test_speech(self):
        line = dict(speaker="Mira", line="Keep the change.", words_per_second=2.5, reserve=12)
        short = dict(speaker="Jo", line="等等。", characters_per_second=4)
        measured = dict(speaker="Lou", line="Right.", frames=25)
        p, r = self.build(shot(48, speech=line), shot(12, speech=short), shot(24, speech=measured))
        self.assertTrue(p["shots"][0]["setup"]["prompt"].endswith('Mira says "Keep the change."'))
        self.assertEqual([t["spare"] for t in r["speech_frames"]], [7, 0, -1])
        self.assertEqual(r["speech_overruns"], [3])
        self.assertEqual(r["frames"], 84)
        self.assertNotIn("speech_frames", self.build(shot())[1])
        for speech in [None, {}, dict(line, frames=18), dict(short, characters_per_second=False),
                       dict(line, words_per_second=0), dict(measured, reserve=-1)]:
            with self.assertRaises(ValueError):
                self.build(shot(speech=speech))

    def test_timed_board(self):
        plan = self.folder / "plan.json"
        board = self.folder / "timing.html"
        label = "A < B & </script> · 明天"
        plan.write_text(json.dumps({"title": label, "brief": "PRIVATE", "shots": [
            shot(13, camera="Push in"), shot(22, speech={"line": "Hold.", "speaker": "Pat", "frames": 30})
        ]}))
        command = [sys.executable, "-B", packer, plan, "--board", board]
        subprocess.run(command, check=True, capture_output=True)
        text = board.read_text(encoding="utf-8")
        self.assertNotIn("PRIVATE", text)
        self.assertNotIn(label, text)
        data = json.loads(text.split('type="application/json">')[1].split("</script>")[0])
        self.assertEqual(data["title"], label)
        self.assertEqual([(s["start"], s["end"]) for s in data["shots"]], [(0, 13), (13, 35)])
        self.assertEqual(data["shots"][1]["timing"]["spare"], -8)
        self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)

    def test_source_clock_origin(self):
        clip = self.folder / "offset.webm"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=64x96:r=24:d=1",
                        "-an", "-c:v", "libvpx-vp9", "-output_ts_offset", "2", clip], check=True)
        self.assertEqual(studio["probe"](clip, "video"), 24)
        with self.assertRaisesRegex(ValueError, "24 frames"):
            self.build(shot(25, takes=[{"file": clip.name}]))

    def test_real_media_and_cut(self):
        clip = self.folder / "Mañana 01.mp4"
        song = self.folder / "tune.wav"
        still = self.folder / "opening.jpeg"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=64x96:r=24:d=2",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=1",
                "-map",
                "0:v",
                "-c:v",
                "libx264",
                "-movflags",
                "faststart",
                clip,
                "-map",
                "1:a",
                song,
                "-map",
                "0:v",
                "-frames:v",
                "1",
                still,
            ],
            check=True,
        )
        item = shot(takes=[{"file": clip.name}, {"file": clip.name, "start": 24}], pick=1)
        doc = {
            "title": "Screen",
            "shots": [item, shot(opening=still.name, takes=[{"file": clip.name}])],
            "tracks": [{"file": song.name, "at": 4, "trim": 2}, {"file": song.name, "at": 26, "volume": 0}],
            "replace_audio": True,
            "captions": [[1, 47, "Mañana\r\nagain"]],
        }
        originals = studio["Originals"](self.folder)
        project, report = studio["assemble"](doc, originals)
        self.assertEqual(report["replacement_gaps"], [[0, 4], [26, 48]])
        archive = self.folder / "edit.studio.zip"
        originals.package(project, archive)
        with ZipFile(archive) as z:
            p = json.loads(z.read("project.json"))
            self.assertEqual(len(p["library"]), 4)
            # Studio always resolves image/jpeg as .jpg, even for .jpeg originals.
            picture = p["shots"][1]["setup"]["start"]
            self.assertEqual(z.read(f"media/{picture}.jpg"), still.read_bytes())
            self.assertEqual(p["media"][p["library"].index(picture)]["name"], still.name)
            self.assertEqual([s["pick"] for s in p["shots"]], [1, 0])
            self.assertEqual(p["shots"][0]["takes"][1]["start"], 24)
            self.assertEqual(p["media"][0]["sha256"], hashlib.sha256(clip.read_bytes()).hexdigest())
            self.assertEqual(z.read("media/" + p["library"][0] + ".mp4"), clip.read_bytes())
            srt = z.read("media/" + p["mixes"][0]["extras"][0] + ".srt").decode()
            self.assertIn("00:00:00,042 --> 00:00:01,958\nMañana\nagain", srt)
        digest = hashlib.sha256(clip.read_bytes()).hexdigest()
        approved = dict(file=clip.name, start=12, approved=[12, 36], sha256=digest)
        verified = studio["Originals"](self.folder)
        locked, _ = studio["assemble"]({"title": "Cut", "shots": [shot(takes=[approved])]}, verified)
        verified.package(locked, self.folder / "reviewed.studio.zip")
        for invalid in [dict(approved, start=11), dict(approved, start=13), dict(approved, approved=[12, 49]),
                        dict(approved, sha256="a" * 64), dict(approved, sha256=123), dict(approved, approved=[]),
                        dict(file=still.name, approved=[0, 24])]:
            with self.assertRaises(ValueError):
                self.build(shot(takes=[approved, invalid]))
        item["takes"][1]["start"] = 25
        with self.assertRaisesRegex(ValueError, "48 frames"):
            self.build(item)
        clip.write_bytes(clip.read_bytes()[: len(clip.read_bytes()) // 2])
        with self.assertRaisesRegex(ValueError, "changed while packing"):
            originals.package(project, self.folder / "changed.studio.zip")
        with self.assertRaises(ValueError):
            self.build(shot(takes=[{"file": clip.name}]))


if __name__ == "__main__":
    unittest.main()
