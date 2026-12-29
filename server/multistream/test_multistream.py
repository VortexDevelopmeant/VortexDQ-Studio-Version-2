"""Tests Stream Shift with a stand-in for the account service and the media server.

Run with: python3 server/multistream/test_multistream.py
"""
import os
import sys
import tempfile
import unittest

os.environ["STATE_DIRECTORY"] = tempfile.mkdtemp()
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import multistream  # noqa: E402

TARGETS = [
    {"name": "Kick", "url": "rtmps://fa1.global-contribute.live-video.net/app/key1", "platform": "kick"},
    {"name": "YouTube", "url": "rtmps://a.rtmps.youtube.com/live2/key2", "platform": "youtube"},
]


class StreamShift(unittest.TestCase):
    def setUp(self):
        self.ready = {}
        self.started = []
        self.service = multistream.Multistream()

        def call(url, body=None, headers=None, timeout=5):
            if "/paths/list" in url:
                items = [{"name": n, "ready": True, "bytesReceived": b} for n, b in self.ready.items()]
                return {"items": items}
            room = headers["Authorization"].split()[1].split("-")[0]
            name = f"{room}/{body['streams'][0]['name']}"
            tokens = [{"name": name, "action": a, "token": a} for a in ("publish", "read")]
            return {"room": room, "credentials": tokens}

        test = self

        def start(target, source):
            test.started.append((target.name, target.url, source))
            target.process, target.state = FakeProcess(), "live"

        multistream.call = call
        multistream.Target.start = start

    def go_live(self, who="anna-pc1", shift=True):
        return self.service.create(
            "Bearer " + who, "1.1.1.1", {"display": "horizontal", "targets": TARGETS, "shift": shift}
        )

    def path(self, answer):
        return answer["key"].split("?")[0]

    def state(self, answer):
        view = self.service.find(answer["token"]).view()
        return view["state"], view["reason"]

    def test_moves_without_a_gap(self):
        first = self.go_live()
        self.ready[self.path(first)] = 1
        self.service.tick()
        live = self.service.live("Bearer anna-pc2", "2.2.2.2")
        self.assertTrue(live["isLive"])
        self.assertEqual([t["platform"] for t in live["targets"]], ["kick", "youtube"])
        self.assertNotIn("key1", str(live))

        second = self.service.switch("Bearer anna-pc2", "2.2.2.2")
        self.service.tick()
        # The old device keeps the platforms fed until the new one has a picture
        self.assertEqual(self.state(first), ("live", ""))
        self.assertEqual(len(self.started), 2)

        self.ready[self.path(second)] = 1
        self.service.tick()
        self.assertEqual(self.state(first), ("ended", "moved"))
        self.assertEqual(self.state(second), ("live", ""))
        self.assertEqual([t[1] for t in self.started[2:]], [t["url"] for t in TARGETS])
        self.assertIn(self.path(second), self.started[2][2])

        # The old device cleans up, which must not touch the new stream
        self.service.find(first["token"]).end("stopped")
        self.service.tick()
        self.assertEqual(self.state(second), ("live", ""))

    def test_only_the_same_account_and_only_with_shift(self):
        first = self.go_live()
        self.ready[self.path(first)] = 1
        self.service.tick()
        self.assertFalse(self.service.live("Bearer ben-pc1", "3.3.3.3")["isLive"])
        with self.assertRaises(multistream.Refused):
            self.service.switch("Bearer ben-pc1", "3.3.3.3")

        plain = self.go_live("carl-pc1", shift=False)
        self.ready[self.path(plain)] = 1
        self.service.tick()
        self.assertFalse(self.service.live("Bearer carl-pc2", "4.4.4.4")["isLive"])

    def test_old_device_stops_while_the_new_one_connects(self):
        first = self.go_live()
        self.ready[self.path(first)] = 1
        self.service.tick()
        second = self.service.switch("Bearer anna-pc2", "2.2.2.2")
        self.service.find(first["token"]).end("stopped")
        self.ready[self.path(second)] = 1
        self.service.tick()
        self.assertEqual(self.state(second), ("live", ""))
        self.assertEqual(self.started[-1][1], TARGETS[1]["url"])

    def test_new_device_never_arrives(self):
        first = self.go_live()
        self.ready[self.path(first)] = 1
        self.service.tick()
        second = self.service.switch("Bearer anna-pc2", "2.2.2.2")
        self.service.switch("Bearer anna-pc2", "2.2.2.2")
        self.service.tick()
        self.assertEqual(self.state(second), ("ended", "replaced"))
        self.assertEqual(self.state(first), ("live", ""))


class FakeProcess:
    def poll(self):
        return None

    def kill(self):
        pass

    def wait(self):
        pass


if __name__ == "__main__":
    unittest.main()
