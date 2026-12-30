"""Copies one live stream to one platform over RTMP or RTMPS, without re-encoding.

Started by multistream.py, once per destination. The two addresses hold secrets, so they arrive on
stdin and not as arguments, which every user on the server could read. Nothing here may print them:
stdout only gets "sending", one of the fixed words in `Failed` when it ends, and a line that starts
with "end" and says which side ended it, after how many seconds and at what bitrate.
"""
import os
import select
import socket
import ssl
import struct
import sys
import time
from urllib.parse import urlsplit

TIMEOUT = 15
SET_CHUNK_SIZE, ABORT, ACK, USER_CONTROL, WINDOW, BANDWIDTH = range(1, 7)
AUDIO, VIDEO, DATA, COMMAND = 8, 9, 18, 20
MAX_MESSAGE = 16 * 1024 * 1024
CHUNK = 4096  # what OBS uses, so every platform is known to handle it


class Failed(Exception):
    """`reason` is one of: unreachable, certificate, refused, closed"""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


# ---------- AMF0, the format of commands ----------


def encode(*values):
    out = b""
    for value in values:
        if value is None:
            out += b"\x05"
        elif isinstance(value, bool):
            out += b"\x01" + bytes([value])
        elif isinstance(value, (int, float)):
            out += b"\x00" + struct.pack(">d", value)
        elif isinstance(value, str):
            data = value.encode()
            out += b"\x02" + struct.pack(">H", len(data)) + data
        else:
            out += b"\x03"
            for key, item in value.items():
                name = key.encode()
                out += struct.pack(">H", len(name)) + name + encode(item)
            out += b"\x00\x00\x09"
    return out


def decode(data):
    values, position = [], 0

    def text():
        nonlocal position
        size = struct.unpack_from(">H", data, position)[0]
        position += 2 + size
        return data[position - size : position].decode("utf-8", "replace")

    def value(depth=0):
        nonlocal position
        if depth > 8:
            raise ValueError("nested too deeply")
        kind = data[position]
        position += 1
        if kind == 0:
            position += 8
            return struct.unpack_from(">d", data, position - 8)[0]
        if kind == 1:
            position += 1
            return data[position - 1] != 0
        if kind == 2:
            return text()
        if kind in (3, 8):
            position += 4 if kind == 8 else 0
            result = {}
            while True:
                name = text()
                if data[position] == 9:
                    position += 1
                    return result
                result[name] = value(depth + 1)
        if kind in (5, 6):
            return None
        raise ValueError("unknown type")

    try:
        while position < len(data):
            values.append(value())
    except (ValueError, IndexError, struct.error):
        pass  # What was read so far is enough for the replies we look at
    return values


# ---------- RTMP ----------


