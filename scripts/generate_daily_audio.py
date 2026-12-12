#!/usr/bin/env python3
"""
Dinora Daily Automated Audio & Video Rendering Engine.

Synthesizes non-repetitive procedural devotional/ambient music beds (using stdlib
wave/math/struct/random + ffmpeg mastering), optional custom MP3 slices from
audio/<mood>/, Indian Neural TTS daily spoken greetings (edge-tts -> gTTS ->
music-only fallback), and 8-10s 720x1280 animated 9:16 MP4 reels with -13dB
music ducking under voiceover.
"""

from __future__ import annotations

import argparse
from array import array
import asyncio
import hashlib
import json
import math
import os
import random
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

SAMPLE_RATE = 44100
BED_DURATION_SEC = 10.0
VIDEO_DURATION_SEC = 10.0

_LUT_SIZE = 8192
_LUT_MASK = _LUT_SIZE - 1
_SIN_LUT = [math.sin(2.0 * math.pi * i / _LUT_SIZE) for i in range(_LUT_SIZE)]
_PHASE_SCALE = _LUT_SIZE / SAMPLE_RATE

# Semitone intervals for rotating Indian Ragas & global/mood scales
RAGAS = [
    ("Raga Bhairav", [0, 1, 4, 5, 7, 8, 11, 12], "राग भैरव"),
    ("Raga Yaman", [0, 2, 4, 6, 7, 9, 11, 12], "राग यमन"),
    ("Raga Shivranjani", [0, 2, 3, 7, 9, 12], "राग शिवरंजनी"),
    ("Raga Bhupali", [0, 2, 4, 7, 9, 12], "राग भूपाली"),
]

MOOD_LABELS = {
    "bhakti": ("भक्ति धुन", "Bhakti Devotional"),
    "morning": ("सुप्रभात धुन", "Morning Sunrise"),
    "suvichar": ("सुविचार धुन", "Warm Reflection"),
    "islamic": ("नूरानी दुआ धुन", "Serene Dua Ambient"),
    "festival": ("उत्सव मंगल धुन", "Festive Celebration"),
}

EDGE_VOICE_POOL = {
    "hi": ["hi-IN-SwaraNeural", "hi-IN-MadhurNeural"],
    "gu": ["gu-IN-DhwaniNeural", "gu-IN-NiranjanNeural"],
    "mr": ["mr-IN-AarohiNeural", "mr-IN-ManoharNeural"],
    "ur": ["ur-PK-UzmaNeural", "ur-PK-AsadNeural"],
    "pa": ["pa-IN-OjasNeural", "pa-IN-VaaniNeural"],
    "bn": ["bn-IN-TanishaaNeural", "bn-IN-BashkarNeural"],
    "ta": ["ta-IN-PallaviNeural", "ta-IN-ValluvarNeural"],
    "en_in": ["en-IN-NeerjaNeural", "en-IN-PrabhatNeural"],
    "en_global": ["en-US-AriaNeural", "en-GB-SoniaNeural"],
}

GTTS_LANG_MAP = {
    "hi": ("hi", "co.in"),
    "gu": ("gu", "co.in"),
    "mr": ("mr", "co.in"),
    "pa": ("pa", "co.in"),
    "ur": ("ur", "com"),
    "bn": ("bn", "co.in"),
    "ta": ("ta", "co.in"),
    "en_in": ("en", "co.in"),
    "en_global": ("en", "com"),
}


def seeded_rng(seed_text: str) -> random.Random:
    digest = hashlib.sha256(seed_text.encode("utf-8")).digest()
    return random.Random(int.from_bytes(digest[:8], "big"))


def midi_to_hz(midi_note: float) -> float:
    return 440.0 * (2.0 ** ((midi_note - 69.0) / 12.0))


def smooth_envelope(t: float, duration: float, attack: float, release: float) -> float:
    if t < 0.0 or t >= duration:
        return 0.0
    env = 1.0
    if attack > 0.0 and t < attack:
        env *= 0.5 * (1.0 - math.cos(math.pi * t / attack))
    if release > 0.0 and t > duration - release:
        rem = max(0.0, duration - t)
        env *= 0.5 * (1.0 - math.cos(math.pi * rem / release))
    return env


