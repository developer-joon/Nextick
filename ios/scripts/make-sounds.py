#!/usr/bin/env python3
"""알림 소리 8개를 합성해 NextickApp/Sounds/<id>.caf로 만든다. 외부 음원을 쓰지 않는다.
사용: python3 ios/scripts/make-sounds.py   (macOS afconvert 필요)"""
import math, random, struct, subprocess, tempfile, wave
from pathlib import Path

RATE = 44100
OUT = Path(__file__).resolve().parent.parent / "NextickApp" / "Sounds"


def note(freq, dur, decay, partials=((1, 1.0),), attack=0.004, glide=0.0):
    """감쇠하는 배음 소리. partials: (배수, 세기[, 감쇠 배율]). glide: 끝까지 올라가거나 내려가는 옥타브."""
    out, phases = [], [0.0] * len(partials)
    for i in range(int(dur * RATE)):
        t = i / RATE
        f = freq * 2 ** (glide * t / dur)
        s = 0.0
        for k, p in enumerate(partials):
            phases[k] += 2 * math.pi * f * p[0] / RATE
            s += p[1] * math.exp(-t * decay * (p[2] if len(p) > 2 else 1)) * math.sin(phases[k])
        out.append(s * min(1, t / attack) * min(1, (dur - t) / 0.02))
    return out


def tap(freq, dur=0.16):
    rnd = random.Random(1)
    body = note(freq, dur, 32, ((1, 1.0), (1.6, 0.5), (2.7, 0.25)), attack=0.001)
    return [s + rnd.uniform(-0.6, 0.6) * math.exp(-i / RATE * 220) for i, s in enumerate(body)]


def mix(length, *events):
    buf = [0.0] * int(length * RATE)
    for at, gain, samples in events:
        start = int(at * RATE)
        for i, s in enumerate(samples[: len(buf) - start]):
            buf[start + i] += gain * s
    return buf


BELL = ((1, 1.0), (2.0, 0.5, 1.4), (2.76, 0.45, 1.8), (5.4, 0.2, 3))
WOOD = ((1, 1.0), (3.93, 0.35, 3), (9.2, 0.1, 6))
PLUCK = tuple((n, 1 / n ** 1.5, n ** 0.7) for n in range(1, 7))
SOFT = ((1, 1.0), (2, 0.25), (3, 0.08))
LOW = ((1, 1.0), (2, 0.7), (3, 0.4), (4, 0.2))  # 작은 스피커에서도 들리게 배음을 더한다

SOUNDS = {
    # 짧게 올라가는 방울 셋
    "drop": mix(1.1, (0, 1, note(620, 0.16, 14, glide=1.1)), (0.24, 0.8, note(820, 0.16, 14, glide=1.1)),
                (0.62, 0.9, note(540, 0.2, 12, glide=1.2))),
    # 길게 울리는 종 한 번
    "bell": mix(1.9, (0, 1, note(880, 1.9, 2.6, BELL))),
    # 도-미-솔-도 빠른 네 음
    "marimba": mix(1.3, *[(i * 0.14, 1, note(f, 0.8, 9, WOOD)) for i, f in enumerate((523.25, 659.25, 783.99, 1046.5))]),
    # 높고 짧은 지저귐 두 묶음
    "chirp": mix(1.2, *[(t, 0.8, note(2300, 0.075, 8, glide=g)) for t, g in
                        ((0, 0.5), (0.1, 0.5), (0.2, -0.4), (0.62, 0.5), (0.72, 0.5), (0.82, -0.4))]),
    # 똑똑, 똑
    "knock": mix(1.0, (0, 1, tap(420)), (0.17, 0.9, tap(420)), (0.55, 1, tap(330))),
    # 위에서 아래로 흐르는 줄 소리
    "harp": mix(1.8, *[(i * 0.09, 0.8, note(f, 1.2, 4, PLUCK)) for i, f in
                       enumerate((1567.98, 1318.51, 1046.5, 783.99, 659.25, 523.25))]),
    # 낮은 심장 박동 두 번
    "pulse": mix(1.4, *[(t, g, note(f, 0.26, 13, LOW)) for t, g, f in
                        ((0, 1, 196), (0.2, 0.8, 165), (0.75, 1, 196), (0.95, 0.8, 165))]),
    # 천천히 밝아지는 화음
    "rise": mix(1.9, *[(t, 0.7, note(f, 1.9 - t, 1.6, SOFT, attack=0.18)) for t, f in
                       ((0, 392.0), (0.35, 493.88), (0.7, 587.33), (1.05, 783.99))]),
}

OUT.mkdir(parents=True, exist_ok=True)
for name, samples in SOUNDS.items():
    peak = max(map(abs, samples))
    # 소리마다 크기가 비슷하도록 가장 큰 50ms 구간의 RMS를 맞추되 넘치지 않게 한다.
    w = RATE // 20
    loud = max(math.sqrt(sum(s * s for s in samples[i:i + w]) / w) for i in range(0, len(samples) - w, w))
    gain = min(0.3 / loud, 0.95 / peak)
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / f"{name}.wav"
        with wave.open(str(wav), "wb") as f:
            f.setnchannels(1); f.setsampwidth(2); f.setframerate(RATE)
            f.writeframes(b"".join(struct.pack("<h", int(s * gain * 32767)) for s in samples))
        subprocess.run(["afconvert", str(wav), str(OUT / f"{name}.caf"), "-d", "ima4", "-f", "caff"], check=True)
    print(f"{name}: {len(samples) / RATE:.1f}s gain-limited={'yes' if 0.95 / peak < 0.3 / loud else 'no'}")