class Rtmp:
    """One client connection. `messages()` returns what has arrived, `send()` writes."""

    def __init__(self, url, ca_file):
        parts = urlsplit(url)
        path, _, query = url.split("://", 1)[1].partition("/")[2].partition("?")
        self.app, _, name = path.rpartition("/")
        self.name = name + ("?" + query if query else "")
        self.tc_url = f"{parts.scheme}://{parts.netloc}/{self.app}"
        secure = parts.scheme == "rtmps"

        try:
            self.socket = socket.create_connection(
                (parts.hostname, parts.port or (443 if secure else 1935)), TIMEOUT
            )
            self.socket.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            if secure:
                context = ssl.create_default_context(cafile=ca_file)
                self.socket = context.wrap_socket(self.socket, server_hostname=parts.hostname)
        except ssl.SSLCertVerificationError:
            raise Failed("certificate") from None
        except OSError:
            raise Failed("unreachable") from None

        self.buffer = bytearray()
        self.partial = {}  # chunk stream -> [timestamp, delta, length, type, stream, payload, extended]
        self.chunk_size = 128
        self.window, self.received, self.acknowledged = 0, 0, 0
        self.stream_id = 0
        self.transaction = 0
        self.handshake()

    def handshake(self):
        ours = os.urandom(1528)
        self.write(b"\x03" + bytes(8) + ours)
        while len(self.buffer) < 1 + 1536 * 2:
            self.read(wait=True)
        theirs = bytes(self.buffer[1:1537])
        del self.buffer[: 1 + 1536 * 2]
        self.write(theirs)
        self.send(2, SET_CHUNK_SIZE, struct.pack(">I", CHUNK))

    def write(self, data):
        try:
            self.socket.settimeout(TIMEOUT)
            self.socket.sendall(data)
        except OSError:
            raise Failed("closed") from None

    def read(self, wait=False):
        """Reads what is there. @returns whether there can be more right now"""
        try:
            self.socket.settimeout(TIMEOUT if wait else 0)
            data = self.socket.recv(262144)
        except (BlockingIOError, ssl.SSLWantReadError, ssl.SSLWantWriteError):
            return False
        except OSError:
            raise Failed("closed") from None
        if not data:
            raise Failed("closed")
        self.buffer += data
        self.received += len(data)
        return True

    def send(self, channel, kind, payload, timestamp=0, stream=0):
        """Everything is sent as one chunk per CHUNK bytes, with a full header"""
        size = 128 if kind == SET_CHUNK_SIZE else CHUNK
        timestamp &= 0xFFFFFFFF
        extended = struct.pack(">I", timestamp) if timestamp >= 0xFFFFFF else b""
        header = (
            bytes([channel])
            + min(timestamp, 0xFFFFFF).to_bytes(3, "big")
            + len(payload).to_bytes(3, "big")
            + bytes([kind])
            + struct.pack("<I", stream)
            + extended
        )
        out = [header, payload[:size]]
        for start in range(size, len(payload), size):
            out += [bytes([0xC0 | channel]) + extended, payload[start : start + size]]
        self.write(b"".join(out))

    def command(self, name, *values, stream=0):
        self.transaction += 1
        self.send(3, COMMAND, encode(name, self.transaction, *values), stream=stream)
        return self.transaction

    def messages(self):
        """Takes whole messages out of the buffer. @returns [(type, timestamp, payload)]"""
        result = []
        while True:
            message = self.next_chunk()
            if message is None:
                break
            if message:
                kind, _, payload = message
                if kind == SET_CHUNK_SIZE:
                    self.chunk_size = max(1, struct.unpack(">I", payload[:4])[0] & 0x7FFFFFFF)
                elif kind == WINDOW:
                    self.window = struct.unpack(">I", payload[:4])[0]
                elif kind == USER_CONTROL and payload[:2] == b"\x00\x06":
                    self.send(2, USER_CONTROL, b"\x00\x07" + payload[2:6])  # ping, pong
                else:
                    result.append(message)
        if self.window and self.received - self.acknowledged >= self.window // 2:
            self.acknowledged = self.received
            self.send(2, ACK, struct.pack(">I", self.received & 0xFFFFFFFF))
        return result

    def next_chunk(self):
        """@returns a message, () if a chunk was read that does not complete one, or None"""
        data = self.buffer
        if not data:
            return None
        form, channel, position = data[0] >> 6, data[0] & 0x3F, 1
        if channel < 2:
            position = 2 + channel
            if len(data) < position:
                return None
            channel = 64 + data[1] + (data[2] * 256 if position == 3 else 0)
        size = (11, 7, 3, 0)[form]
        if len(data) < position + size:
            return None
        state = self.partial.get(channel)
        if state is None:
            if form:
                raise Failed("closed")
            state = [0, 0, 0, 0, 0, bytearray(), False]
        timestamp, delta, length, kind, stream, payload, extended = state
        field = None
        if form < 3:
            field = int.from_bytes(data[position : position + 3], "big")
            extended = field == 0xFFFFFF
        if form < 2:
            length = int.from_bytes(data[position + 3 : position + 6], "big")
            kind = data[position + 6]
        if form == 0:
            stream = struct.unpack_from("<I", data, position + 7)[0]
        position += size
        if extended:
            if len(data) < position + 4:
                return None
            value = struct.unpack_from(">I", data, position)[0]
            field = value if form < 3 else None
            position += 4
        if length > MAX_MESSAGE:
            raise Failed("closed")
        part = min(self.chunk_size, length - len(payload))
        if len(data) < position + part:
            return None

        if not payload:  # the first chunk of a message
            if form == 0:
                timestamp, delta = field, 0
            else:
                delta = delta if field is None else field
                timestamp = (timestamp + delta) & 0xFFFFFFFF
        payload = payload + data[position : position + part]
        del data[: position + part]
        complete = len(payload) == length
        self.partial[channel] = [
            timestamp, delta, length, kind, stream, bytearray() if complete else payload, extended,
        ]
        return (kind, timestamp, bytes(payload)) if complete else ()

    def wait_for(self, accept):
        """Waits for a reply. `accept` gets each command and returns something when it is done"""
        deadline = time.monotonic() + TIMEOUT
        while time.monotonic() < deadline:
            for kind, _, payload in self.messages():
                if kind == COMMAND:
                    values = decode(payload)
                    check_refused(values)
                    answer = accept(values)
                    if answer is not None:
                        return answer
            self.read(wait=True)
        raise Failed("closed")

    def connect(self, **extra):
        info = {
            "app": self.app,
            "type": "nonprivate",
            "flashVer": "FMLE/3.0 (compatible; VortexDQ)",
            "tcUrl": self.tc_url,
            **extra,
        }
        number = self.command("connect", info)
        self.wait_for(lambda v: True if v[:2] == ["_result", number] else None)

    def create_stream(self):
        number = self.command("createStream", None)
        self.stream_id = self.wait_for(
            lambda v: int(v[3]) if v[:2] == ["_result", number] and len(v) > 3 else None
        )

    def play(self):
        self.connect()
        self.create_stream()
        self.command("play", None, self.name, stream=self.stream_id)

    def publish(self):
        self.connect()
        self.command("releaseStream", None, self.name)
        self.command("FCPublish", None, self.name)
        self.create_stream()
        self.command("publish", None, self.name, "live", stream=self.stream_id)
        self.wait_for(lambda v: True if status_code(v) == "NetStream.Publish.Start" else None)

    def finish(self):
        try:
            self.command("FCUnpublish", None, self.name)
            self.command("deleteStream", None, self.stream_id)
            self.socket.close()
        except (Failed, OSError):
            pass