def add_note_stereo(
    left: list[float],
    right: list[float],
    start_sec: float,
    dur_sec: float,
    freq_hz: float,
    amp: float,
    pan: float = 0.0,
    partials: tuple[tuple[float, float], ...] = ((1.0, 1.0), (2.0, 0.35), (3.0, 0.14)),
    attack: float = 0.04,
    decay_rate: float = 1.8,
    vibrato_hz: float = 0.0,
    vibrato_depth: float = 0.0,
) -> None:
    """Adds a harmonic, anti-clicked stereo note into float buffers."""
    total_samples = len(left)
    start_idx = max(0, int(start_sec * SAMPLE_RATE))
    end_idx = min(total_samples, int((start_sec + dur_sec) * SAMPLE_RATE))
    if start_idx >= end_idx or freq_hz <= 0.0:
        return

    gain_l = amp * math.cos((pan + 1.0) * math.pi * 0.25)
    gain_r = amp * math.sin((pan + 1.0) * math.pi * 0.25)
    release = min(0.35, dur_sec * 0.4)
    dur_samples = end_idx - start_idx
    atk_samples = max(1, int(attack * SAMPLE_RATE)) if attack > 0.0 else 0
    rel_samples = max(1, int(release * SAMPLE_RATE)) if release > 0.0 else 0
    decay_step = math.exp(-decay_rate / SAMPLE_RATE)
    env_decay = 1.0
    lut = _SIN_LUT
    mask = _LUT_MASK
    pscale = _PHASE_SCALE
    vib_step = vibrato_hz * pscale if (vibrato_hz > 0.0 and vibrato_depth > 0.0) else 0.0
    base_step = freq_hz * pscale
    partial_steps = [(base_step * ratio, weight) for ratio, weight in partials]

    for i in range(dur_samples):
        idx = start_idx + i
        env = env_decay
        env_decay *= decay_step
        if atk_samples and i < atk_samples:
            env *= 0.5 * (1.0 - math.cos(math.pi * i / atk_samples))
        elif rel_samples and i > dur_samples - rel_samples:
            rem = dur_samples - i
            env *= 0.5 * (1.0 - math.cos(math.pi * rem / rel_samples))

        vib = 1.0 + vibrato_depth * lut[int(i * vib_step) & mask] if vib_step else 1.0
        val = 0.0
        for p_step, weight in partial_steps:
            val += weight * lut[int(i * p_step * vib) & mask]
        sample = val * env
        left[idx] += sample * gain_l
        right[idx] += sample * gain_r


def add_tanpura_drone(
    left: list[float],
    right: list[float],
    sa_midi: int,
    duration_sec: float,
    rng: random.Random,
) -> None:
    """Synthesizes a warm multi-string Tanpura harmonic drone (Pa - Sa' - Sa' - Sa)."""
    total_samples = len(left)
    sa_hz = midi_to_hz(sa_midi)
    pa_hz = midi_to_hz(sa_midi + 7)
    sa_high_hz = midi_to_hz(sa_midi + 12)

    # Continuous soft harmonic bed underneath plucked tanpura cycle
    for idx in range(total_samples):
        t = idx / SAMPLE_RATE
        breath = 0.72 + 0.28 * math.sin(2.0 * math.pi * 0.12 * t)
        fade = smooth_envelope(t, duration_sec, 0.7, 1.0)
        drone_l = (
            0.15 * math.sin(2.0 * math.pi * sa_hz * t)
            + 0.09 * math.sin(2.0 * math.pi * (sa_hz * 2.0 + 0.25) * t)
            + 0.07 * math.sin(2.0 * math.pi * pa_hz * t)
            + 0.04 * math.sin(2.0 * math.pi * (sa_hz * 3.0 - 0.20) * t)
        )
        drone_r = (
            0.15 * math.sin(2.0 * math.pi * (sa_hz - 0.18) * t)
            + 0.09 * math.sin(2.0 * math.pi * (sa_hz * 2.0 - 0.22) * t)
            + 0.07 * math.sin(2.0 * math.pi * (pa_hz + 0.16) * t)
            + 0.04 * math.sin(2.0 * math.pi * (sa_hz * 3.0 + 0.22) * t)
        )
        left[idx] += drone_l * breath * fade
        right[idx] += drone_r * breath * fade

    # Plucked Pa - Sa' - Sa' - Sa cycle
    cycle_notes = [pa_hz, sa_high_hz, sa_high_hz * 1.001, sa_hz]
    tanpura_partials = ((1.0, 1.0), (2.0, 0.52), (3.0, 0.30), (4.0, 0.16), (5.0, 0.09))
    step = 0.78 + rng.uniform(-0.04, 0.05)
    t_cursor = 0.15
    i = 0
    while t_cursor < duration_sec - 0.5:
        freq = cycle_notes[i % len(cycle_notes)]
        add_note_stereo(
            left,
            right,
            start_sec=t_cursor,
            dur_sec=min(2.6, duration_sec - t_cursor),
            freq_hz=freq,
            amp=0.11,
            pan=rng.uniform(-0.22, 0.22),
            partials=tanpura_partials,
            attack=0.05,
            decay_rate=0.95,
        )
        t_cursor += step
        i += 1