def status_code(values):
    return values[3].get("code") if len(values) > 3 and isinstance(values[3], dict) else None


def check_refused(values):
    # Platforms may answer releaseStream and FCPublish with an error, which means nothing
    is_error = isinstance(values[3], dict) and values[3].get("level") == "error" if len(values) > 3 else False
    if values and is_error and (values[0] == "onStatus" or values[1:2] == [1]):
        raise Failed("refused")


# ---------- copying ----------


def describe(kind, payload):
    """@returns (whether this sets up the decoder, whether it is a whole picture)"""
    if len(payload) < 2:
        return False, False
    first = payload[0]
    if kind == AUDIO:
        if first >> 4 == 9:  # newer codecs
            return first & 0x0F == 0, False
        return first >> 4 == 10 and payload[1] == 0, False
    if first & 0x80:  # newer codecs
        return first & 0x0F == 0, (first >> 4) & 7 == 1
    return first & 0x0F == 7 and payload[1] == 0, first >> 4 == 1


class Bits:
    """Reads the numbers in an H.264 header"""

    def __init__(self, data):
        data = data.replace(b"\x00\x00\x03", b"\x00\x00")
        self.bits, self.position = "".join(f"{byte:08b}" for byte in data), 0

    def take(self, count):
        self.position += count
        if self.position > len(self.bits):
            raise ValueError("too short")
        return int(self.bits[self.position - count : self.position] or "0", 2)

    def number(self):
        zeros = 0
        while not self.take(1):
            zeros += 1
        return (1 << zeros) - 1 + self.take(zeros)

    def signed(self):
        value = self.number()
        return (value + 1) // 2 if value % 2 else -(value // 2)


def video_details(setup):
    """Reads the size and frame rate from the setup message of an H.264 stream"""
    config = setup[5:]
    size = struct.unpack_from(">H", config, 6)[0]
    bits = Bits(config[9 : 8 + size])
    profile = bits.take(8)
    bits.take(16)
    bits.number()
    chroma = 1
    if profile in (100, 110, 122, 244, 44, 83, 86, 118, 128):
        chroma = bits.number()
        if chroma == 3:
            bits.take(1)
        bits.number(), bits.number(), bits.take(1)
        if bits.take(1):  # scaling lists
            for index in range(8 if chroma != 3 else 12):
                last = following = 8
                if bits.take(1):
                    for _ in range(16 if index < 6 else 64):
                        if following:
                            following = (last + bits.signed()) % 256
                        last = following or last
    bits.number()
    order = bits.number()
    if order == 0:
        bits.number()
    elif order == 1:
        bits.take(1), bits.signed(), bits.signed()
        for _ in range(bits.number()):
            bits.signed()
    bits.number(), bits.take(1)
    width, height = (bits.number() + 1) * 16, (bits.number() + 1) * 16
    if not bits.take(1):  # interlaced
        height *= 2
        bits.take(1)
    bits.take(1)
    if bits.take(1):
        left, right, top, bottom = (bits.number() for _ in range(4))
        width -= (left + right) * (2 if chroma in (1, 2) else 1)
        height -= (top + bottom) * (2 if chroma == 1 else 1)
    details = {"width": width, "height": height}
    try:
        if bits.take(1):
            if bits.take(1) and bits.take(8) == 255:
                bits.take(32)
            if bits.take(1):
                bits.take(1)
            if bits.take(1):
                bits.take(4)
                if bits.take(1):
                    bits.take(24)
            if bits.take(1):
                bits.number(), bits.number()
            if bits.take(1):
                unit, scale = bits.take(32), bits.take(32)
                if unit and 1 <= scale / unit / 2 <= 240:
                    details["framerate"] = round(scale / unit / 2, 3)
    except ValueError:
        pass  # The frame rate is optional
    return details