def add_temple_bell(
    left: list[float],
    right: list[float],
    start_sec: float,
    base_hz: float,
    amp: float = 0.12,
    pan: float = 0.15,
) -> None:
    """Gentle temple ghanti / brass bell with metallic harmonic overtones."""
    bell_partials = (
        (1.0, 1.0),
        (2.0, 0.55),
        (2.756, 0.35),
        (4.07, 0.18),
        (5.404, 0.08),
    )
    add_note_stereo(
        left,
        right,
        start_sec=start_sec,
        dur_sec=3.6,
        freq_hz=base_hz,
        amp=amp,
        pan=pan,
        partials=bell_partials,
        attack=0.008,
        decay_rate=1.35,
    )


def select_raga_for_slot(date_key: str, slot_key: str, raga_hint: str | None, recent_ragas: list[str]) -> tuple[str, list[int], str]:
    rng = seeded_rng(f"{date_key}:{slot_key}:raga")
    if raga_hint:
        hint_lower = raga_hint.strip().lower()
        for entry in RAGAS:
            if hint_lower in entry[0].lower():
                return entry
    recent_lower = {r.strip().lower() for r in recent_ragas if isinstance(r, str)}
    candidates = [r for r in RAGAS if r[0].lower() not in recent_lower]
    pool = candidates if candidates else RAGAS
    day_num = sum(ord(c) for c in f"{date_key}:{slot_key}")
    return pool[(day_num + rng.randint(0, len(pool) - 1)) % len(pool)]


def synthesize_bed_wav(
    out_wav_path: Path,
    mood: str,
    date_key: str,
    slot_key: str,
    raga_hint: str | None = None,
    recent_ragas: list[str] | None = None,
) -> dict[str, str]:
    """Synthesizes a 10s 44.1kHz stereo WAV bed in pure Python stdlib."""
    rng = seeded_rng(f"{date_key}:{slot_key}:{mood}")
    num_samples = int(SAMPLE_RATE * BED_DURATION_SEC)
    left = [0.0] * num_samples
    right = [0.0] * num_samples

    mood_clean = (mood or "morning").strip().lower()
    raga_name, scale, raga_hi = select_raga_for_slot(date_key, slot_key, raga_hint, recent_ragas or [])

    if mood_clean == "bhakti":
        sa_midi = rng.choice([48, 49, 50, 52])  # C3, C#3, D3, E3
        add_tanpura_drone(left, right, sa_midi, BED_DURATION_SEC, rng)
        bell_hz = midi_to_hz(sa_midi + 36)  # 3 octaves up gentle ghanti
        add_temple_bell(left, right, 0.35, bell_hz, amp=0.09, pan=-0.25)
        add_temple_bell(left, right, 5.20, bell_hz * 1.0, amp=0.08, pan=0.25)

        # Soft bansuri / flute-like melodic phrase from today's Raga
        flute_partials = ((1.0, 1.0), (2.0, 0.22), (3.0, 0.06))
        melody_times = [0.8, 2.2, 3.6, 5.0, 6.5, 8.0]
        last_deg = 0
        for t_note in melody_times:
            deg = rng.choice([d for d in scale if abs(d - last_deg) <= 5] or scale)
            last_deg = deg
            freq = midi_to_hz(sa_midi + 24 + deg)
            add_note_stereo(
                left,
                right,
                start_sec=t_note,
                dur_sec=1.55,
                freq_hz=freq,
                amp=0.14,
                pan=rng.uniform(-0.18, 0.18),
                partials=flute_partials,
                attack=0.18,
                decay_rate=0.65,
                vibrato_hz=4.8,
                vibrato_depth=0.0045,
            )
    elif mood_clean == "islamic":
        raga_name = "Hijaz Serene" if rng.random() > 0.45 else "Minor Pentatonic"
        raga_hi = "नूरानी दुआ"
        hijaz = [0, 1, 4, 5, 7, 8, 10, 12] if "Hijaz" in raga_name else [0, 3, 5, 7, 10, 12]
        root_midi = rng.choice([48, 50, 52])
        root_hz = midi_to_hz(root_midi)
        fifth_hz = midi_to_hz(root_midi + 7)
        # Warm nocturnal harmonic drone
        for idx in range(num_samples):
            t = idx / SAMPLE_RATE
            fade = smooth_envelope(t, BED_DURATION_SEC, 0.8, 1.1)
            swell = 0.78 + 0.22 * math.sin(2.0 * math.pi * 0.14 * t)
            v = (
                0.17 * math.sin(2.0 * math.pi * root_hz * t)
                + 0.08 * math.sin(2.0 * math.pi * fifth_hz * t)
                + 0.04 * math.sin(2.0 * math.pi * (root_hz * 2.0) * t)
            ) * fade * swell
            left[idx] += v
            right[idx] += v * 0.96

        # Plucked oud-like phrases + soft night shimmer
        oud_partials = ((1.0, 1.0), (2.0, 0.48), (3.0, 0.24), (4.0, 0.10))
        t_pos = 0.55
        while t_pos < BED_DURATION_SEC - 1.1:
            deg = rng.choice(hijaz)
            freq = midi_to_hz(root_midi + 12 + deg)
            add_note_stereo(
                left,
                right,
                start_sec=t_pos,
                dur_sec=1.6,
                freq_hz=freq,
                amp=0.16,
                pan=rng.uniform(-0.35, 0.35),
                partials=oud_partials,
                attack=0.015,
                decay_rate=2.1,
            )
            t_pos += rng.choice([0.75, 1.05, 1.25])
    elif mood_clean == "festival":
        raga_name = "Raga Bhupali Festive"
        raga_hi = "उत्सव भूपाली"
        fest_scale = [0, 2, 4, 7, 9, 12, 14, 16]
        root_midi = rng.choice([53, 55, 57])  # F3, G3, A3
        # Warm joyful chord pad (I - V - vi - IV)
        chord_roots = [0, 7, 9, 5]
        for c_idx, c_off in enumerate(chord_roots):
            c_start = c_idx * 2.4
            for interval in (0, 4, 7, 12):
                add_note_stereo(
                    left,
                    right,
                    start_sec=c_start,
                    dur_sec=2.8,
                    freq_hz=midi_to_hz(root_midi + c_off + interval),
                    amp=0.065,
                    pan=-0.15 if interval % 2 == 0 else 0.15,
                    partials=((1.0, 1.0), (2.0, 0.25)),
                    attack=0.35,
                    decay_rate=0.45,
                )
        # Bright festive santoor/chime arpeggio
        chime_partials = ((1.0, 1.0), (2.0, 0.45), (3.0, 0.22), (4.0, 0.10))
        t_pos = 0.3
        step_idx = 0
        while t_pos < BED_DURATION_SEC - 0.8:
            deg = fest_scale[(step_idx + rng.randint(0, 2)) % len(fest_scale)]
            add_note_stereo(
                left,
                right,
                start_sec=t_pos,
                dur_sec=1.4,
                freq_hz=midi_to_hz(root_midi + 24 + deg),
                amp=0.14,
                pan=rng.uniform(-0.4, 0.4),
                partials=chime_partials,
                attack=0.01,
                decay_rate=2.2,
            )
            t_pos += rng.choice([0.45, 0.65, 0.85])
            step_idx += 1
    elif mood_clean == "suvichar":
        raga_name = "Warm Reflection Pad"
        raga_hi = "कोमल राग"
        root_midi = rng.choice([53, 55, 57, 60])  # F3, G3, A3, C4
        progression = [(0, 4, 7, 11), (-3, 0, 4, 7), (5, 9, 12, 16), (7, 11, 14, 19)]
        rng.shuffle(progression)
        piano_partials = ((1.0, 1.0), (2.0, 0.32), (3.0, 0.11))
        for p_idx, chord in enumerate(progression):
            c_start = 0.2 + p_idx * 2.35
            for n_idx, semitone in enumerate(chord):
                # Warm sustained pad
                add_note_stereo(
                    left,
                    right,
                    start_sec=c_start,
                    dur_sec=2.6,
                    freq_hz=midi_to_hz(root_midi + semitone),
                    amp=0.055,
                    pan=-0.2 + 0.12 * n_idx,
                    partials=((1.0, 1.0), (2.0, 0.18)),
                    attack=0.45,
                    decay_rate=0.4,
                )
                # Felt-piano arpeggio note
                add_note_stereo(
                    left,
                    right,
                    start_sec=c_start + n_idx * 0.42,
                    dur_sec=1.9,
                    freq_hz=midi_to_hz(root_midi + 12 + semitone),
                    amp=0.12,
                    pan=rng.uniform(-0.28, 0.28),
                    partials=piano_partials,
                    attack=0.025,
                    decay_rate=1.35,
                )
    else:
        # morning: bright uplifting pentatonic sunrise chimes + warm pad
        raga_name = "Sunrise Pentatonic"
        raga_hi = "प्रभात पंचम"
        pent = [0, 2, 4, 7, 9, 12, 14, 16]
        root_midi = rng.choice([50, 52, 55, 57])  # D3, E3, G3, A3
        for idx in range(num_samples):
            t = idx / SAMPLE_RATE
            fade = smooth_envelope(t, BED_DURATION_SEC, 0.7, 1.0)
            pad = (
                0.13 * math.sin(2.0 * math.pi * midi_to_hz(root_midi) * t)
                + 0.08 * math.sin(2.0 * math.pi * midi_to_hz(root_midi + 7) * t)
                + 0.06 * math.sin(2.0 * math.pi * midi_to_hz(root_midi + 14) * t)
            ) * fade
            left[idx] += pad
            right[idx] += pad

        chime_partials = ((1.0, 1.0), (2.0, 0.36), (3.0, 0.15))
        t_pos = 0.35
        while t_pos < BED_DURATION_SEC - 0.9:
            deg = rng.choice(pent)
            add_note_stereo(
                left,
                right,
                start_sec=t_pos,
                dur_sec=1.9,
                freq_hz=midi_to_hz(root_midi + 24 + deg),
                amp=0.13,
                pan=rng.uniform(-0.42, 0.42),
                partials=chime_partials,
                attack=0.012,
                decay_rate=1.6,
            )
            t_pos += rng.choice([0.55, 0.75, 0.95])

    # Normalize safely to prevent digital clipping
    peak = max(max((abs(v) for v in left), default=0.0), max((abs(v) for v in right), default=0.0))
    scale_factor = (0.80 / peak) if peak > 1e-6 else 1.0

    out_wav_path.parent.mkdir(parents=True, exist_ok=True)
    pcm = array("h")
    scale_i16 = scale_factor * 32767.0
    for l_val, r_val in zip(left, right):
        li = int(l_val * scale_i16)
        ri = int(r_val * scale_i16)
        pcm.append(32767 if li > 32767 else (-32767 if li < -32767 else li))
        pcm.append(32767 if ri > 32767 else (-32767 if ri < -32767 else ri))
    if sys.byteorder != "little":
        pcm.byteswap()
    with wave.open(str(out_wav_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm.tobytes())

    return {"ragaName": raga_name, "ragaHi": raga_hi}


def run_cmd(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, capture_output=True, text=True)


def probe_duration_sec(media_path: Path) -> float | None:
    if not shutil.which("ffprobe"):
        return None
    res = run_cmd([
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(media_path),
    ])
    if res.returncode != 0:
        return None
    try:
        val = float(res.stdout.strip())
        return val if math.isfinite(val) and val > 0 else None
    except ValueError:
        return None


def find_custom_mp3(repo_root: Path, mood: str, rng: random.Random) -> Path | None:
    mood_dir = repo_root / "audio" / mood.strip().lower()
    if not mood_dir.is_dir():
        return None
    mp3s = sorted(p for p in mood_dir.iterdir() if p.is_file() and p.suffix.lower() == ".mp3")
    if not mp3s:
        return None
    return rng.choice(mp3s)


def master_bed_to_mp3(raw_wav_or_mp3: Path, out_mp3: Path, offset_sec: float = 0.0) -> None:
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    cmd = ["ffmpeg", "-y"]
    if offset_sec > 0.0:
        cmd.extend(["-ss", f"{offset_sec:.2f}"])
    cmd.extend([
        "-i",
        str(raw_wav_or_mp3),
        "-t",
        f"{BED_DURATION_SEC:.2f}",
        "-af",
        "lowpass=f=4600,aecho=0.8:0.86:55|105:0.26|0.16,afade=t=in:st=0:d=0.6,afade=t=out:st=8.8:d=1.2",
        "-ar",
        str(SAMPLE_RATE),
        "-ac",
        "2",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "96k",
        str(out_mp3),
    ])
    res = run_cmd(cmd)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg bed mastering failed: {res.stderr[-400:]}")


async def _edge_tts_save(text: str, voice: str, out_mp3: Path) -> None:
    import edge_tts  # type: ignore

    communicate = edge_tts.Communicate(text=text, voice=voice)
    await communicate.save(str(out_mp3))


def synthesize_voiceover(
    text: str,
    language_code: str,
    date_key: str,
    slot_key: str,
    out_mp3: Path,
) -> tuple[str, str | None]:
    """
    Synthesizes spoken greeting using edge-tts (rotating Indian Neural voices),
    falling back to gTTS, and returning ('music-only', None) if both fail.
    """
    clean_text = " ".join(str(text or "").replace("{name}", "").split()).strip()
    if not clean_text:
        return ("music-only", None)

    lang = (language_code or "hi").strip().lower().replace("-", "_")
    day_hash = int.from_bytes(hashlib.sha256(f"{date_key}:{slot_key}".encode("utf-8")).digest()[:4], "big")

    voices = EDGE_VOICE_POOL.get(lang, EDGE_VOICE_POOL["hi"])
    rotated_voices = [voices[(day_hash + i) % len(voices)] for i in range(len(voices))]

    # 1. Try edge-tts (Python module first, CLI fallback)
    for voice in rotated_voices:
        try:
            asyncio.run(_edge_tts_save(clean_text, voice, out_mp3))
            if out_mp3.is_file() and out_mp3.stat().st_size > 1024:
                return ("edge-tts", voice)
        except Exception:
            pass

        if shutil.which("edge-tts"):
            res = run_cmd(["edge-tts", "--voice", voice, "--text", clean_text, "--write-media", str(out_mp3)])
            if res.returncode == 0 and out_mp3.is_file() and out_mp3.stat().st_size > 1024:
                return ("edge-tts", voice)

    # 2. Automatic fallback to gTTS
    gtts_lang, gtts_tld = GTTS_LANG_MAP.get(lang, ("hi", "co.in"))
    try:
        from gtts import gTTS  # type: ignore

        tts = gTTS(text=clean_text, lang=gtts_lang, tld=gtts_tld, slow=False)
        tts.save(str(out_mp3))
        if out_mp3.is_file() and out_mp3.stat().st_size > 1024:
            return ("gTTS", f"gTTS:{gtts_lang}")
    except Exception:
        pass

    # 3. Cross-language Neural Hindi voice last resort only if not already Hindi
    if lang != "hi":
        for voice in EDGE_VOICE_POOL["hi"]:
            try:
                asyncio.run(_edge_tts_save(clean_text, voice, out_mp3))
                if out_mp3.is_file() and out_mp3.stat().st_size > 1024:
                    return ("edge-tts", voice)
            except Exception:
                pass

    return ("music-only", None)


def render_slot_mp4(
    jpg_path: Path,
    bed_path: Path,
    voice_path: Path | None,
    mp4_path: Path,
) -> None:
    mp4_path.parent.mkdir(parents=True, exist_ok=True)
    frames = int(VIDEO_DURATION_SEC * 30)
    vf = (
        f"scale=2160:3840:force_original_aspect_ratio=increase,"
        f"crop=2160:3840,"
        f"zoompan=z='min(zoom+0.0005,1.10)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s=720x1280:fps=30,"
        f"fade=t=in:st=0:d=0.6,"
        f"fade=t=out:st=9.3:d=0.7,"
        f"format=yuv420p"
    )

    if voice_path and voice_path.is_file() and voice_path.stat().st_size > 1024:
        voice_dur = probe_duration_sec(voice_path) or 6.0
        tempo_filter = ""
        if voice_dur > 8.6:
            tempo = min(1.30, max(1.0, voice_dur / 8.3))
            tempo_filter = f"atempo={tempo:.3f},"

        for normalize_opt in (":normalize=0", ""):
            filter_complex = (
                f"[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=0.22[bed];"
                f"[2:a]aresample=44100,aformat=channel_layouts=stereo,{tempo_filter}adelay=450|450,volume=1.55[vox];"
                f"[bed][vox]amix=inputs=2:duration=first:dropout_transition=2{normalize_opt},alimiter=limit=0.95[aout]"
            )
            res = run_cmd([
                "ffmpeg",
                "-y",
                "-i",
                str(jpg_path),
                "-stream_loop",
                "-1",
                "-i",
                str(bed_path),
                "-i",
                str(voice_path),
                "-filter_complex",
                filter_complex,
                "-vf",
                vf,
                "-map",
                "0:v:0",
                "-map",
                "[aout]",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "24",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-t",
                f"{VIDEO_DURATION_SEC:.2f}",
                "-movflags",
                "+faststart",
                str(mp4_path),
            ])
            if res.returncode == 0:
                return
        raise RuntimeError(f"ffmpeg video+voice mux failed: {res.stderr[-400:]}")

    res = run_cmd([
        "ffmpeg",
        "-y",
        "-i",
        str(jpg_path),
        "-stream_loop",
        "-1",
        "-i",
        str(bed_path),
        "-vf",
        vf,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "24",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        "-t",
        f"{VIDEO_DURATION_SEC:.2f}",
        "-shortest",
        "-movflags",
        "+faststart",
        str(mp4_path),
    ])
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg video+bed mux failed: {res.stderr[-400:]}")


def process_manifest(manifest_path: Path, result_path: Path) -> None:
    if not shutil.which("ffmpeg"):
        raise RuntimeError("ffmpeg is required on PATH for generate_daily_audio.py")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    date_key = str(manifest["dateKey"])
    repo_root = Path(manifest["repoRoot"])
    recent_ragas = list(manifest.get("recentRagas") or [])
    slots = list(manifest.get("slots") or [])

    results = []
    with tempfile.TemporaryDirectory(prefix="dinora_audio_") as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        for slot in slots:
            slot_key = str(slot["slotKey"])
            mood = str(slot.get("mood") or "morning")
            is_video = bool(slot.get("isVideo"))
            bed_path = Path(slot["bedPath"])
            jpg_path = Path(slot["jpgPath"]) if slot.get("jpgPath") else None
            mp4_path = Path(slot["mp4Path"]) if slot.get("mp4Path") else None
            spoken_greeting = str(slot.get("spokenGreeting") or "").strip()
            language_code = str(slot.get("languageCode") or "hi")
            raga_hint = slot.get("ragaHint")

            rng = seeded_rng(f"{date_key}:{slot_key}:custom")
            custom_mp3 = find_custom_mp3(repo_root, mood, rng)
            raga_info = {"ragaName": f"Custom {mood}", "ragaHi": MOOD_LABELS.get(mood, ("धुन", "Mood"))[0]}

            if custom_mp3 is not None:
                dur = probe_duration_sec(custom_mp3) or BED_DURATION_SEC
                max_off = max(0.0, dur - BED_DURATION_SEC - 0.5)
                offset = rng.uniform(0.0, max_off) if max_off > 0.5 else 0.0
                master_bed_to_mp3(custom_mp3, bed_path, offset_sec=offset)
            else:
                raw_wav = tmp_dir / f"{slot_key}_raw.wav"
                raga_info = synthesize_bed_wav(
                    raw_wav,
                    mood=mood,
                    date_key=date_key,
                    slot_key=slot_key,
                    raga_hint=raga_hint,
                    recent_ragas=recent_ragas,
                )
                master_bed_to_mp3(raw_wav, bed_path)

            voice_engine = "none"
            voice_name = None
            mp4_generated = False

            if is_video and jpg_path and mp4_path and jpg_path.is_file():
                voice_mp3 = tmp_dir / f"{slot_key}_voice.mp3"
                if spoken_greeting:
                    voice_engine, voice_name = synthesize_voiceover(
                        spoken_greeting,
                        language_code,
                        date_key,
                        slot_key,
                        voice_mp3,
                    )
                else:
                    voice_engine = "music-only"

                render_slot_mp4(
                    jpg_path=jpg_path,
                    bed_path=bed_path,
                    voice_path=voice_mp3 if voice_engine != "music-only" else None,
                    mp4_path=mp4_path,
                )
                mp4_generated = mp4_path.is_file()

            mood_hi, mood_en = MOOD_LABELS.get(mood, ("दैनिक धुन", "Daily Ambient"))
            results.append({
                "slotKey": slot_key,
                "mood": mood,
                "ragaUsed": raga_info["ragaName"],
                "ragaHi": raga_info["ragaHi"],
                "moodTitleHi": f"{mood_hi} ({raga_info['ragaHi']})",
                "moodTitleEn": f"{mood_en} ({raga_info['ragaName']})",
                "bedRelPath": str(bed_path.relative_to(repo_root)).replace("\\", "/"),
                "bedSizeKb": round(bed_path.stat().st_size / 1024, 1) if bed_path.is_file() else 0,
                "voiceEngine": voice_engine,
                "voiceName": voice_name,
                "mp4Generated": mp4_generated,
                "mp4SizeKb": round(mp4_path.stat().st_size / 1024, 1) if mp4_generated and mp4_path else 0,
                "durationSec": int(BED_DURATION_SEC),
            })
            print(
                f"[audio] {slot_key}: bed={results[-1]['bedSizeKb']}KB ({raga_info['ragaName']})"
                + (
                    f", video={results[-1]['mp4SizeKb']}KB, voice={voice_engine}"
                    + (f"/{voice_name}" if voice_name else "")
                    if mp4_generated
                    else ""
                )
            )

    result_path.write_text(json.dumps({"results": results}, indent=2) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Dinora Daily Audio & Video Engine")
    parser.add_argument("--manifest", help="Path to JSON job manifest")
    parser.add_argument("--result", help="Path to write JSON result summary")
    parser.add_argument("--self-test-wav", help="Write a sample procedural WAV for verification without ffmpeg")
    args = parser.parse_args()

    if args.self_test_wav:
        info = synthesize_bed_wav(
            Path(args.self_test_wav),
            mood="bhakti",
            date_key="2026-12-12",
            slot_key="hindu_daily",
        )
        print(json.dumps(info))
        return 0

    if not args.manifest or not args.result:
        parser.error("--manifest and --result are required")
        return 2

    process_manifest(Path(args.manifest), Path(args.result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