def metadata(setups):
    """What OBS tells a platform before the video. The media server leaves most of it out."""
    details = {}
    video, audio = setups.get(VIDEO), setups.get(AUDIO)
    if video and video[0] & 0x8F == 7:
        details.update({"videocodecid": 7})
        try:
            details.update(video_details(video))
        except (ValueError, IndexError, struct.error):
            pass
    if audio and audio[0] >> 4 == 10 and len(audio) >= 4:
        config = struct.unpack(">H", audio[2:4])[0]
        rates = (96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000)
        rate, channels = config >> 7 & 15, config >> 3 & 15
        details.update({"audiocodecid": 10, "audiosamplesize": 16})
        if rate < len(rates):
            details["audiosamplerate"] = rates[rate]
        if channels:
            details.update({"audiochannels": channels, "stereo": channels == 2})
    return {**details, "encoder": "VortexDQ Studio"}


def copy(source_url, target_url, ca_file):
    source = Rtmp(source_url, ca_file)
    source.play()
    target = Rtmp(target_url, ca_file)
    try:
        target.publish()
    except Failed as failure:
        failure.side = "target"
        raise
    started, sent, side = time.monotonic(), 0, "source"
    setups = {}

    start = None
    first_seen = time.monotonic()
    has_video = False
    reported = 0.0
    last_data = time.monotonic()
    try:
        while True:
            for kind, timestamp, payload in source.messages():
                if kind == COMMAND:
                    check_refused(decode(payload))
                    continue
                if kind not in (AUDIO, VIDEO) or not payload:
                    continue

                last_data = time.monotonic()
                has_video = has_video or kind == VIDEO
                is_setup, is_picture = describe(kind, payload)
                if is_setup and start is None:
                    setups[kind] = payload  # sent when the picture starts, after the details
                    continue
                if not is_setup and start is None:
                    # Platforms want a stream that begins with a whole picture, at zero.
                    # Sound without any picture is let through after a while.
                    waited = last_data - first_seen > 5
                    if not (is_picture or (kind == AUDIO and not has_video and waited)):
                        continue
                    start = timestamp
                    side = "target"
                    details = encode("@setDataFrame", "onMetaData", metadata(setups))
                    target.send(4, DATA, details, 0, target.stream_id)
                    for setup, data in sorted(setups.items(), reverse=True):
                        channel = 6 if setup == VIDEO else 4
                        target.send(channel, setup, data, 0, target.stream_id)
                elapsed = 0 if start is None else max(0, timestamp - start)
                side = "target"
                target.send(6 if kind == VIDEO else 4, kind, payload, elapsed, target.stream_id)
                sent += len(payload)
                if start is not None and last_data - reported > 2:
                    print("sending", flush=True)
                    reported = last_data

            side = "source"
            if time.monotonic() - last_data > TIMEOUT:
                return
            ready, _, _ = select.select([source.socket, target.socket], [], [], 1)
            if target.socket in ready:
                side = "target"
                while target.read():
                    pass
                for kind, _, payload in target.messages():
                    if kind == COMMAND:
                        check_refused(decode(payload))
            if source.socket in ready:
                side = "source"
                source.read()
    finally:
        seconds = time.monotonic() - started
        error = sys.exc_info()[1]
        name = getattr(error, "reason", type(error).__name__ if error else "quiet")
        print(f"end {side} {seconds:.0f} {sent * 8 / 1000 / max(1, seconds):.0f} {name}", flush=True)
        target.finish()


if __name__ == "__main__":
    addresses = [sys.stdin.readline().strip() for _ in range(3)]
    try:
        copy(*addresses)
    except Failed as failure:
        print(failure.reason, flush=True)
        sys.exit(1)
    except Exception:  # The message can hold an address, so it is not passed on
        sys.exit(1)
